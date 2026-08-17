/**
 * Recomputes a posted price from raw chain events, trusting nothing else.
 *
 * Every other check in this repo asks something to vouch for itself. `getRound` is the
 * contract reporting its own arithmetic. `/api/rounds` is this project's own server. The
 * provenance database is a file this project writes. All three could agree with each other
 * and still be wrong together.
 *
 * This reads `Revealed` logs — the prices and weights the agents actually put on chain —
 * runs an independent implementation of the weighted median over them, and compares the
 * result to the `RoundFinalized` log and to what `PriceFeed` now serves. It calls no view
 * function that does aggregation, reads no database, and asks no API.
 *
 * The median below is deliberately a *re-implementation* rather than a port. If it were a
 * transliteration of the Solidity it would reproduce the same mistake and agree for the
 * wrong reason. It sorts, accumulates, and takes the crossing point — the definition, not
 * the code.
 */
import {formatEther, parseAbiItem, type Address, type Hex} from "viem";

import {publicClient} from "./chain.ts";
import {CHAIN_ID, loadDeployment} from "./config.ts";

const REVEALED = parseAbiItem(
  "event Revealed(uint256 indexed roundId, address indexed agent, uint256 price, uint256 weight, bytes32 sourceHash)",
);
const FINALIZED = parseAbiItem(
  "event RoundFinalized(uint256 indexed roundId, bytes32 indexed assetId, uint256 rawMedian, uint256 finalPrice, uint256 revealCount, uint256 totalWeight)",
);
const SLASHED = parseAbiItem(
  "event AgentSlashed(address indexed agent, uint256 amount, uint256 remainingStake, string reason)",
);
const REWARDED = parseAbiItem(
  "event AgentRewarded(address indexed agent, uint256 amount, uint256 newStake)",
);
const POSTED = parseAbiItem(
  "event PricePosted(bytes32 indexed assetId, uint256 indexed roundId, uint256 price, uint64 maturesAt)",
);

export interface Reveal {
  agent: Address;
  price: bigint;
  weight: bigint;
  sourceHash: Hex;
}

/**
 * How much the swarm disagreed, computed from the revealed prices.
 *
 * A consensus oracle that publishes only its consensus hides the most useful risk signal it
 * has. Four models landing within 2% of each other and four models 30% apart produce the
 * same median and are not the same evidence. `spreadBps` is the honest headline: the gap
 * between the highest and lowest valuation, relative to the median that was published.
 */
export interface Agreement {
  low: bigint;
  high: bigint;
  /** high − low, as basis points of the median. */
  spreadBps: number;
  /** Population standard deviation of the revealed prices, in wei. */
  stdDev: bigint;
  /** stdDev as basis points of the median — scale-free, so assets compare. */
  coefficientBps: number;
}

export interface VerificationResult {
  roundId: number;
  assetId: Hex;
  reveals: Reveal[];
  agreement: Agreement | null;
  /** Median this file computed from the logs, with no help from the chain's own view. */
  recomputedMedian: bigint;
  /** What the contract said its raw median was, from the RoundFinalized log. */
  reportedMedian: bigint;
  medianMatches: boolean;
  /** The price actually published, which may differ from the median if the cap engaged. */
  finalPrice: bigint;
  capped: boolean;
  /** The price `PriceFeed` recorded, read from its own PricePosted log. */
  postedPrice: bigint | null;
  postedMatches: boolean;
  totalWeight: bigint;
  reportedTotalWeight: bigint;
  weightMatches: boolean;
  ok: boolean;
  problems: string[];
}

/**
 * Weighted median, written from the definition.
 *
 * Sort by price, walk the weights, and take the first price whose cumulative weight passes
 * half the total. A tie exactly on the halfway mark averages with the next price, which is
 * the standard convention for an even split and matches what the contract does.
 */
export function weightedMedian(points: {price: bigint; weight: bigint}[]): bigint {
  if (points.length === 0) throw new Error("cannot take a median of nothing");
  if (points.length === 1) return points[0].price;

  const sorted = [...points].sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  const total = sorted.reduce((sum, p) => sum + p.weight, 0n);

  // Every agent unbonded to zero: weight carries no information, so fall back to the
  // positional median. The contract does the same.
  if (total === 0n) {
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid].price : (sorted[mid - 1].price + sorted[mid].price) / 2n;
  }

  let cumulative = 0n;
  for (let i = 0; i < sorted.length; i++) {
    cumulative += sorted[i].weight;
    if (cumulative * 2n > total) return sorted[i].price;
    if (cumulative * 2n === total) return (sorted[i].price + sorted[i + 1].price) / 2n;
  }
  return sorted[sorted.length - 1].price;
}

/**
 * Spread and deviation of the revealed prices.
 *
 * Integer maths throughout: these are wei values and floating point would introduce error
 * into a figure the whole point of which is to be checkable. The square root is Newton's
 * method on bigints for the same reason.
 */
export function agreementOf(reveals: Reveal[], median: bigint): Agreement | null {
  if (reveals.length === 0 || median === 0n) return null;

  const prices = reveals.map((r) => r.price);
  const low = prices.reduce((a, b) => (b < a ? b : a));
  const high = prices.reduce((a, b) => (b > a ? b : a));

  const n = BigInt(prices.length);
  const mean = prices.reduce((a, b) => a + b, 0n) / n;
  const variance = prices.reduce((sum, p) => sum + (p - mean) * (p - mean), 0n) / n;

  return {
    low,
    high,
    spreadBps: Number(((high - low) * 10_000n) / median),
    stdDev: bigintSqrt(variance),
    coefficientBps: Number((bigintSqrt(variance) * 10_000n) / median),
  };
}

/** Integer square root by Newton's method — no float, so the result is exactly checkable. */
function bigintSqrt(v: bigint): bigint {
  if (v < 0n) throw new Error("square root of a negative");
  if (v < 2n) return v;
  let x = v;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + v / x) / 2n;
  }
  return x;
}

/** Re-derives one round's price from logs alone. */
export async function verifyRound(roundId: number): Promise<VerificationResult> {
  const pub = publicClient();
  const d = loadDeployment();
  const problems: string[] = [];

  const [revealLogs, finalLogs] = await Promise.all([
    pub.getLogs({
      address: d.consensusRound as Address,
      event: REVEALED,
      args: {roundId: BigInt(roundId)},
      fromBlock: 0n,
      toBlock: "latest",
    }),
    pub.getLogs({
      address: d.consensusRound as Address,
      event: FINALIZED,
      args: {roundId: BigInt(roundId)},
      fromBlock: 0n,
      toBlock: "latest",
    }),
  ]);

  if (finalLogs.length === 0) {
    throw new Error(
      `Round ${roundId} has no RoundFinalized event on ${d.consensusRound}. It either never ` +
        `settled or settled as Failed, which emits RoundFailed instead.`,
    );
  }

  const fin = finalLogs[finalLogs.length - 1].args as {
    assetId: Hex;
    rawMedian: bigint;
    finalPrice: bigint;
    revealCount: bigint;
    totalWeight: bigint;
  };

  const reveals: Reveal[] = revealLogs.map((l) => {
    const a = l.args as {agent: Address; price: bigint; weight: bigint; sourceHash: Hex};
    return {agent: a.agent, price: a.price, weight: a.weight, sourceHash: a.sourceHash};
  });

  if (BigInt(reveals.length) !== fin.revealCount) {
    problems.push(
      `counted ${reveals.length} Revealed events but RoundFinalized reports ${fin.revealCount}`,
    );
  }

  const recomputedMedian = reveals.length > 0 ? weightedMedian(reveals) : 0n;
  const totalWeight = reveals.reduce((sum, r) => sum + r.weight, 0n);

  const medianMatches = recomputedMedian === fin.rawMedian;
  if (!medianMatches) {
    problems.push(
      `recomputed median ${formatEther(recomputedMedian)} does not match the reported ` +
        `${formatEther(fin.rawMedian)}`,
    );
  }

  const weightMatches = totalWeight === fin.totalWeight;
  if (!weightMatches) {
    problems.push(`summed weight ${totalWeight} does not match the reported ${fin.totalWeight}`);
  }

  // What PriceFeed recorded, taken from its own event rather than from a view call, so the
  // whole chain of custody stays event-sourced.
  const postedLogs = await pub.getLogs({
    address: d.priceFeed as Address,
    event: POSTED,
    args: {assetId: fin.assetId, roundId: BigInt(roundId)},
    fromBlock: 0n,
    toBlock: "latest",
  });
  const postedPrice =
    postedLogs.length > 0 ? ((postedLogs[postedLogs.length - 1].args as {price: bigint}).price) : null;

  const postedMatches = postedPrice != null && postedPrice === fin.finalPrice;
  if (postedPrice == null) {
    problems.push("no PricePosted event — the round settled but published no price");
  } else if (!postedMatches) {
    problems.push(
      `PriceFeed posted ${formatEther(postedPrice)} but the round finalized at ` +
        `${formatEther(fin.finalPrice)}`,
    );
  }

  return {
    roundId,
    assetId: fin.assetId,
    reveals,
    agreement: agreementOf(reveals, recomputedMedian),
    recomputedMedian,
    reportedMedian: fin.rawMedian,
    medianMatches,
    finalPrice: fin.finalPrice,
    // The cap engaged exactly when the published price was moved off the raw median.
    capped: fin.finalPrice !== fin.rawMedian,
    postedPrice,
    postedMatches,
    totalWeight,
    reportedTotalWeight: fin.totalWeight,
    weightMatches,
    ok: problems.length === 0,
    problems,
  };
}

/** Every finalized round on this deployment, verified. */
export async function verifyAll(limit = 50): Promise<VerificationResult[]> {
  const pub = publicClient();
  const d = loadDeployment();

  const finals = await pub.getLogs({
    address: d.consensusRound as Address,
    event: FINALIZED,
    fromBlock: 0n,
    toBlock: "latest",
  });

  const ids = finals
    .map((l) => Number((l.args as {roundId: bigint}).roundId))
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b)
    .slice(-limit);

  const out: VerificationResult[] = [];
  for (const id of ids) out.push(await verifyRound(id));
  return out;
}

export function chainLabel(): string {
  return `chain ${CHAIN_ID}`;
}

/* ============================================================ settlement ledger */

export interface Settlement {
  blockNumber: bigint;
  agent: Address;
  kind: "slash" | "reward";
  /** Always positive; `kind` carries the direction. */
  amount: bigint;
  /** Stake the registry recorded immediately after this movement. */
  stakeAfter: bigint;
  /** The contract's own reason string. Empty for rewards, which need none. */
  reason: string;
}

export interface AgentLedger {
  agent: Address;
  slashes: number;
  rewards: number;
  slashed: bigint;
  rewarded: bigint;
  /** rewarded − slashed. Negative means the agent has lost money bonding here. */
  net: bigint;
}

/**
 * Every stake movement the registry has ever made, from its own events.
 *
 * The dashboard shows where each agent stands *now*; this is the record of how the
 * position was reached, and it is the answer to the sharpest question about a staked
 * oracle — did anybody actually lose anything, or is the slashing decorative?
 *
 * Sourced from `AgentSlashed` and `AgentRewarded` rather than from this project's own
 * database, for the same reason as the price verifier: a ledger that agrees with the
 * software that wrote it proves nothing.
 */
export async function settlements(): Promise<{movements: Settlement[]; byAgent: AgentLedger[]}> {
  const pub = publicClient();
  const d = loadDeployment();

  const [slashLogs, rewardLogs] = await Promise.all([
    pub.getLogs({address: d.agentRegistry as Address, event: SLASHED, fromBlock: 0n, toBlock: "latest"}),
    pub.getLogs({address: d.agentRegistry as Address, event: REWARDED, fromBlock: 0n, toBlock: "latest"}),
  ]);

  const movements: Settlement[] = [
    ...slashLogs.map((l) => {
      const a = l.args as {agent: Address; amount: bigint; remainingStake: bigint; reason: string};
      return {
        blockNumber: l.blockNumber ?? 0n,
        agent: a.agent,
        kind: "slash" as const,
        amount: a.amount,
        stakeAfter: a.remainingStake,
        reason: a.reason,
      };
    }),
    ...rewardLogs.map((l) => {
      const a = l.args as {agent: Address; amount: bigint; newStake: bigint};
      return {
        blockNumber: l.blockNumber ?? 0n,
        agent: a.agent,
        kind: "reward" as const,
        amount: a.amount,
        stakeAfter: a.newStake,
        reason: "",
      };
    }),
  ].sort((x, y) => (x.blockNumber < y.blockNumber ? -1 : x.blockNumber > y.blockNumber ? 1 : 0));

  const totals = new Map<string, AgentLedger>();
  for (const m of movements) {
    const key = m.agent.toLowerCase();
    const cur =
      totals.get(key) ??
      {agent: m.agent, slashes: 0, rewards: 0, slashed: 0n, rewarded: 0n, net: 0n};
    if (m.kind === "slash") {
      cur.slashes += 1;
      cur.slashed += m.amount;
    } else {
      cur.rewards += 1;
      cur.rewarded += m.amount;
    }
    cur.net = cur.rewarded - cur.slashed;
    totals.set(key, cur);
  }

  return {movements, byAgent: [...totals.values()].sort((a, b) => (a.net < b.net ? -1 : 1))};
}
