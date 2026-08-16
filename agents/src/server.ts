#!/usr/bin/env node
/**
 * Provenance API for the SwarmNAV dashboard.
 *
 * The frontend reads all *consensus* state directly from the chain — prices, stakes,
 * reputation, slashes. It does not trust this server for any of that.
 *
 * What this server adds is the half that cannot live on chain: the reasoning payload
 * behind each submission. The chain stores only a 32-byte `sourceHash`; this serves the
 * document that hash commits to, and recomputes the hash so a reader can confirm the
 * two match. That is what turns "the AI said $6,244" into an auditable claim.
 */
import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import {keccak256, toHex} from "viem";

import {AGENT_IDS, API_PORT, CHAIN_ID, agentAddress, isDeployed, loadDeployment, network} from "./config.ts";
import {allSubmissions, recentRounds, submissionByHash, submissionsForRound} from "./db.ts";
import {COMPARABLE_SALES, PROPERTY, SHARES_OUTSTANDING} from "./data/property.ts";
import {METHODOLOGIES} from "./methodologies.ts";
import {availableTransports} from "./llm.ts";

const routes: Record<string, (url: URL) => unknown | Promise<unknown>> = {
  "/api/health": async () => ({
    ok: true,
    chainId: CHAIN_ID,
    network: network().name,
    explorer: network().explorer,
    deployed: isDeployed(),
    inferenceTransports: await availableTransports(),
  }),

  "/api/deployment": () => {
    if (!isDeployed()) throw new HttpError(404, `no deployment for chain ${CHAIN_ID}`);

    // Public agent addresses so the dashboard can label on-chain actors with the
    // methodology each one runs. Private keys never leave the operator's .env.
    const agentAddresses: Record<string, string> = {};
    for (const id of AGENT_IDS) {
      try {
        agentAddresses[id] = agentAddress(id);
      } catch {
        // An agent whose key is not configured on this host simply goes unlabelled.
      }
    }

    return {
      ...loadDeployment(),
      agentAddresses,
      explorer: network().explorer,
      symbol: network().symbol,
    };
  },

  /** The asset being valued, plus each agent's declared methodology. */
  "/api/asset": () => ({
    property: PROPERTY,
    comparableSales: COMPARABLE_SALES,
    sharesOutstanding: SHARES_OUTSTANDING,
    methodologies: Object.values(METHODOLOGIES).map((m) => ({
      id: m.id,
      name: m.name,
      discipline: m.discipline,
      metadataURI: m.metadataURI,
      usesLiveMarketData: m.needsTreasury,
    })),
  }),

  /** Recent rounds with their submissions, newest first. */
  "/api/rounds": (url) => {
    const limit = Number(url.searchParams.get("limit") ?? 25);
    return recentRounds(CHAIN_ID, limit).map((r) => ({
      ...r,
      submissions: submissionsForRound(CHAIN_ID, r.roundId).map(stripPayload),
    }));
  },

  "/api/submissions": (url) => {
    const limit = Number(url.searchParams.get("limit") ?? 200);
    return allSubmissions(CHAIN_ID, limit).map(stripPayload);
  },

  /**
   * The full reasoning behind one submission, with its hash independently recomputed.
   * `verified` being true means the stored document really is the one the agent hashed.
   */
  "/api/provenance": (url) => {
    const sourceHash = url.searchParams.get("hash");
    if (!sourceHash) throw new HttpError(400, "missing ?hash=");

    const record = submissionByHash(sourceHash);
    if (!record) throw new HttpError(404, `no stored provenance for ${sourceHash}`);

    const recomputed = keccak256(toHex(record.payload));
    return {
      sourceHash,
      recomputedHash: recomputed,
      verified: recomputed.toLowerCase() === sourceHash.toLowerCase(),
      roundId: record.roundId,
      agentId: record.agentId,
      agentAddress: record.agentAddress,
      methodology: record.methodology,
      model: record.llmModel,
      transport: record.llmTransport,
      priceWei: record.priceWei,
      priceUsd: record.priceUsd,
      reasoning: record.reasoning,
      payload: JSON.parse(record.payload),
      commitTx: record.commitTx,
      revealTx: record.revealTx,
      createdAt: record.createdAt,
    };
  },
};

/**
 * Node runs these files by stripping types, not compiling them, so TypeScript
 * parameter properties are unavailable — the field is assigned explicitly.
 */
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Payload is large; list endpoints return everything except the raw document. */
function stripPayload<T extends {payload?: string}>(row: T): Omit<T, "payload"> {
  const {payload: _omit, ...rest} = row;
  return rest;
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", `http://localhost:${API_PORT}`);

  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "content-type");
  if (req.method === "OPTIONS") return void res.writeHead(204).end();

  const handler = routes[url.pathname];
  if (!handler) {
    return void res
      .writeHead(404, {"content-type": "application/json"})
      .end(JSON.stringify({error: "not found", routes: Object.keys(routes)}));
  }

  try {
    const body = await handler(url);
    res.writeHead(200, {"content-type": "application/json"}).end(JSON.stringify(body, bigintSafe));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    res
      .writeHead(status, {"content-type": "application/json"})
      .end(JSON.stringify({error: err instanceof Error ? err.message : String(err)}));
  }
});

function bigintSafe(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}

server.listen(API_PORT, () => {
  console.log(`SwarmNAV provenance API on http://localhost:${API_PORT}`);
  console.log(`  chain ${CHAIN_ID} (${network().name})`);
  for (const route of Object.keys(routes)) console.log(`  ${route}`);
});
