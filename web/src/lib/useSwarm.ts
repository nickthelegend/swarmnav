/**
 * Polls the live state of a SwarmNAV deployment.
 *
 * Deployment addresses come from the provenance API (which serves the manifest the
 * deploy script wrote); everything else is read from the chain.
 */
import {useCallback, useEffect, useState} from "react";
import {formatEther, type Address, type Hex, parseAbiItem} from "viem";

import {publicClientFor} from "./chain";
import {
  agentRegistryAbi,
  consensusRoundAbi,
  priceFeedAbi,
  ROUND_STATE,
  swarmRedeemerAbi,
  swarmTokenAbi,
  vaultAbi,
} from "./abis";
import {api, type Deployment, type Methodology} from "./api";

export interface AgentView {
  address: Address;
  agentId?: string;
  methodology?: string;
  stake: bigint;
  reputationBps: bigint;
  weight: bigint;
  roundsSeen: number;
  roundsAccurate: number;
  roundsSlashed: number;
  active: boolean;
  metadataURI: string;
}

export interface SubmissionView {
  agent: Address;
  agentId?: string;
  methodology?: string;
  price: bigint;
  weight: bigint;
  sourceHash: Hex;
  revealed: boolean;
  slashed: boolean;
  deviationBps: number;
}

export interface RoundView {
  roundId: bigint;
  state: string;
  openedAt: number;
  commitDeadline: number;
  revealDeadline: number;
  rawMedian: bigint;
  finalPrice: bigint;
  capped: boolean;
  committed: readonly Address[];
  revealed: readonly Address[];
  submissions: SubmissionView[];
}

export interface PricePoint {
  price: bigint;
  roundId: bigint;
  finalizedAt: number;
  maturesAt: number;
  disputed: boolean;
  voided: boolean;
  /**
   * Whether the deviation cap clamped this round's posted price.
   *
   * The PriceFeed record does not carry this — it belongs to the round that produced the
   * price — so it is read back from ConsensusRound per point. Worth the extra reads: a
   * capped point is the most informative mark the series can carry, and inferring it from
   * the price movement alone would be a guess.
   */
  capped: boolean;
}

export interface SwarmState {
  deployment: Deployment | null;
  methodologies: Methodology[];
  agents: AgentView[];
  round: RoundView | null;
  history: PricePoint[];
  latestPrice: {price: bigint; roundId: bigint; updatedAt: number} | null;
  priceUnavailableReason: string | null;
  config: {
    maxDeviationBps: number;
    outlierThresholdBps: number;
    minQuorum: number;
    /** Seconds a price stays servable after finalization; null when the log is unreadable. */
    maxAgeSeconds: number | null;
  } | null;
  totals: {staked: bigint; slashPool: bigint; minStake: bigint; roundCount: bigint} | null;
  bond: {
    supply: bigint;
    cap: bigint;
    backingBps: number;
    floorWei: bigint;
    locked: boolean;
  } | null;
  vault: {
    maxLtvBps: bigint;
    liquidationThresholdBps: bigint;
    totalCollateral: bigint;
    totalDebt: bigint;
  } | null;
  loading: boolean;
  error: string | null;
}

const EMPTY: SwarmState = {
  deployment: null,
  methodologies: [],
  agents: [],
  round: null,
  history: [],
  latestPrice: null,
  priceUnavailableReason: null,
  config: null,
  totals: null,
  bond: null,
  vault: null,
  loading: true,
  error: null,
};

/**
 * The deployment manifest and the asset dossier do not change while the page is open —
 * addresses are fixed at deploy time and the dossier is issuer-disclosed material. They
 * are fetched once and reused, so the poll loop only ever re-reads chain state. Without
 * this, a dashboard left open all day refetches the same two static documents every few
 * seconds for no reason.
 */
// Keyed by chain AND asset: the deployment manifest is shared but each asset has its own
// dossier, and caching one under the other's key showed Austin's rent roll for Denver.
const staticCache = new Map<string, Promise<[Deployment, Awaited<ReturnType<typeof api.asset>>]>>();

function loadStatic(chainId: number, assetKey?: string) {
  const cacheKey = `${chainId}:${assetKey ?? "default"}`;
  let cached = staticCache.get(cacheKey);
  if (!cached) {
    cached = Promise.all([api.deployment(), api.asset(assetKey)]);
    // Do not cache a rejection — a transient failure must not poison every later poll.
    cached.catch(() => staticCache.delete(cacheKey));
    staticCache.set(cacheKey, cached);
  }
  return cached;
}

/**
 * How old a price may get before `latestPrice` refuses to serve it, per asset.
 *
 * `PriceFeed` keeps `maxAge` in a private struct with no getter, so it is recovered from
 * the `AssetRegistered` log rather than read back — real chain data either way, and it
 * needs no redeploy of a feed that already holds this deployment's whole price history.
 *
 * The honest caveat, which the UI states rather than hides: `setMaxAge` is owner-only and
 * emits nothing, so this is the threshold *as registered*. An owner who changed it later
 * would not appear here. That is a gap in the deployed contract, recorded in THREAT-MODEL.
 *
 * Cached forever per asset: a registration event cannot change.
 */
const maxAgeCache = new Map<string, Promise<number | null>>();

function maxAgeOf(chainId: number, deployment: Deployment, assetId: Hex): Promise<number | null> {
  const key = `${chainId}:${assetId}`;
  let cached = maxAgeCache.get(key);
  if (!cached) {
    cached = publicClientFor(chainId)
      .getLogs({
        address: deployment.priceFeed as Hex,
        event: parseAbiItem(
          "event AssetRegistered(bytes32 indexed assetId, string description, uint256 maxAge)",
        ),
        args: {assetId},
        fromBlock: 0n,
        toBlock: "latest",
      })
      .then((logs) => {
        const found = logs.at(-1)?.args.maxAge;
        return found == null ? null : Number(found);
      })
      // A staleness countdown is a nicety; failing to read it must not take down a refresh
      // that is otherwise carrying the price itself.
      .catch(() => null);
    maxAgeCache.set(key, cached);
  }
  return cached;
}

/**
 * @param assetKey Which asset to read. `null` means the caller has not resolved one yet —
 *        no read is issued and the hook stays in its loading state. That distinction
 *        matters: `undefined` means the deployment's default asset, and treating an
 *        unresolved key as the default would fetch the wrong feed for a `?asset=denver`
 *        link and 404 for a key that does not exist at all.
 */
export function useSwarm(chainId: number, assetKey?: string | null, pollMs = 6000) {
  const [state, setState] = useState<SwarmState>(EMPTY);

  const refresh = useCallback(async () => {
    if (assetKey === null) return;
    try {
      const [deployment, asset] = await loadStatic(chainId, assetKey);
      const pub = publicClientFor(chainId);
      // The selected asset's id, falling back to the manifest default for a deployment
      // that predates multi-asset.
      const assetId = (assetKey && deployment.assets?.[assetKey]?.assetId
        ? deployment.assets[assetKey].assetId
        : deployment.assetId) as Hex;

      // Map on-chain agent addresses back to their declared methodology.
      const byAddress = new Map<string, {agentId: string; methodology: string}>();
      for (const m of asset.methodologies) {
        const addr = deployment.agentAddresses?.[m.id];
        if (addr) byAddress.set(addr.toLowerCase(), {agentId: m.id, methodology: m.name});
      }

      const maxAgeSeconds = await maxAgeOf(chainId, deployment, assetId);

      const [addresses, minStake, totalStaked, slashPool, roundCount, currentRoundId, config] =
        await Promise.all([
          pub.readContract({
            address: deployment.agentRegistry,
            abi: agentRegistryAbi,
            functionName: "allAgents",
          }),
          pub.readContract({address: deployment.agentRegistry, abi: agentRegistryAbi, functionName: "minStake"}),
          pub.readContract({address: deployment.agentRegistry, abi: agentRegistryAbi, functionName: "totalStaked"}),
          pub.readContract({address: deployment.agentRegistry, abi: agentRegistryAbi, functionName: "slashPool"}),
          pub.readContract({address: deployment.consensusRound, abi: consensusRoundAbi, functionName: "roundCount"}),
          pub.readContract({
            address: deployment.consensusRound,
            abi: consensusRoundAbi,
            functionName: "currentRoundOf",
            args: [assetId],
          }),
          pub.readContract({
            address: deployment.consensusRound,
            abi: consensusRoundAbi,
            functionName: "assetConfig",
            args: [assetId],
          }),
        ]);

      const agents: AgentView[] = await Promise.all(
        (addresses as Address[]).map(async (address) => {
          const [agent, weight] = await Promise.all([
            pub.readContract({
              address: deployment.agentRegistry,
              abi: agentRegistryAbi,
              functionName: "getAgent",
              args: [address],
            }),
            pub.readContract({
              address: deployment.agentRegistry,
              abi: agentRegistryAbi,
              functionName: "weightOf",
              args: [address],
            }),
          ]);
          const meta = byAddress.get(address.toLowerCase());
          return {
            address,
            agentId: meta?.agentId,
            methodology: meta?.methodology,
            stake: agent.stake,
            reputationBps: agent.reputation,
            weight: weight as bigint,
            roundsSeen: agent.roundsSeen,
            roundsAccurate: agent.roundsAccurate,
            roundsSlashed: agent.roundsSlashed,
            active: agent.active,
            metadataURI: agent.metadataURI,
          };
        }),
      );

      // Current round with per-agent submissions.
      let round: RoundView | null = null;
      if ((currentRoundId as bigint) > 0n) {
        const roundId = currentRoundId as bigint;
        const [raw, stateNum] = await Promise.all([
          pub.readContract({
            address: deployment.consensusRound,
            abi: consensusRoundAbi,
            functionName: "getRound",
            args: [roundId],
          }),
          pub.readContract({
            address: deployment.consensusRound,
            abi: consensusRoundAbi,
            functionName: "roundState",
            args: [roundId],
          }),
        ]);

        const submissions = await Promise.all(
          raw.committed.map(async (agent) => {
            const s = await pub.readContract({
              address: deployment.consensusRound,
              abi: consensusRoundAbi,
              functionName: "getSubmission",
              args: [roundId, agent],
            });
            const meta = byAddress.get(agent.toLowerCase());
            const median = raw.rawMedian;
            const deviationBps =
              median > 0n && s.revealed
                ? Number(((s.price > median ? s.price - median : median - s.price) * 10_000n) / median)
                : 0;
            return {
              agent,
              agentId: meta?.agentId,
              methodology: meta?.methodology,
              price: s.price,
              weight: s.weight,
              sourceHash: s.sourceHash,
              revealed: s.revealed,
              slashed: s.slashed,
              deviationBps,
            };
          }),
        );

        round = {
          roundId,
          state: ROUND_STATE[Number(stateNum)] ?? "Unknown",
          openedAt: Number(raw.openedAt),
          commitDeadline: Number(raw.commitDeadline),
          revealDeadline: Number(raw.revealDeadline),
          rawMedian: raw.rawMedian,
          finalPrice: raw.finalPrice,
          capped: raw.capped,
          committed: raw.committed,
          revealed: raw.revealed,
          submissions,
        };
      }

      // History, the safe price, and the vault's parameters are independent of each
      // other, so they are issued together and the transport batches them into a single
      // HTTP request. Awaiting them in sequence — as this used to — turned one round
      // trip into six on every poll.
      const [historyResult, latestResult, ...vaultResults] = await Promise.allSettled([
        pub.readContract({
          address: deployment.priceFeed,
          abi: priceFeedAbi,
          functionName: "recentHistory",
          args: [assetId, 24n],
        }),
        // Reverts by design when nothing safe is servable; allSettled keeps that from
        // taking the whole refresh down with it.
        pub.readContract({
          address: deployment.priceFeed,
          abi: priceFeedAbi,
          functionName: "latestPrice",
          args: [assetId],
        }),
        pub.readContract({address: deployment.collateralVault, abi: vaultAbi, functionName: "maxLtvBps"}),
        pub.readContract({
          address: deployment.collateralVault,
          abi: vaultAbi,
          functionName: "liquidationThresholdBps",
        }),
        pub.readContract({
          address: deployment.collateralVault,
          abi: vaultAbi,
          functionName: "totalCollateral",
        }),
        pub.readContract({address: deployment.collateralVault, abi: vaultAbi, functionName: "totalDebt"}),
      ]);

      // What the bond is actually worth. Read from chain, never asserted: a partially
      // backed bond is a legitimate state for a young system, and hiding it would make
      // every other number on the page less trustworthy rather than more.
      const bondResults = deployment.swarmToken
        ? await Promise.allSettled([
            pub.readContract({address: deployment.swarmToken, abi: swarmTokenAbi, functionName: "totalSupply"}),
            pub.readContract({address: deployment.swarmToken, abi: swarmTokenAbi, functionName: "cap"}),
            pub.readContract({
              address: deployment.swarmRedeemer!,
              abi: swarmRedeemerAbi,
              functionName: "backingBps",
            }),
            pub.getBalance({address: deployment.swarmRedeemer!}),
            pub.readContract({
              address: deployment.swarmRedeemer!,
              abi: swarmRedeemerAbi,
              functionName: "backingLocked",
            }),
          ])
        : [];

      const bond =
        bondResults.length > 0 && bondResults.every((r) => r.status === "fulfilled")
          ? {
              supply: (bondResults[0] as PromiseFulfilledResult<bigint>).value,
              cap: (bondResults[1] as PromiseFulfilledResult<bigint>).value,
              backingBps: Number((bondResults[2] as PromiseFulfilledResult<bigint>).value),
              floorWei: (bondResults[3] as PromiseFulfilledResult<bigint>).value,
              locked: (bondResults[4] as PromiseFulfilledResult<boolean>).value,
            }
          : null;

      if (historyResult.status === "rejected") throw historyResult.reason;
      const history = historyResult.value as readonly {
        price: bigint;
        roundId: bigint;
        // uint64 crosses the ABI boundary as bigint; narrowed to number below.
        finalizedAt: bigint;
        maturesAt: bigint;
        disputed: boolean;
        voided: boolean;
      }[];

      // A reverting latestPrice is a state worth surfacing, not an error to swallow.
      let latestPrice: SwarmState["latestPrice"] = null;
      let priceUnavailableReason: string | null = null;
      if (latestResult.status === "fulfilled") {
        const [price, roundId, updatedAt] = latestResult.value as readonly [bigint, bigint, bigint];
        latestPrice = {price, roundId, updatedAt: Number(updatedAt)};
      } else {
        // Say which state this is *and* what the numbers behind it are.
        //
        // "No price is currently within its staleness bound" is true and tells a reader
        // almost nothing. Someone landing on an expired feed cannot tell a refusing oracle
        // from a broken page, and the difference is the entire point: the contract is
        // declining to serve data it no longer stands behind. So the age, the bound, and the
        // figure that expired are all stated — the last price explicitly labelled expired,
        // which is describing the state rather than offering the number for use.
        // `history` here is still the raw chain read, so its timestamps are bigints —
        // narrowed once rather than coerced at each use.
        const newest = history.at(-1);
        const nowSec = Math.floor(Date.now() / 1000);
        const finalizedAt = newest ? Number(newest.finalizedAt) : 0;
        const maturesAt = newest ? Number(newest.maturesAt) : 0;
        const describeAge = (seconds: number) => {
          const h = Math.floor(seconds / 3600);
          const m = Math.floor((seconds % 3600) / 60);
          return h > 0 ? `${h}h ${m}m` : `${m}m`;
        };

        priceUnavailableReason = !newest
          ? "No round has produced a price yet. Run a valuation round and the first consensus price lands here."
          : newest.disputed
            ? `Round ${newest.roundId} is under dispute, so the feed will not serve it. Resolving the dispute either restores it or voids it.`
            : nowSec < maturesAt
              ? `Round ${newest.roundId} finalized ${describeAge(nowSec - finalizedAt)} ago and is still provisional — it becomes servable when its ${describeAge(maturesAt - finalizedAt)} dispute window closes.`
              : `The last price, $${Number(formatEther(newest.price)).toLocaleString(undefined, {maximumFractionDigits: 0})} from round ${newest.roundId}, expired ${describeAge(nowSec - finalizedAt - (maxAgeSeconds ?? 0))} ago — it is ${describeAge(nowSec - finalizedAt)} old against a ${describeAge(maxAgeSeconds ?? 0)} limit. The feed refuses expired data rather than serving it; a new round restores it.`;
      }

      // Which of those rounds had their price clamped. Issued as one batch so the whole
      // series costs a single extra round trip, and a failure just leaves the marks off
      // rather than taking the chart down.
      const cappedResults = await Promise.allSettled(
        history.map((h) =>
          pub.readContract({
            address: deployment.consensusRound,
            abi: consensusRoundAbi,
            functionName: "getRound",
            args: [h.roundId],
          }),
        ),
      );
      const cappedFlags = cappedResults.map((r) =>
        r.status === "fulfilled" ? ((r.value as {capped: boolean}).capped ?? false) : false,
      );

      // The vault card is informational; if those reads fail the rest of the dashboard
      // is still worth rendering, so a rejection just hides that one card.
      const vault = vaultResults.every((r) => r.status === "fulfilled")
        ? {
            maxLtvBps: (vaultResults[0] as PromiseFulfilledResult<bigint>).value,
            liquidationThresholdBps: (vaultResults[1] as PromiseFulfilledResult<bigint>).value,
            totalCollateral: (vaultResults[2] as PromiseFulfilledResult<bigint>).value,
            totalDebt: (vaultResults[3] as PromiseFulfilledResult<bigint>).value,
          }
        : null;

      setState({
        deployment,
        methodologies: asset.methodologies,
        agents,
        round,
        history: history.map((h, i) => ({
          price: h.price,
          roundId: h.roundId,
          finalizedAt: Number(h.finalizedAt),
          maturesAt: Number(h.maturesAt),
          disputed: h.disputed,
          voided: h.voided,
          capped: cappedFlags[i] ?? false,
        })),
        bond,
        latestPrice,
        priceUnavailableReason,
        config: {
          maxDeviationBps: Number(config[1]),
          outlierThresholdBps: Number(config[2]),
          minQuorum: Number(config[3]),
          maxAgeSeconds,
        },
        totals: {
          staked: totalStaked as bigint,
          slashPool: slashPool as bigint,
          minStake: minStake as bigint,
          roundCount: roundCount as bigint,
        },
        vault,
        loading: false,
        error: null,
      });
    } catch (err) {
      setState((s) => ({...s, loading: false, error: err instanceof Error ? err.message : String(err)}));
    }
  }, [chainId, assetKey]);

  useEffect(() => {
    // Clear immediately on an asset switch so the previous asset's figures are never
    // shown under the new asset's name while the reads are in flight.
    setState((s) => ({...EMPTY, deployment: s.deployment, methodologies: s.methodologies, loading: true}));
    void refresh();
    const timer = setInterval(() => void refresh(), pollMs);

    // Catch up the moment the tab is looked at again.
    //
    // Browsers throttle timers in hidden tabs hard — to about once a minute, and after a
    // few minutes hidden they can stop firing altogether. A dashboard left in a background
    // tab therefore drifts arbitrarily far behind the chain and, worse, shows the stale
    // figures with no indication they are stale the instant it is brought forward. Polling
    // faster would not fix it, because the throttle is on the timer itself. Refreshing on
    // the visibility change is the only thing that does.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, pollMs]);

  return {...state, refresh};
}

export const fmtEther = (v: bigint, dp = 4) => Number(formatEther(v)).toFixed(dp);
export const fmtUsd = (wei: bigint) =>
  `$${Number(formatEther(wei)).toLocaleString(undefined, {maximumFractionDigits: 0})}`;
