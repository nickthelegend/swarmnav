import {useEffect, useMemo, useState} from "react";
import {formatEther, type Address, type Hex} from "viem";

import {addressLink, connectWallet, publicClientFor, txLink, walletClientFor} from "./lib/chain";
import {consensusRoundAbi, priceFeedAbi} from "./lib/abis";
import {api, type Health} from "./lib/api";
import {fmtEther, useSwarm, type SubmissionView} from "./lib/useSwarm";
import {PriceHistory} from "./components/PriceHistory";
import {ProvenanceDrawer} from "./components/ProvenanceDrawer";

const usd = (wei: bigint, dp = 0) =>
  `$${Number(formatEther(wei)).toLocaleString(undefined, {maximumFractionDigits: dp})}`;

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    api
      .health()
      .then(setHealth)
      .catch((e) => setHealthError(e instanceof Error ? e.message : String(e)));
  }, []);

  if (healthError) {
    return (
      <Shell>
        <div className="notice bad">
          <strong>Cannot reach the provenance API.</strong>
          <div style={{marginTop: 8}}>
            Start it with <code>cd agents &amp;&amp; npm run serve</code>, then reload. The dashboard
            reads consensus state from the chain, but needs this service for the deployment manifest
            and agent reasoning.
          </div>
          <div style={{marginTop: 8}} className="faint">
            {healthError}
          </div>
        </div>
      </Shell>
    );
  }

  if (!health) return <Shell><p className="faint">Connecting…</p></Shell>;
  if (!health.deployed) {
    return (
      <Shell health={health}>
        <div className="notice warn">
          <strong>No SwarmNAV deployment on chain {health.chainId} yet.</strong>
          <div style={{marginTop: 8}}>
            Deploy the contracts, then reload:
            <br />
            <code>cd contracts &amp;&amp; forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast</code>
          </div>
        </div>
      </Shell>
    );
  }

  return <Dashboard health={health} />;
}

function Shell({children, health}: {children: React.ReactNode; health?: Health}) {
  return (
    <>
      <header className="top">
        <div className="inner">
          <div className="brand">
            <h1>SwarmNAV</h1>
            <span className="tag">Staked multi-agent valuation oracle</span>
          </div>
          <div className="spacer" />
          {health && (
            <span className="badge info">
              <span className="dot" />
              {health.network}
            </span>
          )}
        </div>
      </header>
      <main className="shell">{children}</main>
    </>
  );
}

function Dashboard({health}: {health: Health}) {
  const chainId = health.chainId;
  const swarm = useSwarm(chainId);
  const [account, setAccount] = useState<Address | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{text: string; hash?: Hex; bad?: boolean} | null>(null);
  const [provenance, setProvenance] = useState<string | null>(null);

  const {deployment, agents, round, history, latestPrice, priceUnavailableReason, config, totals, vault} =
    swarm;

  // A refresh that throws must be visible. Rendering placeholder dashes for every figure
  // while silently swallowing the reason is worse than showing nothing — it looks like a
  // system with no data rather than a system that failed to read it.
  const loadError = swarm.error;

  const namedAgents = useMemo(
    () => [...agents].sort((a, b) => Number(b.weight - a.weight)),
    [agents],
  );

  async function withWallet(label: string, fn: (account: Address) => Promise<Hex>) {
    try {
      setBusy(label);
      setToast(null);
      const addr = account ?? (await connectWallet(chainId));
      setAccount(addr);
      const hash = await fn(addr);
      await publicClientFor(chainId).waitForTransactionReceipt({hash});
      setToast({text: `${label} confirmed`, hash});
      await swarm.refresh();
    } catch (e) {
      setToast({text: e instanceof Error ? e.message : String(e), bad: true});
    } finally {
      setBusy(null);
    }
  }

  const openRound = () =>
    withWallet("Open round", (addr) =>
      walletClientFor(chainId, addr).writeContract({
        address: deployment!.consensusRound,
        abi: consensusRoundAbi,
        functionName: "openRound",
        args: [deployment!.assetId],
        chain: null,
        account: addr,
      }),
    );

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
    const pub = publicClientFor(chainId);
    const bond = await pub.readContract({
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

  // Until the first read lands there is nothing truthful to show. Rendering the full
  // dashboard with placeholder dashes looks identical to a live system holding no data,
  // which is how a stalled read went unnoticed.
  const firstLoad = swarm.loading && !deployment;

  const now = Math.floor(Date.now() / 1000);
  const canFinalize =
    round != null && (round.state === "Committing" || round.state === "Revealing") && now > round.revealDeadline;
  const roundLive = round != null && (round.state === "Committing" || round.state === "Revealing");

  // The price record this round produced, so the panel can say what became of it.
  // Without this the panel reports "posted price $X" for a round whose price a dispute
  // later threw out, silently contradicting the consensus card above it.
  const roundRecord = round ? history.find((h) => h.roundId === round.roundId) : undefined;
  const roundVoided = roundRecord?.voided === true;
  const roundDisputed = roundRecord?.disputed === true;
  const provisional =
    round?.state === "Finalized" &&
    roundRecord != null &&
    !roundVoided &&
    !roundDisputed &&
    now < roundRecord.maturesAt;

  return (
    <>
      <header className="top">
        <div className="inner">
          <div className="brand">
            <h1>SwarmNAV</h1>
            <span className="tag">Staked multi-agent valuation oracle</span>
          </div>
          <div className="spacer" />
          <span className="badge info">
            <span className="dot" />
            {health.network}
          </span>
          <span className="badge">
            {health.inferenceTransports.length > 0
              ? `inference: ${health.inferenceTransports.join(", ")}`
              : "inference offline"}
          </span>
          {account ? (
            <span className="badge good">
              <span className="dot" />
              {account.slice(0, 6)}…{account.slice(-4)}
            </span>
          ) : (
            <button
              className="primary"
              onClick={() =>
                connectWallet(chainId)
                  .then(setAccount)
                  .catch((e) => setToast({text: e.message, bad: true}))
              }
            >
              Connect wallet
            </button>
          )}
        </div>
      </header>

      <main className="shell">
        {loadError && (
          <div className="notice bad" style={{marginBottom: 18}}>
            <strong>Could not read chain state.</strong>
            <div className="mono" style={{marginTop: 8, fontSize: 12.5, wordBreak: "break-word"}}>
              {loadError}
            </div>
            <div style={{marginTop: 8}} className="faint">
              Figures below may be stale or missing. Retrying automatically.
            </div>
          </div>
        )}

        {toast && (
          <div className={`notice ${toast.bad ? "bad" : ""}`} style={{marginBottom: 18}}>
            {toast.text}
            {toast.hash && (
              <>
                {" — "}
                <a href={txLink(chainId, toast.hash)} target="_blank" rel="noreferrer">
                  view transaction
                </a>
              </>
            )}
          </div>
        )}

        {firstLoad && (
          <div className="notice" style={{marginBottom: 18}}>
            <span className="badge info">
              <span className="dot pulse" />
              reading chain
            </span>{" "}
            Loading live state from {health.network}…
          </div>
        )}

        {/* ------------------------------------------------- price + round */}
        <div className="grid two">
          <section className="card">
            <h2>Consensus price</h2>
            <p className="sub">{deployment?.assetDescription}</p>

            {latestPrice ? (
              <>
                <div className="headline">{usd(latestPrice.price)}</div>
                <div className="faint">
                  per share · round #{latestPrice.roundId.toString()} · posted{" "}
                  {new Date(latestPrice.updatedAt * 1000).toLocaleString()}
                </div>
              </>
            ) : (
              <>
                <div className="headline muted">Not servable</div>
                <div className="notice warn" style={{marginTop: 12}}>
                  {priceUnavailableReason}
                  <div className="faint" style={{marginTop: 6}}>
                    <code>latestPrice()</code> reverts rather than returning a stale or unmatured
                    number — a lending market that reads zero liquidates everybody.
                  </div>
                </div>
              </>
            )}

            <div style={{marginTop: 18}}>
              <PriceHistory history={history} />
            </div>
          </section>

          <section className="card">
            <div className="row" style={{justifyContent: "space-between"}}>
              <h2 style={{margin: 0}}>Round {round ? `#${round.roundId}` : ""}</h2>
              <span
                className={`badge ${
                  roundLive
                    ? "info"
                    : round?.state === "Failed" || roundVoided
                      ? "bad"
                      : roundDisputed
                        ? "warn"
                        : "good"
                }`}
              >
                {roundLive && <span className="dot pulse" />}
                {roundVoided ? "voided" : roundDisputed ? "disputed" : (round?.state ?? "none")}
              </span>
            </div>
            <p className="sub" style={{marginTop: 6}}>
              Commit–reveal. Prices stay sealed until the commit window closes, so a late agent
              cannot copy the running median.
            </p>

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
                      <span className="v">{usd(round.finalPrice)}</span>
                    </div>
                  </>
                )}
                {round.capped && (
                  <div className="notice warn" style={{marginTop: 12}}>
                    <strong>Deviation cap engaged.</strong> The swarm's median was further from the
                    previous price than {(config!.maxDeviationBps / 100).toFixed(0)}% allows in one
                    round, so the posted price was clamped. Agents were judged against the raw
                    median, not the clamped figure — otherwise the circuit breaker would slash
                    honest agents for reporting a real move.
                  </div>
                )}
                {roundDisputed && (
                  <div className="notice warn" style={{marginTop: 12}}>
                    <strong>Under dispute.</strong> A challenger has bonded against this price, so it
                    is not servable while the challenge is open. Consumers continue on the last
                    undisputed price.
                  </div>
                )}
                {roundVoided && (
                  <div className="notice bad" style={{marginTop: 12}}>
                    <strong>Voided by dispute.</strong> This price was challenged and the challenge
                    upheld, so it was struck from the feed. It is never served to a consumer and is
                    skipped when anchoring the deviation cap — the feed re-anchored on the previous
                    good price.
                  </div>
                )}
                {provisional && (
                  <div className="notice" style={{marginTop: 12}}>
                    This price is <strong>provisional</strong> — inside its dispute window and not
                    yet consumable downstream.
                  </div>
                )}
              </>
            ) : (
              <p className="faint">No round has been opened yet.</p>
            )}

            <div className="row" style={{marginTop: 16}}>
              <button onClick={openRound} disabled={busy != null || roundLive}>
                {busy === "Open round" ? "Opening…" : "Open round"}
              </button>
              <button onClick={finalizeRound} disabled={busy != null || !canFinalize}>
                {busy === "Finalize round" ? "Finalizing…" : "Finalize"}
              </button>
              <button onClick={disputePrice} disabled={busy != null || !provisional}>
                Dispute
              </button>
            </div>
            <p className="faint" style={{fontSize: 12, marginTop: 8, marginBottom: 0}}>
              Opening, finalizing and disputing are permissionless — anyone can drive the oracle
              forward. Agents commit from their own keys via the CLI.
            </p>
          </section>
        </div>

        {/* --------------------------------------------------- submissions */}
        {round && round.committed.length > 0 && (
          <>
            <div className="section-title">
              Submissions — round #{round.roundId.toString()}
              <span className="faint" style={{textTransform: "none", letterSpacing: 0, marginLeft: 10}}>
                click a row to audit the reasoning behind it
              </span>
            </div>
            <section className="card" style={{padding: "6px 8px"}}>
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
                    {round.submissions.map((s) => (
                      <SubmissionRow
                        key={s.agent}
                        s={s}
                        outlierThresholdBps={config?.outlierThresholdBps ?? 2000}
                        onAudit={() => s.revealed && setProvenance(s.sourceHash)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        {/* -------------------------------------------------------- agents */}
        <div className="section-title">Agent swarm</div>
        <section className="card" style={{padding: "6px 8px"}}>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th className="right">Bond</th>
                  <th>Reputation</th>
                  <th className="right">Weight</th>
                  <th className="right">Accuracy</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {namedAgents.map((a) => {
                  const repPct = Number(a.reputationBps) / 100;
                  return (
                    <tr key={a.address}>
                      <td>
                        <div className="agent-name">
                          <span className="who">{a.agentId ?? "unknown"}</span>
                          <a
                            className="what"
                            href={addressLink(chainId, a.address)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {a.methodology ?? a.address.slice(0, 10) + "…"}
                          </a>
                        </div>
                      </td>
                      <td className="right num">
                        {fmtEther(a.stake, 3)} {deployment?.symbol}
                      </td>
                      <td>
                        <div className="row" style={{gap: 8}}>
                          <div className="bar" style={{flex: 1}}>
                            <span style={{width: `${Math.min(repPct, 100)}%`}} />
                          </div>
                          <span className="num faint" style={{width: 46, textAlign: "right"}}>
                            {repPct.toFixed(1)}%
                          </span>
                        </div>
                      </td>
                      <td className="right num">{fmtEther(a.weight, 4)}</td>
                      <td className="right num">
                        {a.roundsAccurate}/{a.roundsSeen}
                      </td>
                      <td>
                        {a.active ? (
                          <span className="badge good">active</span>
                        ) : a.roundsSlashed > 0 ? (
                          <span className="badge bad">ejected</span>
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
        </section>
        <p className="faint" style={{fontSize: 12.5, marginTop: 8}}>
          Weight is bond × reputation. Linear in bond, so splitting a stake across identities is
          exactly weight-neutral — and every new identity restarts at ~1% influence, so Sybil
          splitting is strictly worse than staking once.
        </p>

        {/* ------------------------------------------------------ economics */}
        <div className="section-title">Economics &amp; downstream</div>
        <div className="grid three">
          <section className="card">
            <h2>Staked</h2>
            <div className="headline" style={{fontSize: 28}}>
              {totals ? fmtEther(totals.staked, 3) : "—"} <span className="faint" style={{fontSize: 15}}>{deployment?.symbol}</span>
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
          </section>

          <section className="card">
            <h2>Safety parameters</h2>
            <div className="kv">
              <span className="k">Max move / round</span>
              <span className="v">{config ? (config.maxDeviationBps / 100).toFixed(0) : "—"}%</span>
            </div>
            <div className="kv">
              <span className="k">Outlier band</span>
              <span className="v">{config ? (config.outlierThresholdBps / 100).toFixed(0) : "—"}%</span>
            </div>
            <div className="kv">
              <span className="k">Quorum</span>
              <span className="v">{config?.minQuorum ?? "—"} reveals</span>
            </div>
            <div className="kv">
              <span className="k">Dispute window</span>
              <span className="v">{deployment ? `${deployment.disputeWindow}s` : "—"}</span>
            </div>
          </section>

          <section className="card">
            <h2>Lending market</h2>
            <p className="sub">A real vault consuming this feed as collateral valuation.</p>
            <div className="kv">
              <span className="k">Max LTV</span>
              <span className="v">{vault ? (Number(vault.maxLtvBps) / 100).toFixed(0) : "—"}%</span>
            </div>
            <div className="kv">
              <span className="k">Liquidation at</span>
              <span className="v">
                {vault ? (Number(vault.liquidationThresholdBps) / 100).toFixed(0) : "—"}%
              </span>
            </div>
            <div className="kv">
              <span className="k">Collateral</span>
              <span className="v">{vault ? fmtEther(vault.totalCollateral, 2) : "—"} shares</span>
            </div>
            <div className="kv">
              <span className="k">Debt</span>
              <span className="v">{vault ? usd(vault.totalDebt) : "—"} USDX</span>
            </div>
          </section>
        </div>

        {/* ----------------------------------------------------- contracts */}
        <div className="section-title">Contracts</div>
        <section className="card">
          {deployment &&
            (
              [
                ["ConsensusRound", deployment.consensusRound],
                ["AgentRegistry", deployment.agentRegistry],
                ["PriceFeed", deployment.priceFeed],
                ["RWACollateralVault", deployment.collateralVault],
                ["RWAShareToken", deployment.rwaShareToken],
                ["USDX", deployment.usdx],
              ] as const
            ).map(([name, addr]) => (
              <div className="kv" key={name}>
                <span className="k">{name}</span>
                <span className="v">
                  <a href={addressLink(chainId, addr)} target="_blank" rel="noreferrer">
                    {addr}
                  </a>
                </span>
              </div>
            ))}
        </section>
      </main>

      {provenance && (
        <ProvenanceDrawer sourceHash={provenance} chainId={chainId} onClose={() => setProvenance(null)} />
      )}
    </>
  );
}

function SubmissionRow({
  s,
  outlierThresholdBps,
  onAudit,
}: {
  s: SubmissionView;
  outlierThresholdBps: number;
  onAudit: () => void;
}) {
  // A revealed row opens the provenance drawer, so it has to behave like a control:
  // reachable by keyboard, announced as a button, and activated by Enter or Space.
  // Mouse-only would put the one feature that makes an AI valuation auditable out of
  // reach for anyone not using a mouse.
  const interactive = s.revealed;

  return (
    <tr
      className={interactive ? "clickable" : undefined}
      onClick={interactive ? onAudit : undefined}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={
        interactive
          ? `Audit the reasoning behind ${s.agentId ?? "this agent"}'s valuation`
          : undefined
      }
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
        <div className="agent-name">
          <span className="who">{s.agentId ?? s.agent.slice(0, 10) + "…"}</span>
          <span className="what">{s.methodology ?? "unknown methodology"}</span>
        </div>
      </td>
      <td className="right num">{s.revealed ? usd(s.price) : "sealed"}</td>
      <td className="right num faint">{fmtEther(s.weight, 4)}</td>
      <td className="right num">
        {s.revealed ? (
          <span style={{color: s.deviationBps > outlierThresholdBps ? "var(--bad)" : undefined}}>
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
          <span className="badge bad">slashed</span>
        ) : (
          <span className="badge good">accurate</span>
        )}
      </td>
    </tr>
  );
}
