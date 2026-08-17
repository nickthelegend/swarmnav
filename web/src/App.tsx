import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {formatEther, type Address, type Hex} from "viem";

import {addressLink, connectWallet, publicClientFor, txLink, walletClientFor} from "./lib/chain";
import {consensusRoundAbi, priceFeedAbi} from "./lib/abis";
import {api, type AssetSummary, type Health} from "./lib/api";
import {fmtEther, useSwarm, type RoundView, type SubmissionView} from "./lib/useSwarm";
import {PHASE_LABEL, PHASE_ORDER, useRoundStream, type Phase} from "./lib/useRoundStream";
import {PriceHistory} from "./components/PriceHistory";
import {ProvenanceDrawer} from "./components/ProvenanceDrawer";
import {Icon} from "./components/Icon";
import {Keeper} from "./components/Keeper";
import {HelpOverlay} from "./components/HelpOverlay";
import {AgentDrawer, Sparkline, type AgentRecord} from "./components/AgentDrawer";
import {AnimatedNumber, Copy, Hash, Skeleton, Toasts, useFlash, type Toast} from "./components/primitives";

const usd = (wei: bigint, dp = 0) =>
  `$${Number(formatEther(wei)).toLocaleString(undefined, {maximumFractionDigits: dp})}`;

const usdN = (n: number, dp = 0) =>
  `$${n.toLocaleString(undefined, {maximumFractionDigits: dp, minimumFractionDigits: dp})}`;

/* ============================================================ shell */

function Brand() {
  return (
    <div className="brand">
      <Icon name="mark" size={22} className="mark" />
      <span className="name">SwarmNAV</span>
      <span className="sub">Valuation oracle</span>
    </div>
  );
}

function Shell({children, right}: {children: React.ReactNode; right?: React.ReactNode}) {
  return (
    <>
      <header className="topbar">
        <div className="inner">
          <Brand />
          <div className="spacer" />
          {right}
        </div>
      </header>
      <main className="shell">{children}</main>
    </>
  );
}

function Notice({
  tone = "plain",
  icon,
  children,
  style,
}: {
  tone?: "plain" | "live" | "head" | "alert";
  icon?: "info" | "alert" | "checkCircle" | "shield" | "gavel" | "bolt";
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  const fallback = tone === "alert" || tone === "head" ? "alert" : "info";
  return (
    <div className={`notice${tone === "plain" ? "" : ` ${tone}`}`} style={style}>
      <Icon name={icon ?? fallback} size={15} className="ico" />
      <div style={{minWidth: 0}}>{children}</div>
    </div>
  );
}

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  // Held in a ref so the poll and the on-demand refresh share one implementation, and a
  // control that changes server state (the keeper) can pull the new state immediately
  // rather than waiting out the interval.
  const aliveRef = useRef(true);
  const refreshHealth = useCallback(() => {
    api
      .health()
      .then((h) => aliveRef.current && (setHealth(h), setHealthError(null)))
      .catch((e) => aliveRef.current && setHealthError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    refreshHealth();
    // The API coming back up should recover the page on its own.
    const t = setInterval(refreshHealth, 10_000);
    return () => {
      aliveRef.current = false;
      clearInterval(t);
    };
  }, [refreshHealth]);

  if (healthError && !health) {
    return (
      <Shell>
        <Notice tone="alert">
          <strong>Cannot reach the SwarmNAV service.</strong>
          <div style={{marginTop: 6}}>
            Start it with <code>cd agents &amp;&amp; npm run serve</code>. The dashboard reads every
            consensus figure from the chain directly, but needs this service for the deployment
            manifest, agent reasoning, and to drive a round.
          </div>
          <div className="faint mono tiny" style={{marginTop: 8}}>
            {healthError}
          </div>
        </Notice>
      </Shell>
    );
  }

  if (!health) {
    return (
      <Shell>
        <div className="stack">
          <Skeleton w="38%" h={30} />
          <Skeleton w="62%" h={16} />
          <Skeleton w="100%" h={190} />
        </div>
      </Shell>
    );
  }

  if (!health.deployed) {
    return (
      <Shell right={<span className="badge">{health.network}</span>}>
        <Notice tone="head">
          <strong>No SwarmNAV deployment on chain {health.chainId}.</strong>
          <div style={{marginTop: 6}}>
            Deploy the contracts, then reload:
            <br />
            <code>cd contracts &amp;&amp; forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast</code>
          </div>
        </Notice>
      </Shell>
    );
  }

  return <Dashboard health={health} refreshHealth={refreshHealth} serviceError={healthError} />;
}

/* ============================================================ dashboard */

function Dashboard({
  health,
  refreshHealth,
  serviceError,
}: {
  health: Health;
  refreshHealth: () => void;
  /**
   * Set when the health poll has started failing after the dashboard already loaded.
   *
   * The page deliberately survives this — every consensus figure is read from the chain,
   * so the price, the swarm and the history are all still true with the service down. What
   * is *not* still true is anything that needs the service: running a round, and opening a
   * reasoning document. Those used to stay enabled and fail on click with no explanation.
   */
  serviceError: string | null;
}) {
  const chainId = health.chainId;

  // Which asset this dashboard is showing.
  //
  // `?asset=` is honoured so a link addresses a specific feed, but it is a value a stranger
  // can type, so it is validated against what this deployment actually prices *before* any
  // read goes out. It used to be passed straight through and corrected a moment later,
  // which meant a nonsense key produced a real 404 against `/api/asset` on the way to
  // recovering — the page looked right and the console said otherwise.
  //
  // `null` means "not resolved yet" and holds the reads back for the one request it takes
  // to find out; `undefined` would mean the deployment's default asset, which is a
  // different thing and would fetch the wrong feed for a valid `?asset=denver` link.
  const [assets, setAssets] = useState<AssetSummary[]>([]);
  const [assetKey, setAssetKey] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .assets()
      .then((list) => {
        if (!live) return;
        setAssets(list);
        const requested = new URLSearchParams(window.location.search).get("asset");
        const valid = requested && list.some((a) => a.key === requested);
        setAssetKey(valid ? requested : (list[0]?.key ?? null));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const swarm = useSwarm(chainId, assetKey);
  const stream = useRoundStream();

  const [account, setAccount] = useState<Address | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [provenance, setProvenance] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [agentDrawer, setAgentDrawer] = useState<string | null>(null);
  const [agentTrends, setAgentTrends] = useState<Record<string, number[]>>({});
  const toastSeq = useRef(0);

  const {deployment, agents, round, history, latestPrice, priceUnavailableReason, config, totals, bond, vault} =
    swarm;

  const pushToast = useCallback((t: Omit<Toast, "id">) => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), {...t, id}]);
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 9000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  // A finished round changes chain state; pull it in rather than waiting for the poll.
  //
  // Announced at most once per round: the stream replays its whole transcript whenever it
  // reconnects, so the `done` event legitimately arrives again and would otherwise stack a
  // duplicate toast for a round the reader has already been told about.
  const outcome = stream.outcome as {roundId?: string; capped?: boolean} | null;
  const announced = useRef(new Set<string>());
  useEffect(() => {
    if (!outcome) return;
    void swarm.refresh();

    const key = outcome.roundId ?? "unknown";
    if (announced.current.has(key)) return;
    announced.current.add(key);

    pushToast({
      kind: "good",
      title: `Round #${outcome.roundId ?? ""} settled`,
      detail: outcome.capped ? "Deviation cap engaged — posted price clamped." : undefined,
    });
    // swarm.refresh identity changes each render; the outcome object is the real trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome]);

  useEffect(() => {
    if (stream.error) pushToast({kind: "alert", title: "Round failed", detail: stream.error});
  }, [stream.error, pushToast]);

  useEffect(() => {
    if (!stream.startError) return;
    pushToast({kind: "alert", title: "Could not start the round", detail: stream.startError});
    stream.clearStartError();
  }, [stream.startError, stream, pushToast]);

  // Recent deviation per agent, for the sparklines. Fetched once and after each settled
  // round rather than on the 6s poll — the history only changes when a round does.
  useEffect(() => {
    if (agents.length === 0) return;
    const base = import.meta.env.VITE_API_URL ?? "http://localhost:8787";
    let live = true;
    void Promise.all(
      agents
        .map((a) => a.agentId)
        .filter((id): id is string => !!id)
        .map((id) =>
          fetch(`${base}/api/agent?id=${encodeURIComponent(id)}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((d: AgentRecord | null) => [id, d] as const)
            .catch(() => [id, null] as const),
        ),
    ).then((entries) => {
      if (!live) return;
      const next: Record<string, number[]> = {};
      for (const [id, d] of entries) {
        if (!d) continue;
        next[id] = d.history
          .filter((h) => h.deviationBps != null)
          .slice(-12)
          .map((h) => h.deviationBps as number);
      }
      setAgentTrends(next);
    });
    return () => {
      live = false;
    };
    // Re-fetch when the agent set changes or a round settles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents.length, outcome]);

  const loadError = swarm.error;
  const firstLoad = swarm.loading && !deployment;

  const namedAgents = useMemo(() => [...agents].sort((a, b) => Number(b.weight - a.weight)), [agents]);

  async function withWallet(label: string, fn: (account: Address) => Promise<Hex>) {
    try {
      setBusy(label);
      const addr = account ?? (await connectWallet(chainId));
      setAccount(addr);
      const hash = await fn(addr);
      await publicClientFor(chainId).waitForTransactionReceipt({hash});
      pushToast({kind: "good", title: `${label} confirmed`, href: txLink(chainId, hash)});
      await swarm.refresh();
    } catch (e) {
      pushToast({kind: "alert", title: label, detail: e instanceof Error ? e.message : String(e)});
    } finally {
      setBusy(null);
    }
  }

  const finalizeRound = () =>
    withWallet("Finalize round", (addr) =>
      walletClientFor(chainId, addr).writeContract({
        address: deployment!.consensusRound,
        abi: consensusRoundAbi,
        functionName: "finalize",
        args: [round!.roundId],
        chain: null,
        account: addr,
      }),
    );

  const disputePrice = async () => {
    const bond = await publicClientFor(chainId).readContract({
      address: deployment!.priceFeed,
      abi: priceFeedAbi,
      functionName: "disputeBond",
    });
    await withWallet("Dispute price", (addr) =>
      walletClientFor(chainId, addr).writeContract({
        address: deployment!.priceFeed,
        abi: priceFeedAbi,
        functionName: "dispute",
        args: [deployment!.assetId, round!.roundId],
        value: bond,
        chain: null,
        account: addr,
      }),
    );
  };

  const now = Math.floor(Date.now() / 1000);
  const roundLive = round != null && (round.state === "Committing" || round.state === "Revealing");
  const canFinalize = roundLive && now > round!.revealDeadline;

  const roundRecord = round ? history.find((h) => h.roundId === round.roundId) : undefined;
  const roundVoided = roundRecord?.voided === true;
  const roundDisputed = roundRecord?.disputed === true;
  const provisional =
    round?.state === "Finalized" &&
    roundRecord != null &&
    !roundVoided &&
    !roundDisputed &&
    now < roundRecord.maturesAt;

  const canRun = health.inferenceTransports.length > 0 && !serviceError;
  const runBlocked = stream.running || stream.starting || !canRun;

  const startRound = useCallback(() => {
    if (runBlocked) return;
    void stream.start([]);
  }, [runBlocked, stream]);

  const exportRound = useCallback(() => {
    if (!round) return;
    // Straight to the endpoint: it sets content-disposition, so the browser saves it
    // rather than rendering 50KB of JSON into a tab.
    const base = import.meta.env.VITE_API_URL ?? "http://localhost:8787";
    window.location.href = `${base}/api/round/${round.roundId}/export`;
  }, [round]);

  const copyRoundAsMarkdown = useCallback(async () => {
    if (!round) return;
    const rows = round.submissions
      .filter((s2) => s2.revealed)
      .map(
        (s2) =>
          `| ${s2.agentId ?? s2.agent} | ${s2.methodology ?? ""} | ${usd(s2.price)} | ` +
          `${(s2.deviationBps / 100).toFixed(1)}% | ${s2.slashed ? "slashed" : "accurate"} |`,
      )
      .join("\n");
    // The asset actually on screen, not the deployment's default.
    //
    // This used to read `deployment.assetDescription`, which is the manifest default, so a
    // Denver round copied out as "Austin TX Class-B office" — Denver's prices under
    // Austin's name, in a snippet whose whole purpose is to be pasted somewhere else. The
    // server-side export carried the identical bug and was fixed the same way.
    const shown = assets.find((a) => a.key === assetKey);
    const assetLabel = shown
      ? `${shown.name ?? shown.key} — ${shown.description}`
      : (deployment?.assetDescription ?? "");

    const md = [
      `### SwarmNAV round ${round.roundId} — ${assetLabel}`,
      "",
      `Posted price **${usd(round.finalPrice)}** per share` +
        (round.capped ? ` (deviation cap engaged; raw median ${usd(round.rawMedian)})` : ""),
      "",
      "| Agent | Methodology | Valuation | Deviation | Outcome |",
      "|---|---|---|---|---|",
      rows,
      "",
      `Chain ${chainId} · ConsensusRound \`${deployment?.consensusRound ?? ""}\``,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(md);
      pushToast({kind: "good", title: "Round copied as markdown"});
    } catch {
      pushToast({kind: "alert", title: "Could not access the clipboard"});
    }
  }, [round, deployment, assets, assetKey, chainId, pushToast]);

  const selectAsset = useCallback((key: string) => {
    setAssetKey(key);
    const url = new URL(window.location.href);
    url.searchParams.set("asset", key);
    window.history.replaceState({}, "", url);
  }, []);

  const startAttack = useCallback(() => {
    if (runBlocked) return;
    void stream.start(["comps"]);
  }, [runBlocked, stream]);

  // Keyboard: this is a console, and a console is faster from the keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Escape") {
        if (provenance) setProvenance(null);
        else if (showHelp) setShowHelp(false);
      }
      if (e.key === "?") setShowHelp((v) => !v);
      // A drawer is open: the round shortcuts would fire behind it.
      if (provenance || showHelp) return;
      if (e.key.toLowerCase() === "r") startRound();
      if (e.key.toLowerCase() === "a") startAttack();
      if (e.key.toLowerCase() === "e") exportRound();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [provenance, showHelp, startRound, startAttack, exportRound]);

  // Deep links, so a judge can be sent straight to the evidence rather than told where to
  // click: ?provenance=<hash> opens that document, ?round=N or ?agent=id scrolls to and
  // highlights the row it names.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const hash = q.get("provenance");
    if (hash) setProvenance(hash);

    const target = q.get("agent") ?? (q.get("round") ? `round-${q.get("round")}` : null);
    if (!target) return;
    // The tables render after the first chain read, so wait for the node to exist.
    let tries = 0;
    const find = setInterval(() => {
      const el = document.querySelector<HTMLElement>(`[data-deeplink="${CSS.escape(target)}"]`);
      if (el) {
        clearInterval(find);
        el.scrollIntoView({behavior: "smooth", block: "center"});
        el.classList.add("deeplink-target");
        el.focus?.();
      } else if (++tries > 40) {
        clearInterval(find);
      }
    }, 250);
    return () => clearInterval(find);
  }, []);

  const priceNumber = latestPrice ? Number(formatEther(latestPrice.price)) : null;
  const priceFlash = useFlash(latestPrice?.roundId?.toString());

  return (
    <>
      <a className="skip" href="#main">
        Skip to the consensus price
      </a>
      <header className="topbar">
        <div className="inner">
          <Brand />
          <div className="spacer" />

          {stream.running && (
            <span className="badge live roundlive">
              <span className="cell" />
              round live
            </span>
          )}
          <span className="badge network" title={`${health.rpc ?? ""}`}>
            <span className="cell" style={{color: loadError ? "var(--alert)" : "var(--good)"}} />
            {health.network}
          </span>
          <span className="badge diagnostic" title="Real model inference — no fallback valuation exists">
            {canRun ? health.inferenceTransports.join(" · ") : "inference offline"}
          </span>

          {account ? (
            <span className="badge good">
              <span className="cell" />
              <span className="mono">
                {account.slice(0, 6)}…{account.slice(-4)}
              </span>
            </span>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() =>
                connectWallet(chainId)
                  .then(setAccount)
                  .catch((e) => pushToast({kind: "alert", title: "Wallet", detail: e.message}))
              }
            >
              <Icon name="wallet" size={14} />
              Connect
            </button>
          )}
        </div>
      </header>

      <main className="shell" id="main">
        {serviceError && (
          <Notice tone="head" icon="alert" style={{marginBottom: "var(--row)"}}>
            <strong>The provenance service is unreachable.</strong>
            <div style={{marginTop: 6}}>
              Every figure below is still read straight from the chain and is still correct —
              the price, the swarm, the history and the settlement record do not depend on this
              service. What it does hold is the reasoning behind each submission and the ability
              to drive a round, so those are unavailable until it is back. The page retries on
              its own and will recover without a reload.
            </div>
            <div className="faint mono tiny" style={{marginTop: 8, overflowWrap: "anywhere"}}>
              {serviceError}
            </div>
          </Notice>
        )}
        {loadError && (
          <Notice tone="alert" style={{marginBottom: 16}}>
            <strong>Could not read chain state.</strong>
            <div className="mono tiny" style={{marginTop: 6, overflowWrap: "anywhere"}}>{loadError}</div>
            <div className="faint" style={{marginTop: 6}}>
              Figures below may be stale. Retrying automatically.
            </div>
          </Notice>
        )}

        {/* --------------------------------------------------- consensus price */}
        <section className="block">
          <div className="block-head">
            <h2>Consensus price</h2>
            {assets.length > 1 ? (
              <div className="assets" role="group" aria-label="Asset">
                {assets.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    className={`asset-tab${a.key === assetKey ? " on" : ""}`}
                    aria-pressed={a.key === assetKey}
                    onClick={() => selectAsset(a.key)}
                    title={a.description}
                  >
                    {a.name ?? a.key}
                  </button>
                ))}
              </div>
            ) : (
              <span className="faint tiny mono">{deployment?.assetDescription}</span>
            )}
            <div className="spacer" />
            {latestPrice && (
              <span className="badge live">
                <span className="cell" />
                servable
              </span>
            )}
          </div>

          <div className="price-region">
            <div className="price-figure">
            {firstLoad ? (
              <div style={{margin: "10px 0 8px"}}>
                <Skeleton w="52%" h={52} />
              </div>
            ) : latestPrice && priceNumber != null ? (
              <div className={`price-display${priceFlash ? " flash-up" : ""}`}>
                <span className="cur">$</span>
                <AnimatedNumber
                  value={priceNumber}
                  format={(n) => n.toLocaleString(undefined, {maximumFractionDigits: 0})}
                />
                <span className="unit">per share</span>
              </div>
            ) : (
              <div className="price-display unavailable">Not servable</div>
            )}

            {latestPrice ? (
              <div className="price-meta">
                <span>round {latestPrice.roundId.toString()}</span>
                <span className="sep">/</span>
                <span>
                  {new Date(latestPrice.updatedAt * 1000).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
                <Staleness updatedAt={latestPrice.updatedAt} maxAgeSeconds={config?.maxAgeSeconds ?? null} />
              </div>
            ) : null}
            {latestPrice ? (
              <Agreement round={round} />
            ) : (
              <div style={{marginTop: 12, maxWidth: "60ch"}}>
                <Notice tone="head">
                  {priceUnavailableReason}
                  <div className="faint" style={{marginTop: 6}}>
                    <code>latestPrice()</code> reverts rather than returning a stale or zero number.
                    A lending market that reads zero liquidates everybody.
                  </div>
                </Notice>
              </div>
            )}
            </div>

          <div className="price-controls">
            <div className="row" style={{gap: 8}}>
              <button type="button" className="btn primary" onClick={startRound} disabled={runBlocked}>
                <Icon name={stream.running ? "spinner" : "play"} size={14} className={stream.running ? "spin" : undefined} />
                {stream.running ? "Round running…" : "Run valuation round"}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={startAttack}
                disabled={runBlocked}
                title="Feeds one agent a corrupted comparable-sales dossier"
              >
                <Icon name="bolt" size={14} />
                Attack
              </button>
            </div>

            <p className="faint tiny" style={{margin: "10px 0 0"}}>
              {canRun ? (
                <>
                  Four models value the asset independently, then commit, reveal and settle on chain.
                  About two minutes. <kbd>R</kbd> to run, <kbd>A</kbd> to attack.
                </>
              ) : (
                <>
                  No inference transport configured, so a round cannot run. SwarmNAV has no fallback
                  valuation by design — set <code>ANTHROPIC_API_KEY</code> or sign in to the Claude CLI.
                </>
              )}
            </p>

            {roundLive && (
              <div className="row" style={{marginTop: 12, gap: 8}}>
                <button type="button" className="btn sm" onClick={finalizeRound} disabled={busy != null || !canFinalize}>
                  <Icon name="check" size={13} />
                  {busy === "Finalize round" ? "Finalizing…" : "Finalize"}
                </button>
              </div>
            )}
            {provisional && (
              <div className="row" style={{marginTop: 12, gap: 8}}>
                <button type="button" className="btn sm" onClick={disputePrice} disabled={busy != null}>
                  <Icon name="gavel" size={13} />
                  {busy === "Dispute price" ? "Disputing…" : "Dispute this price"}
                </button>
              </div>
            )}
          </div>
          </div>
        </section>

        {/* ------------------------------------------------------ live round */}
        {(stream.running || stream.log.length > 0) && (
          <LiveRound stream={stream} chainId={chainId} />
        )}

        <Keeper health={health} onRefresh={refreshHealth} />

        {/* ------------------------------------------------------------ main */}
        <div className="grid main">
          <section className="block">
            <div className="block-head">
              <h2>Price history</h2>
              <div className="spacer" />
              <span className="faint tiny">
                {history.length} {history.length === 1 ? "round" : "rounds"} on chain
              </span>
            </div>
            <div className="block-body">
              {firstLoad ? <Skeleton w="100%" h={132} /> : <PriceHistory history={history} />}
            </div>
          </section>

          <section className="block">
            <div className="block-head">
              <h2>Round {round ? `#${round.roundId}` : ""}</h2>
              <div className="spacer" />
              <span
                className={`badge ${
                  roundLive
                    ? "accent"
                    : round?.state === "Failed" || roundVoided
                      ? "neg"
                      : roundDisputed
                        ? "warn"
                        : round
                          ? "pos"
                          : ""
                }`}
              >
                {roundLive && <span className="cell" />}
                {roundVoided ? "voided" : roundDisputed ? "disputed" : (round?.state ?? "none")}
              </span>
            </div>
            <div className="block-body">
              {round ? (
                <>
                  <div className="kv">
                    <span className="k">Committed</span>
                    <span className="v">{round.committed.length}</span>
                  </div>
                  <div className="kv">
                    <span className="k">Revealed</span>
                    <span className="v">
                      {round.revealed.length} / {config?.minQuorum ?? "?"} needed
                    </span>
                  </div>
                  {round.state === "Finalized" && (
                    <>
                      <div className="kv">
                        <span className="k">Raw median</span>
                        <span className="v">{usd(round.rawMedian)}</span>
                      </div>
                      <div className="kv">
                        <span className="k">Posted price</span>
                        <span className="v big">{usd(round.finalPrice)}</span>
                      </div>
                    </>
                  )}

                  {round.capped && (
                    <Notice tone="head" icon="shield" style={{marginTop: 12}}>
                      <strong>Deviation cap engaged.</strong> The median moved further than{" "}
                      {(config!.maxDeviationBps / 100).toFixed(0)}% in one round, so the posted price
                      was clamped. Agents were still judged against the raw median — otherwise the
                      circuit breaker would slash honest agents for reporting a real move.
                    </Notice>
                  )}
                  {roundDisputed && (
                    <Notice tone="head" icon="gavel" style={{marginTop: 12}}>
                      <strong>Under dispute.</strong> A challenger has bonded against this price, so
                      it is not servable while the challenge is open. Consumers continue on the last
                      undisputed price.
                    </Notice>
                  )}
                  {roundVoided && (
                    <Notice tone="alert" icon="gavel" style={{marginTop: 12}}>
                      <strong>Voided by dispute.</strong> Struck from the feed, never served, and
                      skipped when anchoring the deviation cap.
                    </Notice>
                  )}
                  {provisional && (
                    <Notice style={{marginTop: 12}}>
                      <strong>Provisional.</strong> Inside its dispute window and not yet consumable
                      downstream.
                    </Notice>
                  )}
                </>
              ) : (
                <div className="empty">
                  <Icon name="inbox" size={30} className="ico" />
                  <h3>No round yet</h3>
                  <p>
                    A round takes about two minutes: four models reason independently, seal their
                    answers, reveal, and the chain settles who was right. Run one above.
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* ----------------------------------------------------- submissions */}
        {round && round.committed.length > 0 && (
          <Submissions
            round={round}
            config={config}
            onAudit={(h) => setProvenance(h)}
            onExport={exportRound}
            onCopyMarkdown={copyRoundAsMarkdown}
          />
        )}

        {/* ---------------------------------------------------------- swarm */}
        <section className="block">
          <div className="block-head">
            <h2>Agent swarm</h2>
                <span className="faint tiny">click an agent for its full record</span>
          </div>
          <div className="block-body flush">
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th className="right">Bond</th>
                    <th>Reputation</th>
                    <th className="right">Weight</th>
                    <th className="right">Accuracy</th>
                    <th>Trend</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {firstLoad
                    ? [0, 1, 2, 3].map((i) => (
                        <tr key={i}>
                          <td colSpan={7}>
                            <Skeleton w="100%" h={18} />
                          </td>
                        </tr>
                      ))
                    : namedAgents.map((a, i) => {
                        const repPct = Number(a.reputationBps) / 100;
                        const live = stream.agents[a.agentId ?? ""];
                        return (
                          <tr
                            key={a.address}
                            className="enter"
                            style={{animationDelay: `${i * 45}ms`}}
                            data-deeplink={a.agentId ?? a.address}
                            tabIndex={a.agentId ? 0 : -1}
                            role={a.agentId ? "button" : undefined}
                            aria-label={a.agentId ? `Open the full record for ${a.agentId}` : undefined}
                            onClick={a.agentId ? () => setAgentDrawer(a.agentId!) : undefined}
                            onKeyDown={
                              a.agentId
                                ? (e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      setAgentDrawer(a.agentId!);
                                    }
                                  }
                                : undefined
                            }
                          >
                            <td>
                              <div className="cell-stack">
                                <span className="who">
                                  {a.agentId ?? "unknown"}
                                  {/*
                                    Only while the round is actually running. Being fed a
                                    corrupted dossier is a property of one round, but this
                                    table is standing state — leaving the badge here after
                                    the round settles reads as "this agent is compromised"
                                    rather than "this agent was targeted once", which is a
                                    different and untrue claim.
                                  */}
                                  {stream.running && live?.rogue && (
                                    <span className="badge alert" style={{marginLeft: 8}}>
                                      corrupted feed
                                    </span>
                                  )}
                                </span>
                                <a
                                  className="what"
                                  href={addressLink(chainId, a.address)}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {a.methodology ?? `${a.address.slice(0, 10)}…`}
                                </a>
                              </div>
                            </td>
                            <td className="right num">
                              {fmtEther(a.stake, 3)}{" "}
                              <span className="faint">{deployment?.stakeSymbol ?? "SWARM"}</span>
                            </td>
                            <td>
                              <div className="row" style={{gap: 9, flexWrap: "nowrap"}}>
                                <span className={`meter${repPct >= 90 ? " good" : ""}`}>
                                  <i style={{transform: `scaleX(${Math.min(repPct, 100) / 100})`}} />
                                </span>
                                <span className="num faint tiny" style={{width: 44, textAlign: "right"}}>
                                  {repPct.toFixed(1)}%
                                </span>
                              </div>
                            </td>
                            <td className="right num">{fmtEther(a.weight, 4)}</td>
                            <td className="right num">
                              {a.roundsAccurate}/{a.roundsSeen}
                            </td>
                            <td>
                              <Sparkline
                                points={agentTrends[a.agentId ?? ""] ?? []}
                                outlierBps={config?.outlierThresholdBps ?? 2000}
                              />
                            </td>
                            <td>
                              {a.active ? (
                                <span className="badge good">active</span>
                              ) : a.roundsSlashed > 0 ? (
                                <span className="badge alert">ejected</span>
                              ) : (
                                <span className="badge">inactive</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
        <p className="prose faint tiny" style={{padding: "var(--row-half) var(--row) 0"}}>
          Weight is linear in bond, so splitting a stake across identities is exactly weight-neutral —
          and every new identity restarts at ~1% reputation. Sybil splitting is strictly worse than
          staking once.
        </p>

        {/* ------------------------------------------------------ economics */}
        <div className="grid three">
          <section className="block">
            <div className="block-head">
              <h2>Bonded capital</h2>
              <div className="spacer" />
              {bond && (
                <span
                  className={`badge ${bond.backingBps >= 10_000 ? "good" : bond.backingBps >= 5_000 ? "head" : "alert"}`}
                  title="Share of circulating $SWARM the redeemer could actually pay out in the gas asset"
                >
                  {(bond.backingBps / 100).toFixed(0)}% backed
                </span>
              )}
            </div>
            <div className="block-body">
              <div className="stat" style={{marginBottom: 12}}>
                <div className="stat-value">
                  {totals ? fmtEther(totals.staked, 3) : "—"}{" "}
                  <span className="faint" style={{fontSize: "var(--fs-sm)"}}>
                    {deployment?.stakeSymbol ?? "SWARM"}
                  </span>
                </div>
              </div>
              <div className="kv">
                <span className="k">Slash pool</span>
                <span className="v">{totals ? fmtEther(totals.slashPool, 4) : "—"}</span>
              </div>
              <div className="kv">
                <span className="k">Min bond</span>
                <span className="v">{totals ? fmtEther(totals.minStake, 2) : "—"}</span>
              </div>
              <div className="kv">
                <span className="k">Rounds run</span>
                <span className="v">{totals?.roundCount.toString() ?? "—"}</span>
              </div>
              {bond && (
                <>
                  <div className="kv">
                    <span className="k">
                      <span
                        className="term"
                        title="$SWARM issued, against an immutable cap. The cap is what stops a posted bond being diluted."
                      >
                        $SWARM issued
                      </span>
                    </span>
                    <span className="v">
                      {fmtEther(bond.supply, 0)}{" "}
                      <span className="faint">/ {fmtEther(bond.cap, 0)} cap</span>
                    </span>
                  </div>
                  <div className="kv">
                    <span className="k">
                      <span
                        className="term"
                        title="Native coin held by the redeemer. This is the floor under every bond; slashing only deters an attacker as far as it goes."
                      >
                        Redemption floor
                      </span>
                    </span>
                    <span className="v">
                      {fmtEther(bond.floorWei, 4)} {deployment?.symbol}
                      {bond.locked && (
                        <span className="badge good" style={{marginLeft: 8}}>
                          locked
                        </span>
                      )}
                    </span>
                  </div>
                </>
              )}
            </div>
            {bond && bond.backingBps < 10_000 && (
              <div style={{padding: "0 var(--row) var(--row)"}}>
                <Notice tone="head" icon="shield">
                  <strong>The bond is {(bond.backingBps / 100).toFixed(0)}% backed.</strong> Slashing
                  only deters an agent as far as $SWARM is worth something, and right now the
                  redeemer could cover that share of circulating supply. Funding it deepens the
                  floor under every bond.
                </Notice>
              </div>
            )}
          </section>

          <section className="block">
            <div className="block-head">
              <h2>Safety parameters</h2>
            </div>
            <div className="block-body">
              <div className="kv">
                <span className="k">
                  <span className="term" title="Largest move the posted price may make in one round.">
                    Max move / round
                  </span>
                </span>
                <span className="v">{config ? `${(config.maxDeviationBps / 100).toFixed(0)}%` : "—"}</span>
              </div>
              <div className="kv">
                <span className="k">
                  <span className="term" title="Distance from the median beyond which a reveal is slashed.">
                    Outlier band
                  </span>
                </span>
                <span className="v">{config ? `${(config.outlierThresholdBps / 100).toFixed(0)}%` : "—"}</span>
              </div>
              <div className="kv">
                <span className="k">Quorum</span>
                <span className="v">{config?.minQuorum ?? "—"} reveals</span>
              </div>
              <div className="kv">
                <span className="k">Dispute window</span>
                <span className="v">{deployment ? `${deployment.disputeWindow}s` : "—"}</span>
              </div>
            </div>
          </section>

          <VaultPanel vault={vault} latestPrice={latestPrice?.price} />
        </div>

        {/* ------------------------------------------------------- contracts */}
        <section className="block">
          <div className="block-head">
            <h2>Contracts</h2>
            <span className="faint tiny">every figure above is read from these</span>
          </div>
          <div className="block-body">
            {deployment &&
              (
                [
                  ["ConsensusRound", deployment.consensusRound],
                  ["AgentRegistry", deployment.agentRegistry],
                  ["PriceFeed", deployment.priceFeed],
                  ["RWACollateralVault", deployment.collateralVault],
                  ["SwarmNAVAggregatorV3", deployment.aggregatorV3],
                  ["SwarmToken", deployment.swarmToken],
                  ["SwarmRedeemer", deployment.swarmRedeemer],
                  ["RWAShareToken", deployment.rwaShareToken],
                  ["USDX", deployment.usdx],
                ] as [string, Address | undefined][]
              )
                .filter((entry): entry is [string, Address] => entry[1] != null)
                .map(([name, addr]) => (
                  <div className="kv" key={name}>
                    <span className="k">
                      {name}
                      {name === "SwarmNAVAggregatorV3" && (
                        <span className="faint tiny" style={{marginLeft: 8}}>
                          Chainlink AggregatorV3Interface
                        </span>
                      )}
                      {name === "SwarmToken" && (
                        <span className="faint tiny" style={{marginLeft: 8}}>
                          the bond asset
                        </span>
                      )}
                      {name === "SwarmRedeemer" && (
                        <span className="faint tiny" style={{marginLeft: 8}}>
                          redeems $SWARM for {deployment.symbol}
                        </span>
                      )}
                    </span>
                    <span className="v">
                      <Hash value={addr} href={addressLink(chainId, addr)} chars={8} label={name} />
                    </span>
                  </div>
                ))}
          </div>
        </section>
      </main>

      {showHelp && <HelpOverlay onClose={() => setShowHelp(false)} />}
      {agentDrawer && (
        <AgentDrawer
          agentId={agentDrawer}
          outlierBps={config?.outlierThresholdBps ?? 2000}
          chainId={chainId}
          onClose={() => setAgentDrawer(null)}
          onAudit={(h) => {
            setAgentDrawer(null);
            setProvenance(h);
          }}
        />
      )}
      {provenance && (
        <ProvenanceDrawer sourceHash={provenance} chainId={chainId} onClose={() => setProvenance(null)} />
      )}
      <Toasts items={toasts} dismiss={dismissToast} />
    </>
  );
}

/* ============================================================ agreement */

/**
 * How far apart the four methodologies actually landed.
 *
 * A consensus price published without its spread hides the most useful thing the round
 * knows. Four models within 2% of each other and four models 40% apart produce the same
 * median and are not the same evidence — and on an asset with no market, 40% is the normal
 * case rather than the alarming one. Saying so is the honest position: this feed's value is
 * that it makes a defensible number out of genuine disagreement, not that the models agree.
 *
 * Computed here from the round's own revealed submissions, which the dashboard already
 * reads from chain, rather than from the API — the same rule every other consensus figure
 * on this page follows.
 */
function Agreement({round}: {round: RoundView | null}) {
  if (!round) return null;

  const revealed = round.submissions.filter((s) => s.revealed);
  if (revealed.length < 2) return null;

  const median = round.rawMedian;
  if (median <= 0n) return null;

  const prices = revealed.map((s) => s.price);
  const low = prices.reduce((a, b) => (b < a ? b : a));
  const high = prices.reduce((a, b) => (b > a ? b : a));
  const spreadBps = Number(((high - low) * 10_000n) / median);

  return (
    <div className="agreement">
      <span className="faint tiny">
        {revealed.length} valuations spanned{" "}
        <span className="num">{usd(low)}</span>–<span className="num">{usd(high)}</span>, a{" "}
        <span className="num">{(spreadBps / 100).toFixed(1)}%</span> spread around the median.
      </span>
    </div>
  );
}

/* ============================================================ staleness */

/**
 * How long the posted price stays servable.
 *
 * This is the consumer's actual question. `latestPrice` reverts once a price is older than
 * the asset's `maxAge`, so a lending market integrating this feed does not gradually get
 * worse data — it stops getting data. A number on screen with no indication of when it
 * expires invites exactly the wrong assumption, which is that it will still be there.
 *
 * The threshold comes from the `AssetRegistered` log (see `maxAgeOf`); when that read
 * fails this renders nothing rather than guessing at a deadline.
 */
function Staleness({updatedAt, maxAgeSeconds}: {updatedAt: number; maxAgeSeconds: number | null}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (maxAgeSeconds == null) return null;

  const staleAt = (updatedAt + maxAgeSeconds) * 1000;
  const left = Math.round((staleAt - now) / 1000);

  if (left <= 0) {
    return (
      <>
        <span className="sep">/</span>
        <span className="is-alert">stale — feed reverts</span>
      </>
    );
  }

  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  // Seconds only matter once they are the story; an hours-away deadline that ticks every
  // second reads as a stopwatch rather than a status.
  const time = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;

  // The last tenth of the window is when a consumer would want to act on it.
  const urgent = left < maxAgeSeconds / 10;

  return (
    <>
      <span className="sep">/</span>
      <span className={urgent ? "is-alert" : undefined} title={`Servable until ${new Date(staleAt).toLocaleString()}`}>
        stale in {time}
      </span>
    </>
  );
}

/* ============================================================ live round */

function LiveRound({
  stream,
  chainId,
}: {
  stream: ReturnType<typeof useRoundStream>;
  chainId: number;
}) {
  const logRef = useRef<HTMLDivElement>(null);
  const activeIdx = stream.phase ? PHASE_ORDER.indexOf(stream.phase) : -1;

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [stream.log.length]);

  return (
    <section className="block" style={{marginTop: 16}}>
      <div className="block-head">
        {/* "Live" belongs to a round that is actually running. Once it settles this is a
            record of what happened, and calling it live makes a reader distrust the rest
            of the page. */}
        <h2>{stream.running ? "Live round" : "Last round"}</h2>
        {stream.roundId && <span className="badge">#{stream.roundId}</span>}
        <div className="spacer" />
        {stream.countdown != null && (
          <span className="badge live">
            <Icon name="clock" size={12} />
            commit closes in {stream.countdown}s
          </span>
        )}
        {stream.running ? (
          <span className="badge live" title="A round is in progress">
            <span className="cell" />
            running
          </span>
        ) : (
          <span
            className="badge"
            title={
              stream.connected
                ? "Subscribed to the round event stream"
                : "Lost the event stream; retrying with backoff"
            }
          >
            <span className="cell" style={{color: stream.connected ? "var(--good)" : "var(--head)"}} />
            {stream.connected ? "connected" : "reconnecting"}
          </span>
        )}
      </div>

      <div className="block-body">
        <div className="phases">
          {PHASE_ORDER.map((p, i) => {
            const state = activeIdx < 0 ? (stream.outcome ? "done" : "") : i < activeIdx ? "done" : i === activeIdx ? "active" : "";
            return (
              <div key={p} className={`phase ${state}`}>
                <div className="rail">
                  <i style={state === "active" ? {transform: "scaleX(0.62)"} : undefined} />
                </div>
                <div className="label">
                  {state === "active" && <span className="cell" />}
                  {PHASE_LABEL[p as Phase]}
                </div>
              </div>
            );
          })}
        </div>

        <div className="phases-summary">
          {stream.phase ? (
            <>
              <span className="cell" />
              {PHASE_LABEL[stream.phase]}
              <span className="faint">
                · step {activeIdx + 1} of {PHASE_ORDER.length}
              </span>
            </>
          ) : (
            <span className="faint">round complete</span>
          )}
        </div>

        <div className="agent-live">
          {Object.entries(stream.agents).map(([id, a]) => (
            <div key={id} className={`agent-cell${a.rogue ? " rogue" : ""}${a.state === "committed" ? " is-sealed" : ""}`}>
              <div className="row" style={{gap: 7, flexWrap: "nowrap"}}>
                <Icon
                  name={
                    a.state === "researching"
                      ? "spinner"
                      : a.state === "committed"
                        ? "shield"
                        : a.state === "revealed"
                          ? "checkCircle"
                          : "pulse"
                  }
                  size={14}
                  className={a.state === "researching" ? "spin" : undefined}
                />
                <span className="who">{id}</span>
                {a.rogue && <span className="badge alert">corrupted</span>}
              </div>
              {/* Per share, because that is the unit the round settles in and the unit
                  every other figure on this page uses. The whole-asset valuation the model
                  actually produced is one hover away. */}
              <div
                className="agent-cell-value num"
                title={a.valuationUsd != null ? `${usdN(a.valuationUsd)} for the whole asset` : undefined}
              >
                {a.state === "committed" ? (
                  <span>sealed</span>
                ) : a.pricePerShareWei != null ? (
                  <>
                    {usdN(Number(a.pricePerShareWei) / 1e18)}
                    <span className="faint" style={{fontSize: "var(--fs-xs)"}}>
                      {" "}
                      /share
                    </span>
                  </>
                ) : (
                  <span className="faint">thinking…</span>
                )}
              </div>
              <div className="faint tiny">
                {a.state === "researching"
                  ? "running inference"
                  : a.state === "valued"
                    ? a.ms
                      ? `valued in ${(a.ms / 1000).toFixed(1)}s`
                      : "valued"
                    : a.state === "committed"
                      ? "committed on chain"
                      : "revealed"}
                {a.tx && (
                  <>
                    {" · "}
                    <a href={txLink(chainId, a.tx as Hex)} target="_blank" rel="noreferrer">
                      tx
                    </a>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="log" ref={logRef} role="log" aria-live="polite" aria-label="Round progress">
        {stream.log.length === 0 ? (
          <div className="line">
            <span className="m faint">waiting for the round to start…</span>
          </div>
        ) : (
          stream.log.map((l) => (
            <div key={l.id} className={`line ${l.level === "ok" ? "ok" : l.level === "error" ? "bad" : l.level === "warn" ? "hi" : ""}`}>
              <span className="t">
                {new Date(l.at).toLocaleTimeString(undefined, {hour12: false})}
              </span>
              <span className="m">{l.message}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/* ============================================================ submissions */

function Submissions({
  round,
  config,
  onAudit,
  onExport,
  onCopyMarkdown,
}: {
  round: NonNullable<ReturnType<typeof useSwarm>["round"]>;
  config: ReturnType<typeof useSwarm>["config"];
  onAudit: (hash: string) => void;
  onExport: () => void;
  onCopyMarkdown: () => void;
}) {
  const revealed = round.submissions.filter((s) => s.revealed);
  const outlierBps = config?.outlierThresholdBps ?? 2000;

  // What a naive averaging oracle would have posted. This is the whole argument for
  // stake-weighted median in one number: one corrupted agent drags a mean, and cannot
  // drag a median.
  const counterfactual = useMemo(() => {
    if (revealed.length < 2 || round.state !== "Finalized") return null;
    const prices = revealed.map((s) => Number(formatEther(s.price)));
    const mean = prices.reduce((a, b) => a + b, 0) / prices.length;
    const posted = Number(formatEther(round.finalPrice));
    if (posted === 0) return null;
    return {mean, posted, deltaPct: ((mean - posted) / posted) * 100};
  }, [revealed, round.finalPrice, round.state]);

  return (
    <>
      <section className="block">
        <div className="block-head" data-deeplink={`round-${round.roundId.toString()}`}>
          <h2>Submissions · round {round.roundId.toString()}</h2>
          <span className="faint tiny">click a revealed row to audit the reasoning behind it</span>
          <div className="spacer" />
          <button type="button" className="btn ghost sm" onClick={onCopyMarkdown} title="Copy this round as a markdown table">
            <Icon name="copy" size={13} />
            Copy
          </button>
          <button type="button" className="btn ghost sm" onClick={onExport} title="Download the full auditable record as JSON">
            <Icon name="external" size={13} />
            Export
          </button>
        </div>
        {revealed.length > 0 && (
          <div className="block-body" style={{paddingBottom: 4}}>
            <Distribution
              submissions={revealed}
              median={round.state === "Finalized" ? round.rawMedian : undefined}
              outlierBps={outlierBps}
            />
            {counterfactual && (
              <div className="counterfactual">
                <div className="cf-col">
                  <div className="stat-label">SwarmNAV posted</div>
                  <div className="num cf-value">{usdN(counterfactual.posted)}</div>
                  <div className="faint tiny">stake-weighted median</div>
                </div>
                <Icon name="arrowUp" size={15} className="cf-arrow" />
                <div className="cf-col">
                  <div className="stat-label">A naive mean would post</div>
                  <div className={`num cf-value ${Math.abs(counterfactual.deltaPct) > 1 ? "off" : ""}`}>
                    {usdN(counterfactual.mean)}
                  </div>
                  <div className="faint tiny">
                    {counterfactual.deltaPct >= 0 ? "+" : ""}
                    {counterfactual.deltaPct.toFixed(2)}% off · every outlier moves it
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="block-body flush">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th className="right">Valuation</th>
                  <th className="right">Weight</th>
                  <th className="right">Deviation</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {round.submissions.map((s, i) => (
                  <SubmissionRow
                    key={s.agent}
                    s={s}
                    index={i}
                    outlierThresholdBps={outlierBps}
                    onAudit={() => s.revealed && onAudit(s.sourceHash)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  );
}

/** Where every reveal sat, and which side of the outlier band it fell on. */
function Distribution({
  submissions,
  median,
  outlierBps,
}: {
  submissions: SubmissionView[];
  median?: bigint;
  outlierBps: number;
}) {
  const prices = submissions.map((s) => Number(formatEther(s.price)));
  const med = median != null ? Number(formatEther(median)) : prices.slice().sort((a, b) => a - b)[Math.floor(prices.length / 2)];

  const lo = Math.min(...prices, med * (1 - outlierBps / 10000));
  const hi = Math.max(...prices, med * (1 + outlierBps / 10000));
  const span = hi - lo || 1;
  const pos = (v: number) => `${((v - lo) / span) * 100}%`;

  return (
    <div>
      <div className="dist">
        <div className="axis" />
        <div
          className="band"
          style={{
            left: pos(med * (1 - outlierBps / 10000)),
            width: `${((med * (2 * outlierBps)) / 10000 / span) * 100}%`,
          }}
        />
        {submissions.map((s) => {
          const v = Number(formatEther(s.price));
          return (
            <span
              key={s.agent}
              className={`tick${s.deviationBps > outlierBps ? " out" : ""}`}
              style={{left: pos(v)}}
              title={`${s.agentId ?? s.agent}: ${usdN(v)}`}
            />
          );
        })}
        <span className="tick median" style={{left: pos(med)}} title={`median ${usdN(med)}`} />
        <span className="tick-label" style={{left: pos(med)}}>
          median
        </span>
      </div>
      <div className="row" style={{justifyContent: "space-between"}}>
        <span className="faint tiny num">{usdN(lo)}</span>
        <span className="faint tiny">
          shaded band = within {(outlierBps / 100).toFixed(0)}% of the median · outside it, the bond is slashed
        </span>
        <span className="faint tiny num">{usdN(hi)}</span>
      </div>
    </div>
  );
}

function SubmissionRow({
  s,
  index,
  outlierThresholdBps,
  onAudit,
}: {
  s: SubmissionView;
  index: number;
  outlierThresholdBps: number;
  onAudit: () => void;
}) {
  // A revealed row opens the provenance drawer, so it has to behave like a control:
  // reachable by keyboard, announced as a button, activated by Enter or Space. Mouse-only
  // would put the one feature that makes an AI valuation auditable out of reach.
  const interactive = s.revealed;
  const settled = useFlash(s.revealed ? `${s.agent}-${s.slashed}` : undefined, 1500);

  return (
    <tr
      className={[
        interactive ? "clickable" : "",
        "enter",
        settled ? (s.slashed ? "settle-neg" : "settle-pos") : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{animationDelay: `${index * 45}ms`}}
      onClick={interactive ? onAudit : undefined}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={interactive ? `Audit the reasoning behind ${s.agentId ?? "this agent"}'s valuation` : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onAudit();
              }
            }
          : undefined
      }
    >
      <td>
        <div className="cell-stack">
          <span className="who">{s.agentId ?? `${s.agent.slice(0, 10)}…`}</span>
          <span className="what">{s.methodology ?? "unknown methodology"}</span>
        </div>
      </td>
      <td className="right num">
        {s.revealed ? (
          usd(s.price)
        ) : (
          <span className="faint row" style={{justifyContent: "flex-end", gap: 5, flexWrap: "nowrap"}}>
            <Icon name="shield" size={12} />
            sealed
          </span>
        )}
      </td>
      <td className="right num faint">{fmtEther(s.weight, 4)}</td>
      <td className="right num">
        {s.revealed ? (
          <span style={{color: s.deviationBps > outlierThresholdBps ? "var(--alert)" : undefined}}>
            {(s.deviationBps / 100).toFixed(1)}%
          </span>
        ) : (
          "—"
        )}
      </td>
      <td>
        {!s.revealed ? (
          <span className="badge">committed</span>
        ) : s.slashed ? (
          <span className="badge alert">slashed</span>
        ) : (
          <span className="badge good">accurate</span>
        )}
      </td>
    </tr>
  );
}

/* ============================================================ vault */

function VaultPanel({
  vault,
  latestPrice,
}: {
  vault: ReturnType<typeof useSwarm>["vault"];
  latestPrice?: bigint;
}) {
  // Health is the number that decides whether a position gets liquidated, and it is a
  // function of the oracle price. Showing it here is what makes the feed's consequence
  // visible rather than asserted.
  const health = useMemo(() => {
    if (!vault || latestPrice == null || vault.totalDebt === 0n) return null;
    const collateralValue = (vault.totalCollateral * latestPrice) / 10n ** 18n;
    if (collateralValue === 0n) return null;
    const ltvBps = Number((vault.totalDebt * 10000n) / collateralValue);
    return {
      ltvBps,
      liquidatable: ltvBps > Number(vault.liquidationThresholdBps),
      pctOfThreshold: (ltvBps / Number(vault.liquidationThresholdBps)) * 100,
    };
  }, [vault, latestPrice]);

  return (
    <section className="block">
      <div className="block-head">
        <h2>Lending market</h2>
        <div className="spacer" />
        {health && (
          <span className={`badge ${health.liquidatable ? "neg" : health.pctOfThreshold > 85 ? "warn" : "pos"}`}>
            {health.liquidatable ? "liquidatable" : "healthy"}
          </span>
        )}
      </div>
      <div className="block-body">
        <p className="faint tiny" style={{marginTop: 0}}>
          A real vault on chain consuming this feed to value collateral.
        </p>
        {health && (
          <div style={{margin: "10px 0 14px"}}>
            <div className="row" style={{justifyContent: "space-between", marginBottom: 6}}>
              <span className="stat-label">Current LTV</span>
              <span className="num">{(health.ltvBps / 100).toFixed(1)}%</span>
            </div>
            <span className={`meter${health.pctOfThreshold > 85 ? "" : " good"}`}>
              <i
                style={{
                  transform: `scaleX(${Math.min(health.pctOfThreshold, 100) / 100})`,
                  background: health.liquidatable
                    ? "var(--alert)"
                    : health.pctOfThreshold > 85
                      ? "var(--head)"
                      : undefined,
                }}
              />
            </span>
          </div>
        )}
        <div className="kv">
          <span className="k">Max LTV</span>
          <span className="v">{vault ? `${(Number(vault.maxLtvBps) / 100).toFixed(0)}%` : "—"}</span>
        </div>
        <div className="kv">
          <span className="k">Liquidation at</span>
          <span className="v">
            {vault ? `${(Number(vault.liquidationThresholdBps) / 100).toFixed(0)}%` : "—"}
          </span>
        </div>
        <div className="kv">
          <span className="k">Collateral</span>
          <span className="v">{vault ? `${fmtEther(vault.totalCollateral, 2)} shares` : "—"}</span>
        </div>
        <div className="kv">
          <span className="k">Debt</span>
          <span className="v">{vault ? `${usd(vault.totalDebt)} USDX` : "—"}</span>
        </div>
      </div>
    </section>
  );
}
