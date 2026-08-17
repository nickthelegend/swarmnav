/**
 * A single SwarmNAV valuation agent: research, value, commit, reveal.
 *
 * The agent owns its own key and signs its own transactions. There is no shared signer
 * and no batching — each agent is an independent on-chain actor with its own stake at
 * risk, which is what makes the slashing incentive real.
 */
import {keccak256, toHex, type Address, type Hex} from "viem";
import {randomBytes} from "node:crypto";

import {ABI, publicClient, send} from "./chain.ts";
import {agentAddress, agentKey, assetIdFor, loadDeployment, CHAIN_ID, type AgentId} from "./config.ts";
import {METHODOLOGIES, toPerSharePriceWei, type MethodologyContext} from "./methodologies.ts";
import {valuate, type InferenceResult} from "./llm.ts";
import {recordSubmission, setRevealTx} from "./db.ts";
import {asset, type AssetKey} from "./data/assets.ts";
import type {MarketSnapshot} from "@swarmnav/rwa-feeds";

/** The result of an agent's research step, before it is bound to a round. */
export interface AgentResearch {
  agentId: AgentId;
  /** The asset this research priced. Carried so the submission cannot be bound to another. */
  assetKey: AssetKey;
  address: Address;
  valuationUsd: number;
  pricePerShareWei: bigint;
  inference: InferenceResult;
  /** The live market snapshot this valuation was produced against. */
  market?: MarketSnapshot;
}

/** Research bound to a specific round, ready to commit. */
export interface AgentSubmission extends AgentResearch {
  roundId: bigint;
  salt: Hex;
  sourceHash: Hex;
  payload: string;
}

/**
 * Canonical JSON with recursively sorted keys.
 *
 * The on-chain `sourceHash` is the keccak256 of this exact string, so the ordering has
 * to be stable or nobody could ever reproduce the hash. This is what makes an agent's
 * reasoning verifiable after the fact rather than merely archived.
 */
export function canonicalize(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .map((k) => [k, walk((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

/**
 * The agent's research step: real model inference over its slice of the dossier.
 *
 * Deliberately takes no round id and touches no round state. Inference takes as long
 * as it takes — tens of seconds — and running it inside an open commit window would
 * mean the window expires while the agents are still thinking. Research first, then
 * open a round, then commit into a clock that starts when the work is already done.
 */
export async function research(agentId: AgentId, ctx: MethodologyContext): Promise<AgentResearch> {
  const methodology = METHODOLOGIES[agentId];
  const address = agentAddress(agentId);

  const inference = await valuate({system: methodology.systemPrompt, user: methodology.buildPrompt(ctx)});
  const pricePerShareWei = toPerSharePriceWei(inference.valuation.valuationUsd, ctx.assetKey);
  if (pricePerShareWei <= 0n) throw new Error(`${agentId}: derived a non-positive share price`);

  return {
    agentId,
    assetKey: ctx.assetKey,
    address,
    valuationUsd: inference.valuation.valuationUsd,
    pricePerShareWei,
    inference,
    market: ctx.market,
  };
}

/**
 * Binds finished research to a round and seals it.
 *
 * The payload is everything the on-chain `sourceHash` commits to: the exact inputs the
 * model saw and the exact answer it gave. Anyone can recompute keccak256 over this and
 * check it against the hash stored on chain.
 */
export function prepareSubmission(run: AgentResearch, roundId: bigint): AgentSubmission {
  const methodology = METHODOLOGIES[run.agentId];
  const deployment = loadDeployment();

  const payload = canonicalize({
    // v2 adds `marketData`. Older submissions keep their v1 payload and still verify —
    // `verify` recomputes the hash from whatever was stored, so the schema label is a
    // description of the record rather than something the check depends on.
    schema: "swarmnav.provenance.v2",
    agentId: run.agentId,
    agentAddress: run.address,
    assetId: assetIdFor(run.assetKey),
    chainId: CHAIN_ID,
    roundId: roundId.toString(),
    methodology: {id: methodology.id, name: methodology.name, discipline: methodology.discipline},
    model: run.inference.model,
    transport: run.inference.transport,
    prompt: {system: methodology.systemPrompt, user: "<recorded in rawPrompt>"},
    rawPrompt: run.inference.rawPrompt,
    output: run.inference.valuation,
    // The live figures this valuation actually saw, as structured data.
    //
    // They are already inside `rawPrompt`, so the hash covered them either way — but an
    // auditor should not have to scrape a prompt to find out which series, at which
    // vintage, produced a price. Every entry carries its source URL, so a third party can
    // re-fetch it and check the input as well as the arithmetic.
    marketData: run.market ?? null,
    derived: {
      valuationUsd: run.inference.valuation.valuationUsd,
      sharesOutstanding: asset(run.assetKey).sharesOutstanding,
      pricePerShareWei: run.pricePerShareWei.toString(),
    },
  });

  return {
    ...run,
    roundId,
    payload,
    sourceHash: keccak256(toHex(payload)),
    salt: `0x${randomBytes(32).toString("hex")}` as Hex,
  };
}

/** Publishes the commitment. The price stays hidden until the reveal phase. */
export async function commit(run: AgentSubmission): Promise<Hex> {
  const roundId = run.roundId;
  const d = loadDeployment();
  const pub = publicClient();

  // Derive the commitment from the contract itself so the encoding can never drift.
  const commitment = (await pub.readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "commitmentHash",
    args: [roundId, run.address, run.pricePerShareWei, run.salt],
  })) as Hex;

  const {hash} = await send(agentKey(run.agentId), {
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "commit",
    args: [roundId, commitment],
  });

  recordSubmission({
    consensusRound: loadDeployment().consensusRound,
    chainId: CHAIN_ID,
    roundId: Number(roundId),
    agentId: run.agentId,
    agentAddress: run.address,
    assetId: assetIdFor(run.assetKey),
    priceWei: run.pricePerShareWei.toString(),
    priceUsd: run.pricePerShareWei === 0n ? 0 : Number(run.pricePerShareWei) / 1e18,
    sourceHash: run.sourceHash,
    payload: run.payload,
    reasoning: run.inference.valuation.reasoning,
    methodology: METHODOLOGIES[run.agentId].name,
    llmTransport: run.inference.transport,
    llmModel: run.inference.model,
    salt: run.salt,
    commitTx: hash,
    createdAt: new Date().toISOString(),
  });

  return hash;
}

/** Opens the commitment, publishing the price and its provenance hash. */
export async function reveal(run: AgentSubmission): Promise<Hex> {
  const roundId = run.roundId;
  const d = loadDeployment();
  const {hash} = await send(agentKey(run.agentId), {
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "reveal",
    args: [roundId, run.pricePerShareWei, run.salt, run.sourceHash],
  });

  setRevealTx(CHAIN_ID, loadDeployment().consensusRound, Number(roundId), run.agentId, hash);
  return hash;
}

/**
 * Registers an agent with its bond, if it is not already registered.
 *
 * The bond is $SWARM, so this is a two-step: approve the registry, then register. The
 * approval is set to exactly what is being bonded rather than an unlimited allowance —
 * these keys sit on an operator's machine running unattended, and an infinite approval to
 * any contract is a standing liability for no convenience worth having.
 */
export async function ensureRegistered(agentId: AgentId): Promise<"registered" | "already" | "topped-up"> {
  const d = loadDeployment();
  const pub = publicClient();
  const address = agentAddress(agentId);

  const agent = (await pub.readContract({
    address: d.agentRegistry,
    abi: ABI.agentRegistry,
    functionName: "getAgent",
    args: [address],
  })) as {stake: bigint; registeredAt: bigint; active: boolean};

  const minStake = (await pub.readContract({
    address: d.agentRegistry,
    abi: ABI.agentRegistry,
    functionName: "minStake",
  })) as bigint;

  if (agent.registeredAt === 0n) {
    // Bond the whole balance the operator issued to this agent, never less than the floor.
    // Bonding only the minimum would leave an agent one slash from ejection on its first
    // wrong round, which is a harsher cliff than the reputation system intends.
    const held = await swarmBalance(agentId);
    const bond = held > minStake ? held : minStake;
    if (held < bond) throw new InsufficientBond(agentId, held, bond, d.swarmToken);

    await approveRegistry(agentId, bond);
    await send(agentKey(agentId), {
      address: d.agentRegistry,
      abi: ABI.agentRegistry,
      functionName: "register",
      args: [METHODOLOGIES[agentId].metadataURI, bond],
    });
    return "registered";
  }

  // Slashed below the bond floor: top back up so the agent can participate again.
  if (!agent.active && agent.stake < minStake) {
    const wanted = minStake - agent.stake + minStake / 2n;
    const held = await swarmBalance(agentId);
    const top = held < wanted ? held : wanted;
    if (top + agent.stake < minStake) {
      throw new InsufficientBond(agentId, held, minStake - agent.stake, d.swarmToken);
    }

    await approveRegistry(agentId, top);
    await send(agentKey(agentId), {
      address: d.agentRegistry,
      abi: ABI.agentRegistry,
      functionName: "addStake",
      args: [top],
    });
    return "topped-up";
  }

  return "already";
}

/** An agent holding too little $SWARM to bond. Named so the operator knows what to mint. */
export class InsufficientBond extends Error {
  agentId: AgentId;
  held: bigint;
  needed: bigint;
  token: string;

  constructor(agentId: AgentId, held: bigint, needed: bigint, token: string) {
    super(
      `${agentId} holds ${held} SWARM but needs ${needed} to bond. ` +
        `Issue it from ${token} (SwarmToken.fundAgents), then re-run.`,
    );
    this.agentId = agentId;
    this.held = held;
    this.needed = needed;
    this.token = token;
  }
}

export async function swarmBalance(agentId: AgentId): Promise<bigint> {
  const d = loadDeployment();
  return (await publicClient().readContract({
    address: d.swarmToken,
    abi: ABI.swarmToken,
    functionName: "balanceOf",
    args: [agentAddress(agentId)],
  })) as bigint;
}

async function approveRegistry(agentId: AgentId, amount: bigint): Promise<void> {
  const d = loadDeployment();
  await send(agentKey(agentId), {
    address: d.swarmToken,
    abi: ABI.swarmToken,
    functionName: "approve",
    args: [d.agentRegistry, amount],
  });
}
