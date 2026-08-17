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
import {formatEther, parseEventLogs, type Address, type Hex, type Log} from "viem";
import {privateKeyToAccount} from "viem/accounts";

import {ABI, explorerTx, gasMeter, publicClient, send, startGasMeter, walletFor} from "./chain.ts";
import {
  assetIdFor,
  AGENT_IDS,
  CHAIN_ID,
  agentAddress,
  deployerKey,
  loadDeployment,
  network,
  type AgentId,
} from "./config.ts";
import {buildContext, METHODOLOGIES} from "./methodologies.ts";
import {commit, ensureRegistered, prepareSubmission, research, reveal, swarmBalance} from "./agent.ts";
import {availableTransports, InferenceUnavailable} from "./llm.ts";
import {upsertRound} from "./db.ts";
import {asset, sharesOutstanding, DEFAULT_ASSET, type AssetKey} from "./data/assets.ts";

const ROUND_STATE = ["None", "Committing", "Revealing", "Finalized", "Failed"] as const;

export interface RoundOutcome {
  assetKey: AssetKey;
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

/**
 * A step in a round, emitted as it happens.
 *
 * The dashboard subscribes to these so a viewer watches the round unfold — inference
 * finishing agent by agent, each commit landing, the window counting down — rather than
 * staring at a spinner for two minutes and being handed a finished result. The round is
 * the demo; hiding it behind a spinner throws the demo away.
 */
export type RoundEvent =
  | {kind: "phase"; phase: "register" | "research" | "open" | "commit" | "reveal" | "finalize"; note?: string}
  | {kind: "cost"; transactions: number; gasUsed: string; costWei: string}
  | {kind: "log"; level: "info" | "ok" | "warn" | "error"; message: string}
  | {kind: "agent"; agentId: AgentId; state: "researching" | "valued" | "committed" | "revealed"; valuationUsd?: number; pricePerShareWei?: string; rogue?: boolean; tx?: string; ms?: number}
  | {kind: "round"; roundId: string; commitDeadline?: number; revealDeadline?: number; tx?: string}
  | {kind: "countdown"; secondsRemaining: number}
  | {kind: "done"; outcome: SerializableOutcome}
  | {kind: "failed"; error: string};

/** RoundOutcome with bigints rendered as strings, for JSON transport. */
export interface SerializableOutcome {
  roundId: string;
  state: string;
  rawMedianWei: string;
  finalPriceWei: string;
  capped: boolean;
  revealCount: number;
  openTx: string;
  finalizeTx: string;
  submissions: {
    agentId: string;
    valuationUsd: number;
    pricePerShareWei: string;
    slashed: boolean;
    stakeBefore: string;
    stakeAfter: string;
    deltaWei: string;
    transport: string;
    model: string;
    sourceHash: string;
  }[];
}

export type RoundEmitter = (e: RoundEvent) => void;

const log = (msg: string) => console.log(msg);
const usd = (n: number) => `$${n.toLocaleString(undefined, {maximumFractionDigits: 0})}`;

export function serializeOutcome(o: RoundOutcome): SerializableOutcome {
  return {
    roundId: o.roundId.toString(),
    state: o.state,
    rawMedianWei: o.rawMedianWei.toString(),
    finalPriceWei: o.finalPriceWei.toString(),
    capped: o.capped,
    revealCount: o.revealCount,
    openTx: o.openTx,
    finalizeTx: o.finalizeTx,
    submissions: o.submissions.map((s) => ({
      agentId: s.agentId,
      valuationUsd: s.valuationUsd,
      pricePerShareWei: s.pricePerShareWei.toString(),
      slashed: s.slashed,
      stakeBefore: s.stakeBefore.toString(),
      stakeAfter: s.stakeAfter.toString(),
      deltaWei: (s.stakeAfter - s.stakeBefore).toString(),
      transport: s.transport,
      model: s.model,
      sourceHash: s.sourceHash,
    })),
  };
}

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
  opts: {
    agents?: AgentId[];
    rogueAgents?: AgentId[];
    onEvent?: RoundEmitter;
    /** Which asset to price. Defaults to the first one the catalogue lists. */
    assetKey?: AssetKey;
  } = {},
): Promise<RoundOutcome> {
  const ids = opts.agents ?? [...AGENT_IDS];
  const assetKey = opts.assetKey ?? DEFAULT_ASSET;
  const rogue = new Set(opts.rogueAgents ?? []);
  const emit: RoundEmitter = opts.onEvent ?? (() => {});
  const say = (level: "info" | "ok" | "warn" | "error", message: string) => {
    emit({kind: "log", level, message});
  };
  const d = loadDeployment();
  const pub = publicClient();

  // Meter from here, so every transaction the round sends is counted — including the
  // registration writes below, which are part of what a round costs on a cold deployment.
  startGasMeter();

  log(`\n─── SwarmNAV round on ${network().name} (chain ${CHAIN_ID}) ───`);
  log(`asset: ${asset(assetKey).property.name} — ${asset(assetKey).description}`);

  // 1. Make sure every agent is bonded and eligible.
  emit({kind: "phase", phase: "register"});
  await preflight(ids, emit);
  for (const id of ids) {
    const status = await ensureRegistered(id);
    if (status !== "already") {
      log(`  ${id}: ${status}`);
      say("info", `${id}: ${status}`);
    }
  }

  // 2. Research FIRST — real model inference, in parallel across agents.
  //    This happens before any round is open, because inference takes tens of seconds
  //    and the commit window must not be burning while the agents are still thinking.
  log(`\nresearching (${ids.length} agents, live inference)…`);
  emit({kind: "phase", phase: "research"});
  for (const id of ids) emit({kind: "agent", agentId: id, state: "researching", rogue: rogue.has(id)});
  const ctx = await buildContext(ids, assetKey, false);
  const rogueCtx = rogue.size > 0 ? await buildContext([...rogue], assetKey, true) : undefined;
  if (ctx.treasury) {
    log(`  live 10Y Treasury: ${ctx.treasury.tenYearPct}% (${ctx.treasury.date})`);
    say("info", `live 10Y Treasury ${ctx.treasury.tenYearPct}% as of ${ctx.treasury.date}`);
  }

  const researched = await Promise.all(
    ids.map(async (id) => {
      const isRogue = rogue.has(id);
      const startedAt = Date.now();
      const run = await research(id, isRogue ? rogueCtx! : ctx);
      const perShare = Number(run.pricePerShareWei) / 1e18;
      emit({
        kind: "agent",
        agentId: id,
        state: "valued",
        valuationUsd: run.valuationUsd,
        pricePerShareWei: run.pricePerShareWei.toString(),
        rogue: isRogue,
        ms: Date.now() - startedAt,
      });
      say(isRogue ? "warn" : "ok", `${id} valued the asset at ${usd(run.valuationUsd)}${isRogue ? " (corrupted feed)" : ""}`);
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
    args: [assetIdFor(assetKey)],
  });
  // The new round's id comes from the opening transaction's own `RoundOpened` log, not
  // from a follow-up `currentRoundOf` read.
  //
  // This chain serves reads from several backends that are not always at the same height,
  // so a read issued immediately after a write can be answered by a node that has not seen
  // it yet. That happened: `openRound` mined round 22, the read returned 20 — Austin's
  // last *finalized* round — and every agent then committed to a settled round and
  // reverted with `NotCommitPhase`. A receipt is self-consistent and cannot lag itself.
  const opened = parseEventLogs({
    abi: ABI.consensusRound,
    eventName: "RoundOpened",
    logs: openReceipt.logs as Log[],
  })[0];
  if (!opened) {
    throw new Error(
      `openRound transaction ${openReceipt.hash} produced no RoundOpened event; refusing to ` +
        `guess at a round id rather than commit to the wrong round.`,
    );
  }
  const roundId = (opened.args as {roundId: bigint}).roundId;

  log(`\nround #${roundId} opened  ${explorerTx(openReceipt.hash)}`);
  emit({kind: "phase", phase: "open"});
  emit({kind: "round", roundId: roundId.toString(), tx: openReceipt.hash});
  say("ok", `round #${roundId} opened on chain`);
  upsertRound({
    consensusRound: d.consensusRound,
    chainId: CHAIN_ID,
    roundId: Number(roundId),
    assetId: assetIdFor(assetKey),
    openedAt: new Date().toISOString(),
    openTx: openReceipt.hash,
    state: "Committing",
  });

  // 4. Commit — prices stay hidden until the window closes.
  log(`\ncommitting…`);
  emit({kind: "phase", phase: "commit"});
  const runs = researched.map((r) => prepareSubmission(r, roundId));
  const stakesBefore = new Map<AgentId, bigint>();
  for (const run of runs) {
    stakesBefore.set(run.agentId, await stakeOf(run.address));
    const tx = await commit(run);
    log(`  ${run.agentId.padEnd(7)} ${explorerTx(tx)}`);
    emit({kind: "agent", agentId: run.agentId, state: "committed", tx});
    say("info", `${run.agentId} committed (price still sealed)`);
  }

  // 5. Wait out the commit window.
  const round = (await pub.readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "getRound",
    args: [roundId],
  })) as {commitDeadline: bigint; revealDeadline: bigint};
  emit({
    kind: "round",
    roundId: roundId.toString(),
    commitDeadline: Number(round.commitDeadline),
    revealDeadline: Number(round.revealDeadline),
  });
  await waitUntil(round.commitDeadline + 1n, emit);

  // 6. Reveal.
  log(`\nrevealing…`);
  emit({kind: "phase", phase: "reveal"});
  for (const run of runs) {
    const tx = await reveal(run);
    log(`  ${run.agentId.padEnd(7)} ${explorerTx(tx)}`);
    emit({
      kind: "agent",
      agentId: run.agentId,
      state: "revealed",
      tx,
      valuationUsd: run.valuationUsd,
      pricePerShareWei: run.pricePerShareWei.toString(),
    });
    say("ok", `${run.agentId} revealed ${usd(Number(run.pricePerShareWei) / 1e18)}/share`);
  }

  // 7. Finalize — aggregation, deviation cap, slashing and rewards all settle here.
  emit({kind: "phase", phase: "finalize"});
  const finalizeReceipt = await send(deployerKey(), {
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "finalize",
    args: [roundId],
  });

  // Read back until the node answering agrees the round is settled.
  //
  // Same hazard as the round id above: reads are load-balanced across backends at
  // different heights, so the first answer after `finalize` mines can still describe the
  // round as it was before. Recording that would post a zero price and an unsettled state
  // for a round that had in fact finalized — a wrong result rather than a slow one.
  const settled = await readSettled(pub, d.consensusRound, roundId);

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
    assetKey,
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

  // What this round actually cost, from the receipts it produced. Reported rather than
  // estimated: the README claims these figures are measured, and this is the measuring.
  const gas = gasMeter();
  if (gas) {
    log(
      `\ncost: ${gas.transactions} transactions, ${gas.gasUsed.toLocaleString()} gas, ` +
        `${formatEther(gas.costWei)} ${network().symbol}`,
    );
    emit({
      kind: "cost",
      transactions: gas.transactions,
      gasUsed: gas.gasUsed.toString(),
      costWei: gas.costWei.toString(),
    });
    say(
      "info",
      `round cost ${Number(formatEther(gas.costWei)).toFixed(5)} ${network().symbol} ` +
        `across ${gas.transactions} transactions (${gas.gasUsed.toLocaleString()} gas)`,
    );
  }

  upsertRound({
    consensusRound: d.consensusRound,
    chainId: CHAIN_ID,
    roundId: Number(roundId),
    assetId: assetIdFor(assetKey),
    openedAt: new Date().toISOString(),
    finalizeTx: finalizeReceipt.hash,
    rawMedianWei: settled.rawMedian.toString(),
    finalPriceWei: settled.finalPrice.toString(),
    capped: settled.capped ? 1 : 0,
    state: outcome.state,
    gasUsed: gas?.gasUsed.toString(),
    gasCostWei: gas?.costWei.toString(),
  });

  report(outcome, finalizeReceipt.hash);

  if (outcome.capped) {
    say("warn", `deviation cap engaged — posted ${usd(Number(outcome.finalPriceWei) / 1e18)} not ${usd(Number(outcome.rawMedianWei) / 1e18)}`);
  }
  for (const s2 of outcome.submissions) {
    const delta = s2.stakeAfter - s2.stakeBefore;
    // Bond movements are $SWARM, not the gas asset. Naming the wrong one here would
    // misreport what an agent actually lost.
    if (s2.slashed) say("error", `${s2.agentId} slashed ${formatEther(-delta)} SWARM`);
    else if (delta > 0n) say("ok", `${s2.agentId} rewarded +${formatEther(delta)} SWARM`);
  }
  emit({kind: "done", outcome: serializeOutcome(outcome)});
  return outcome;
}

interface SettledRound {
  state: number;
  rawMedian: bigint;
  finalPrice: bigint;
  capped: boolean;
  revealed: readonly string[];
}

/**
 * Reads a finalized round back, tolerating a backend that has not caught up yet.
 *
 * `Finalized` is 3 and `Failed` is 4 in `ROUND_STATE`; both are terminal. Anything else
 * means the node answering has not seen the finalize transaction, so the answer describes
 * a round that no longer exists in that form and must not be recorded.
 */
async function readSettled(
  pub: ReturnType<typeof publicClient>,
  consensusRound: Address,
  roundId: bigint,
): Promise<SettledRound> {
  let last: SettledRound | null = null;

  for (let attempt = 0; attempt < 12; attempt++) {
    last = (await pub.readContract({
      address: consensusRound,
      abi: ABI.consensusRound,
      functionName: "getRound",
      args: [roundId],
    })) as SettledRound;

    if (last.state >= 3) return last;
    await new Promise((r) => setTimeout(r, 2_000));
  }

  throw new Error(
    `Round ${roundId} finalized on chain but every read for 24s still reported state ` +
      `"${ROUND_STATE[last?.state ?? 0] ?? last?.state}". Refusing to record an outcome from ` +
      `a node that has not caught up.`,
  );
}

/**
 * Refuses to start a round on a wallet whose transactions cannot be mined.
 *
 * An RPC outage on this chain can swallow a submitted transaction: the node accepts it,
 * never mines it, and then cannot find it by hash. The nonce it consumed stays consumed,
 * so every later transaction from that wallet queues behind one that will never resolve.
 *
 * This is the one failure the keeper's backoff cannot heal — it is not transient, and
 * retrying re-enters it. It cost three rounds and about twenty-five minutes before being
 * recognised, because the symptom is a round that simply stops after research with no
 * error at all. Naming it here turns that into an immediate, actionable message.
 *
 * Detection, not repair: clearing a nonce means broadcasting a replacement transaction,
 * which is an operator's decision to take rather than something a round should do on its
 * own while the original may still be in flight somewhere.
 */
async function checkNonces(emit: RoundEmitter): Promise<void> {
  const pub = publicClient();
  const wallets: {label: string; address: Address}[] = [
    {label: "deployer", address: privateKeyToAccount(deployerKey()).address},
    ...AGENT_IDS.map((id) => ({label: id as string, address: agentAddress(id)})),
  ];

  const counts = await Promise.all(
    wallets.map(async (w) => {
      const [latest, pending] = await Promise.all([
        pub.getTransactionCount({address: w.address}),
        pub.getTransactionCount({address: w.address, blockTag: "pending"}),
      ]);
      return {...w, queued: pending - latest};
    }),
  );

  const blocked = counts.filter((c) => c.queued > 0);
  if (blocked.length === 0) return;

  const detail = blocked.map((b) => `${b.label} (${b.queued} queued)`).join(", ");
  emit({
    kind: "log",
    level: "error",
    message: `wallets have unmined transactions blocking their nonce: ${detail}`,
  });
  throw new Error(
    `Refusing to start: ${detail} ${blocked.length === 1 ? "has" : "have"} transactions that ` +
      `were accepted but never mined, so nothing else from ${blocked.length === 1 ? "that wallet" : "those wallets"} ` +
      `can be included. Clear them with \`node src/cli.ts unstick\`, then re-run.`,
  );
}

/**
 * Refuses to start a round the operator cannot pay for.
 *
 * Discovering a shortfall midway leaves a round open with partial commits, which then
 * has to time out before the asset is usable again. Cheaper to check first.
 */
async function preflight(ids: AgentId[], emit: RoundEmitter): Promise<void> {
  const pub = publicClient();
  const d = loadDeployment();

  // Cheapest check first, and the one that used to come last by accident.
  //
  // Without a transport the round cannot produce a valuation at all, and it used to discover
  // that only when the first agent tried to think — after the market snapshot's ten HTTP
  // fetches and the Treasury curve had already been pulled. Nothing was wrong with the
  // refusal, but preflight exists to refuse *before* spending, and this is the one input
  // whose absence makes the whole round impossible rather than merely underfunded.
  const transports = await availableTransports();
  if (transports.length === 0) {
    emit({kind: "log", level: "error", message: "no inference transport available"});
    throw new InferenceUnavailable(
      "No inference transport available. SwarmNAV agents perform real model inference and " +
        "will not fabricate a valuation.\n" +
        "  Either:  export ANTHROPIC_API_KEY=sk-ant-...\n" +
        "  Or:      install the Claude CLI and sign in (https://claude.com/claude-code)",
    );
  }

  await checkNonces(emit);
  const minStake = (await pub.readContract({
    address: d.agentRegistry,
    abi: ABI.agentRegistry,
    functionName: "minStake",
  })) as bigint;

  // Two different assets have to be present, and confusing them wastes an operator's time:
  // gas is paid in the native coin, the bond is posted in $SWARM.
  const noGas: string[] = [];
  const noBond: string[] = [];

  // Price the round rather than guessing at it.
  //
  // A fixed wei threshold was wrong here in both directions: it does not move with the
  // gas price, and the figure originally chosen (0.001) was below what a round actually
  // costs. An agent holding 0.00145 passed the check and then died at its commit,
  // leaving a round open with partial commits — exactly the outcome this function exists
  // to prevent. The budget below is measured from real rounds on this chain: a commit is
  // ~120k gas, a reveal ~150k, and an approval ~50k for an agent that is not yet bonded.
  const gasPrice = await pub.getGasPrice();
  const PER_AGENT_GAS = 400_000n; // commit + reveal + approval, with headroom
  const DEPLOYER_GAS = 900_000n; // openRound + finalize, which iterates the active set
  const agentFloor = gasPrice * PER_AGENT_GAS;
  const deployerFloor = gasPrice * DEPLOYER_GAS;

  for (const id of ids) {
    const gas = await pub.getBalance({address: agentAddress(id)});
    if (gas < agentFloor) {
      noGas.push(
        `${id} (has ${formatEther(gas)}, needs ${formatEther(agentFloor)} ${network().symbol})`,
      );
    }

    const registered = (await pub.readContract({
      address: d.agentRegistry,
      abi: ABI.agentRegistry,
      functionName: "getAgent",
      args: [agentAddress(id)],
    })) as {stake: bigint; registeredAt: bigint};

    if (registered.stake < minStake) {
      const held = await swarmBalance(id);
      if (held + registered.stake < minStake) {
        noBond.push(`${id} (holds ${formatEther(held)} SWARM, needs ${formatEther(minStake)})`);
      }
    }
  }

  const deployerBalance = await pub.getBalance({address: walletFor(deployerKey()).account.address});
  if (deployerBalance < deployerFloor) {
    noGas.push(
      `deployer (has ${formatEther(deployerBalance)}, needs ${formatEther(deployerFloor)} ${network().symbol})`,
    );
  }

  if (noGas.length > 0) {
    const msg =
      `Insufficient ${network().symbol} for gas: ${noGas.join(", ")}. ` +
      (CHAIN_ID === 968 ? "Top up at https://faucet.botchain.ai/basic" : "Fund these accounts first.");
    emit({kind: "log", level: "error", message: msg});
    throw new Error(msg);
  }

  if (noBond.length > 0) {
    const msg =
      `Agents cannot post a bond: ${noBond.join(", ")}. ` +
      `Issue $SWARM from ${d.swarmToken} (SwarmToken.fundAgents), then re-run.`;
    emit({kind: "log", level: "error", message: msg});
    throw new Error(msg);
  }
}

function report(o: RoundOutcome, finalizeTx: Hex): void {
  const perShare = Number(o.finalPriceWei) / 1e18;
  log(`\n─── round #${o.roundId} ${o.state.toLowerCase()} ───`);
  log(`  consensus price   ${usd(perShare)} per share`);
  log(`  implied asset NAV ${usd(perShare * sharesOutstanding(o.assetKey))}`);
  log(`  raw median        ${usd(Number(o.rawMedianWei) / 1e18)} per share`);
  if (o.capped) log(`  DEVIATION CAP ENGAGED — posted price limited vs previous round`);
  log(`  reveals           ${o.revealCount}`);

  const slashed = o.submissions.filter((s) => s.slashed);
  if (slashed.length > 0) {
    log(`\n  slashed:`);
    for (const s of slashed) {
      const loss = s.stakeBefore - s.stakeAfter;
      log(
        `    ${s.agentId} lost ${formatEther(loss)} SWARM ` +
          `(${((Number(loss) / Number(s.stakeBefore)) * 100).toFixed(1)}% of bond)`,
      );
    }
  }
  const rewarded = o.submissions.filter((s) => !s.slashed && s.stakeAfter > s.stakeBefore);
  if (rewarded.length > 0) {
    log(`\n  rewarded from the slash pool:`);
    for (const s of rewarded) {
      log(`    ${s.agentId} +${formatEther(s.stakeAfter - s.stakeBefore)} SWARM`);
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
async function waitUntil(timestamp: bigint, emit: RoundEmitter = () => {}): Promise<void> {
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

    const remaining = Math.max(Number(timestamp - (head > wall ? head : wall)), 0);
    process.stdout.write(`\r  commit window closes in ${remaining}s   `);
    emit({kind: "countdown", secondsRemaining: remaining});
    await new Promise((r) => setTimeout(r, 1000));
  }
}
