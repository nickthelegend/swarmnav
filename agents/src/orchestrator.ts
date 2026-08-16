/**
 * Drives a complete SwarmNAV round end to end:
 *   research (real inference) -> open -> commit -> reveal -> finalize
 *
 * Research runs before the round opens on purpose. Model inference takes tens of
 * seconds; if the round were opened first, the commit window would be expiring while
 * the agents were still thinking.
 *
 * Every step is a real signed transaction from a distinct key. Nothing here simulates
 * a round; if the chain rejects something, the round fails and says so.
 */
import {formatEther, type Hex} from "viem";

import {ABI, explorerTx, publicClient, send} from "./chain.ts";
import {
  AGENT_IDS,
  CHAIN_ID,
  agentAddress,
  deployerKey,
  loadDeployment,
  network,
  type AgentId,
} from "./config.ts";
import {buildContext, METHODOLOGIES} from "./methodologies.ts";
import {commit, ensureRegistered, prepareSubmission, research, reveal} from "./agent.ts";
import {upsertRound} from "./db.ts";
import {SHARES_OUTSTANDING} from "./data/property.ts";

const ROUND_STATE = ["None", "Committing", "Revealing", "Finalized", "Failed"] as const;

export interface RoundOutcome {
  roundId: bigint;
  state: string;
  rawMedianWei: bigint;
  finalPriceWei: bigint;
  capped: boolean;
  revealCount: number;
  openTx: Hex;
  finalizeTx: Hex;
  submissions: {
    agentId: AgentId;
    valuationUsd: number;
    pricePerShareWei: bigint;
    slashed: boolean;
    stakeBefore: bigint;
    stakeAfter: bigint;
    transport: string;
    model: string;
    sourceHash: Hex;
  }[];
}

const log = (msg: string) => console.log(msg);
const usd = (n: number) => `$${n.toLocaleString(undefined, {maximumFractionDigits: 0})}`;

/**
 * @param rogueAgents Agents run against a deliberately corrupted data feed. Each one
 *        reasons honestly over bad inputs and produces a genuinely wrong valuation — the
 *        same failure a compromised data source causes in production — which the swarm
 *        absorbs and slashes.
 *
 *        Corrupting a single agent demonstrates the median shrugging off one bad actor.
 *        Corrupting several demonstrates the other half of the design: once enough weight
 *        is compromised the raw median really does move, and it is the deviation cap
 *        rather than the median that bounds the damage.
 */
export async function runRound(
  opts: {agents?: AgentId[]; rogueAgents?: AgentId[]} = {},
): Promise<RoundOutcome> {
  const ids = opts.agents ?? [...AGENT_IDS];
  const rogue = new Set(opts.rogueAgents ?? []);
  const d = loadDeployment();
  const pub = publicClient();

  log(`\n─── SwarmNAV round on ${network().name} (chain ${CHAIN_ID}) ───`);
  log(`asset: ${d.assetDescription}`);

  // 1. Make sure every agent is bonded and eligible.
  for (const id of ids) {
    const status = await ensureRegistered(id);
    if (status !== "already") log(`  ${id}: ${status}`);
  }

  // 2. Research FIRST — real model inference, in parallel across agents.
  //    This happens before any round is open, because inference takes tens of seconds
  //    and the commit window must not be burning while the agents are still thinking.
  log(`\nresearching (${ids.length} agents, live inference)…`);
  const ctx = await buildContext(ids, false);
  const rogueCtx = rogue.size > 0 ? await buildContext([...rogue], true) : undefined;
  if (ctx.treasury) {
    log(`  live 10Y Treasury: ${ctx.treasury.tenYearPct}% (${ctx.treasury.date})`);
  }

  const researched = await Promise.all(
    ids.map(async (id) => {
      const isRogue = rogue.has(id);
      const run = await research(id, isRogue ? rogueCtx! : ctx);
      const perShare = Number(run.pricePerShareWei) / 1e18;
      log(
        `  ${id.padEnd(7)} ${METHODOLOGIES[id].name.padEnd(24)} ` +
          `${usd(run.valuationUsd).padStart(12)}  (${usd(perShare)}/share)` +
          `${isRogue ? "   <- corrupted feed" : ""}`,
      );
      return run;
    }),
  );

  // 3. Open the round now that every agent has an answer ready.
  const openReceipt = await send(deployerKey(), {
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "openRound",
    args: [d.assetId],
  });
  const roundId = (await pub.readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "currentRoundOf",
    args: [d.assetId],
  })) as bigint;

  log(`\nround #${roundId} opened  ${explorerTx(openReceipt.hash)}`);
  upsertRound({
    chainId: CHAIN_ID,
    roundId: Number(roundId),
    assetId: d.assetId,
    openedAt: new Date().toISOString(),
    openTx: openReceipt.hash,
    state: "Committing",
  });

  // 4. Commit — prices stay hidden until the window closes.
  log(`\ncommitting…`);
  const runs = researched.map((r) => prepareSubmission(r, roundId));
  const stakesBefore = new Map<AgentId, bigint>();
  for (const run of runs) {
    stakesBefore.set(run.agentId, await stakeOf(run.address));
    const tx = await commit(run);
    log(`  ${run.agentId.padEnd(7)} ${explorerTx(tx)}`);
  }

  // 5. Wait out the commit window.
  const round = (await pub.readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "getRound",
    args: [roundId],
  })) as {commitDeadline: bigint};
  await waitUntil(round.commitDeadline + 1n);

  // 6. Reveal.
  log(`\nrevealing…`);
  for (const run of runs) {
    const tx = await reveal(run);
    log(`  ${run.agentId.padEnd(7)} ${explorerTx(tx)}`);
  }

  // 7. Finalize — aggregation, deviation cap, slashing and rewards all settle here.
  const finalizeReceipt = await send(deployerKey(), {
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "finalize",
    args: [roundId],
  });

  const settled = (await pub.readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "getRound",
    args: [roundId],
  })) as {
    state: number;
    rawMedian: bigint;
    finalPrice: bigint;
    capped: boolean;
    revealed: readonly string[];
  };

  const submissions = [];
  for (const run of runs) {
    const sub = (await pub.readContract({
      address: d.consensusRound,
      abi: ABI.consensusRound,
      functionName: "getSubmission",
      args: [roundId, run.address],
    })) as {slashed: boolean};

    submissions.push({
      agentId: run.agentId,
      valuationUsd: run.valuationUsd,
      pricePerShareWei: run.pricePerShareWei,
      slashed: sub.slashed,
      stakeBefore: stakesBefore.get(run.agentId)!,
      stakeAfter: await stakeOf(run.address),
      transport: run.inference.transport,
      model: run.inference.model,
      sourceHash: run.sourceHash,
    });
  }

  const outcome: RoundOutcome = {
    roundId,
    state: ROUND_STATE[settled.state] ?? "Unknown",
    rawMedianWei: settled.rawMedian,
    finalPriceWei: settled.finalPrice,
    capped: settled.capped,
    revealCount: settled.revealed.length,
    openTx: openReceipt.hash,
    finalizeTx: finalizeReceipt.hash,
    submissions,
  };

  upsertRound({
    chainId: CHAIN_ID,
    roundId: Number(roundId),
    assetId: d.assetId,
    openedAt: new Date().toISOString(),
    finalizeTx: finalizeReceipt.hash,
    rawMedianWei: settled.rawMedian.toString(),
    finalPriceWei: settled.finalPrice.toString(),
    capped: settled.capped ? 1 : 0,
    state: outcome.state,
  });

  report(outcome, finalizeReceipt.hash);
  return outcome;
}

function report(o: RoundOutcome, finalizeTx: Hex): void {
  const perShare = Number(o.finalPriceWei) / 1e18;
  log(`\n─── round #${o.roundId} ${o.state.toLowerCase()} ───`);
  log(`  consensus price   ${usd(perShare)} per share`);
  log(`  implied asset NAV ${usd(perShare * SHARES_OUTSTANDING)}`);
  log(`  raw median        ${usd(Number(o.rawMedianWei) / 1e18)} per share`);
  if (o.capped) log(`  DEVIATION CAP ENGAGED — posted price limited vs previous round`);
  log(`  reveals           ${o.revealCount}`);

  const slashed = o.submissions.filter((s) => s.slashed);
  if (slashed.length > 0) {
    log(`\n  slashed:`);
    for (const s of slashed) {
      const loss = s.stakeBefore - s.stakeAfter;
      log(
        `    ${s.agentId} lost ${formatEther(loss)} ${network().symbol} ` +
          `(${((Number(loss) / Number(s.stakeBefore)) * 100).toFixed(1)}% of bond)`,
      );
    }
  }
  const rewarded = o.submissions.filter((s) => !s.slashed && s.stakeAfter > s.stakeBefore);
  if (rewarded.length > 0) {
    log(`\n  rewarded from the slash pool:`);
    for (const s of rewarded) {
      log(`    ${s.agentId} +${formatEther(s.stakeAfter - s.stakeBefore)} ${network().symbol}`);
    }
  }
  log(`\n  finalize tx  ${explorerTx(finalizeTx)}`);
}

async function stakeOf(address: `0x${string}`): Promise<bigint> {
  const d = loadDeployment();
  const agent = (await publicClient().readContract({
    address: d.agentRegistry,
    abi: ABI.agentRegistry,
    functionName: "getAgent",
    args: [address],
  })) as {stake: bigint};
  return agent.stake;
}

/**
 * Waits until the chain's own clock passes `timestamp`.
 *
 * Wall clock alone is not sufficient. The contract compares against `block.timestamp`,
 * and both the eligibility check on a state-changing call and any `eth_call` simulation
 * are evaluated against the head block — so what matters is that the CHAIN has advanced
 * past the deadline, not that our local clock has. On a chain producing blocks steadily
 * the two track each other; on a node that only mines when a transaction arrives, the
 * head block's timestamp stays frozen and the reveal would be rejected as early.
 */
async function waitUntil(timestamp: bigint): Promise<void> {
  const pub = publicClient();
  let stalledSince: number | null = null;

  for (;;) {
    const [wall, head] = [BigInt(Math.floor(Date.now() / 1000)), (await pub.getBlock()).timestamp];

    if (head >= timestamp) {
      process.stdout.write(`\r  commit window closed             \n`);
      return;
    }

    if (wall >= timestamp) {
      // Our clock is past the deadline but the chain has not caught up: the node is
      // not producing blocks. Say so rather than spinning silently forever.
      stalledSince ??= Date.now();
      if (Date.now() - stalledSince > 30_000) {
        throw new Error(
          `Chain clock is stalled ${timestamp - head}s behind the commit deadline — the node is not ` +
            `producing blocks.\nFor a local node, start it with continuous mining: anvil --block-time 1`,
        );
      }
    }

    const remaining = Number(timestamp - (head > wall ? head : wall));
    process.stdout.write(`\r  commit window closes in ${Math.max(remaining, 0)}s   `);
    await new Promise((r) => setTimeout(r, 2000));
  }
}
