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
import {agentAddress, agentKey, loadDeployment, CHAIN_ID, type AgentId} from "./config.ts";
import {METHODOLOGIES, toPerSharePriceWei, type MethodologyContext} from "./methodologies.ts";
import {valuate, type InferenceResult} from "./llm.ts";
import {recordSubmission, setRevealTx} from "./db.ts";
import {SHARES_OUTSTANDING} from "./data/property.ts";

/** The result of an agent's research step, before it is bound to a round. */
export interface AgentResearch {
  agentId: AgentId;
  address: Address;
  valuationUsd: number;
  pricePerShareWei: bigint;
  inference: InferenceResult;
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
  const pricePerShareWei = toPerSharePriceWei(inference.valuation.valuationUsd);
  if (pricePerShareWei <= 0n) throw new Error(`${agentId}: derived a non-positive share price`);

  return {agentId, address, valuationUsd: inference.valuation.valuationUsd, pricePerShareWei, inference};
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
    schema: "swarmnav.provenance.v1",
    agentId: run.agentId,
    agentAddress: run.address,
    assetId: deployment.assetId,
    chainId: CHAIN_ID,
    roundId: roundId.toString(),
    methodology: {id: methodology.id, name: methodology.name, discipline: methodology.discipline},
    model: run.inference.model,
    transport: run.inference.transport,
    prompt: {system: methodology.systemPrompt, user: "<recorded in rawPrompt>"},
    rawPrompt: run.inference.rawPrompt,
    output: run.inference.valuation,
    derived: {
      valuationUsd: run.inference.valuation.valuationUsd,
      sharesOutstanding: SHARES_OUTSTANDING,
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
    chainId: CHAIN_ID,
    roundId: Number(roundId),
    agentId: run.agentId,
    agentAddress: run.address,
    assetId: d.assetId,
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

  setRevealTx(CHAIN_ID, Number(roundId), run.agentId, hash);
  return hash;
}

/** Registers an agent with its bond, if it is not already registered. */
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
    await send(
      agentKey(agentId),
      {
        address: d.agentRegistry,
        abi: ABI.agentRegistry,
        functionName: "register",
        args: [METHODOLOGIES[agentId].metadataURI],
        value: minStake,
      },
    );
    return "registered";
  }

  // Slashed below the bond floor: top back up so the agent can participate again.
  if (!agent.active && agent.stake < minStake) {
    await send(agentKey(agentId), {
      address: d.agentRegistry,
      abi: ABI.agentRegistry,
      functionName: "addStake",
      value: minStake - agent.stake + minStake / 2n,
    });
    return "topped-up";
  }

  return "already";
}
