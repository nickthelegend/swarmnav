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

import {
  AGENT_IDS,
  API_PORT,
  CHAIN_ID,
  agentAddress,
  isDeployed,
  loadDeployment,
  network,
  type AgentId,
} from "./config.ts";
import {RoundAlreadyRunning, activeRun, lastRun, startRound, subscribe} from "./roundRunner.ts";
import {keeperState, startKeeper} from "./keeper.ts";
import {allSubmissions, recentRounds, submissionByHash, submissionsForRound} from "./db.ts";
import {COMPARABLE_SALES, PROPERTY, SHARES_OUTSTANDING} from "./data/property.ts";
import {METHODOLOGIES} from "./methodologies.ts";
import {availableTransports} from "./llm.ts";

const routes: Record<string, (url: URL) => unknown | Promise<unknown>> = {
  "/api/health": async () => {
    const run = lastRun();
    return {
      ok: true,
      chainId: CHAIN_ID,
      network: network().name,
      explorer: network().explorer,
      symbol: network().symbol,
      rpc: network().rpc,
      deployed: isDeployed(),
      inferenceTransports: await availableTransports(),
      canRunRounds: (await availableTransports()).length > 0 && isDeployed(),
      keeper: keeperState(),
      round: run
        ? {runId: run.runId, status: run.status, startedAt: run.startedAt, rogueAgents: run.rogueAgents}
        : null,
    };
  },

  /** Whether the price is maintaining itself, and when the next round is due. */
  "/api/keeper": () => keeperState(),

  /** Full transcript of the most recent run, for a client that arrives late. */
  "/api/round/status": () => {
    const run = lastRun();
    if (!run) return {running: false, run: null};
    return {running: run.status === "running", run};
  },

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
      stakeSymbol: "SWARM",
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
    const deployment = loadDeployment().consensusRound;
    return recentRounds(CHAIN_ID, deployment, limit).map((r) => ({
      ...r,
      submissions: submissionsForRound(CHAIN_ID, deployment, r.roundId).map(stripPayload),
    }));
  },

  "/api/submissions": (url) => {
    const limit = Number(url.searchParams.get("limit") ?? 200);
    return allSubmissions(CHAIN_ID, loadDeployment().consensusRound, limit).map(stripPayload);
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

/**
 * Origin policy. Defaults to open because this runs on the operator's own machine beside
 * the dashboard; SWARMNAV_ALLOWED_ORIGIN locks it down when it does not.
 */
const ALLOWED_ORIGIN = process.env.SWARMNAV_ALLOWED_ORIGIN ?? "*";

/** Held so a stop request can reach the loop the start request created. */
let keeperHandle: {stop: () => void; done: Promise<void>} | null = null;

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", `http://localhost:${API_PORT}`);

  res.setHeader("access-control-allow-origin", ALLOWED_ORIGIN);
  res.setHeader("access-control-allow-headers", "content-type");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return void res.writeHead(204).end();

  // ---- start a round -------------------------------------------------------
  if (url.pathname === "/api/round/run" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;

    let rogueAgents: AgentId[] = [];
    if (body.trim()) {
      try {
        const parsed = JSON.parse(body) as {rogueAgents?: string[]};
        rogueAgents = (parsed.rogueAgents ?? []).map((a) => a.trim()).filter(Boolean) as AgentId[];
      } catch {
        return void json(res, 400, {error: "body must be JSON"});
      }
      const unknown = rogueAgents.filter((a) => !AGENT_IDS.includes(a));
      if (unknown.length > 0) {
        return void json(res, 400, {error: `unknown agent(s): ${unknown.join(", ")}`, known: AGENT_IDS});
      }
    }

    if (!isDeployed()) return void json(res, 409, {error: `no deployment for chain ${CHAIN_ID}`});
    if ((await availableTransports()).length === 0) {
      return void json(res, 409, {
        error:
          "No inference transport available. SwarmNAV performs real model inference and will not " +
          "fabricate a valuation. Set ANTHROPIC_API_KEY, or sign in to the Claude CLI.",
      });
    }

    try {
      const run = startRound({rogueAgents});
      return void json(res, 202, {runId: run.runId, rogueAgents: run.rogueAgents});
    } catch (err) {
      if (err instanceof RoundAlreadyRunning) {
        return void json(res, 409, {error: err.message, runId: err.runId});
      }
      return void json(res, 500, {error: err instanceof Error ? err.message : String(err)});
    }
  }

  // ---- keeper --------------------------------------------------------------
  if (url.pathname === "/api/keeper/start" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;

    let intervalSeconds = 600;
    let rogueAgents: AgentId[] = [];
    if (body.trim()) {
      try {
        const parsed = JSON.parse(body) as {intervalSeconds?: number; rogueAgents?: string[]};
        if (parsed.intervalSeconds != null) intervalSeconds = Number(parsed.intervalSeconds);
        rogueAgents = (parsed.rogueAgents ?? []) as AgentId[];
      } catch {
        return void json(res, 400, {error: "body must be JSON"});
      }
    }
    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
      return void json(res, 400, {error: "intervalSeconds must be a positive number"});
    }
    const unknown = rogueAgents.filter((a) => !AGENT_IDS.includes(a));
    if (unknown.length > 0) return void json(res, 400, {error: `unknown agent(s): ${unknown.join(", ")}`});

    if (!isDeployed()) return void json(res, 409, {error: `no deployment for chain ${CHAIN_ID}`});
    if ((await availableTransports()).length === 0) {
      return void json(res, 409, {
        error:
          "No inference transport available. SwarmNAV performs real model inference and will not " +
          "fabricate a valuation. Set ANTHROPIC_API_KEY, or sign in to the Claude CLI.",
      });
    }

    try {
      keeperHandle = startKeeper({intervalSeconds, rogueAgents});
      return void json(res, 202, keeperState());
    } catch (err) {
      return void json(res, 409, {error: err instanceof Error ? err.message : String(err)});
    }
  }

  if (url.pathname === "/api/keeper/stop" && req.method === "POST") {
    if (!keeperHandle) return void json(res, 409, {error: "keeper is not running"});
    keeperHandle.stop();
    return void json(res, 202, keeperState());
  }

  // ---- live progress -------------------------------------------------------
  if (url.pathname === "/api/round/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    const send = (event: unknown) => res.write(`data: ${JSON.stringify(event, bigintSafe)}\n\n`);

    // Replay what already happened so a late subscriber sees the whole round.
    const run = lastRun();
    if (run) {
      send({kind: "replay", runId: run.runId, status: run.status, count: run.events.length});
      for (const e of run.events) send(e);
    }

    const unsubscribe = subscribe(send);
    // Comment frames keep proxies and browsers from closing an idle stream.
    const beat = setInterval(() => res.write(": beat\n\n"), 15_000);

    req.on("close", () => {
      clearInterval(beat);
      unsubscribe();
      res.end();
    });
    return;
  }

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

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {"content-type": "application/json"}).end(JSON.stringify(body, bigintSafe));
}

server.listen(API_PORT, () => {
  console.log(`SwarmNAV API on http://localhost:${API_PORT}`);
  console.log(`  chain ${CHAIN_ID} (${network().name})`);
  for (const route of Object.keys(routes)) console.log(`  GET  ${route}`);
  console.log(`  POST /api/round/run`);
  console.log(`  POST /api/keeper/start   {intervalSeconds, rogueAgents}`);
  console.log(`  POST /api/keeper/stop`);
  console.log(`  GET  /api/round/stream   (server-sent events)`);
});

// Finish in-flight responses rather than dropping them on the floor.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`\n${signal} — closing`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
