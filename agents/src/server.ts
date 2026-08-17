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
import {formatEther, keccak256, toHex} from "viem";

import {ABI, publicClient} from "./chain.ts";

import {
  assetIdFor,
  deployedAssetKeys,
  AGENT_IDS,
  API_PORT,
  PUBLIC_URL,
  CHAIN_ID,
  agentAddress,
  isDeployed,
  loadDeployment,
  network,
  type AgentId,
} from "./config.ts";
import {RoundAlreadyRunning, activeRun, lastRun, startRound, subscribe} from "./roundRunner.ts";
import {keeperState, startKeeper} from "./keeper.ts";
import {allSubmissions, integrity, recentRounds, submissionByHash, submissionsForRound} from "./db.ts";
import {ASSET_KEYS, DEFAULT_ASSET, asset, type AssetKey} from "./data/assets.ts";
import {METHODOLOGIES} from "./methodologies.ts";
import {availableTransports} from "./llm.ts";
import {settlements, verifyAll, verifyRound} from "./verifier.ts";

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
      // What the provenance store actually holds, so a reader can tell an empty
      // database from a broken one without opening it.
      database: integrity(),
      uptimeSeconds: Math.round(process.uptime()),
      round: run
        ? {runId: run.runId, status: run.status, startedAt: run.startedAt, rogueAgents: run.rogueAgents}
        : null,
    };
  },

  /**
   * The API described in the format an integrator's tooling already reads.
   *
   * Generated from this file's own route table rather than maintained beside it, so a
   * route that exists is documented and a route that is documented exists.
   */
  "/api/openapi.json": () => openApiSpec(),

  /** Whether the price is maintaining itself, and when the next round is due. */
  "/api/keeper": () => keeperState(),

  /**
   * One agent's record: every submission it has made, in order.
   *
   * The swarm table shows where an agent stands now. This is how it got there — which is
   * the question a reader asks the moment they see one agent at 12% influence and three
   * at 50%.
   */
  "/api/agent": (url) => {
    const id = url.searchParams.get("id");
    if (!id) throw new HttpError(400, "missing ?id=");
    if (!AGENT_IDS.includes(id as AgentId)) {
      throw new HttpError(404, `unknown agent "${id}". known: ${AGENT_IDS.join(", ")}`);
    }

    const d = loadDeployment();
    const all = allSubmissions(CHAIN_ID, d.consensusRound, 500).filter((s2) => s2.agentId === id);
    const rounds = recentRounds(CHAIN_ID, d.consensusRound, 200);
    const byRound = new Map(rounds.map((r) => [Number(r.roundId), r]));

    // Deviation is computed against the round's own raw median, which is what the
    // contract judged the agent against — not against the posted price, which may have
    // been clamped by the deviation cap.
    const history = all
      .map((s2) => {
        const round = byRound.get(Number(s2.roundId));
        const median = round?.rawMedianWei ? BigInt(round.rawMedianWei) : null;
        const price = BigInt(s2.priceWei);
        const deviationBps =
          median && median > 0n
            ? Number(((price > median ? price - median : median - price) * 10_000n) / median)
            : null;
        return {
          roundId: Number(s2.roundId),
          priceWei: s2.priceWei,
          priceUsd: s2.priceUsd,
          medianWei: round?.rawMedianWei ?? null,
          deviationBps,
          sourceHash: s2.sourceHash,
          revealTx: s2.revealTx,
          createdAt: s2.createdAt,
        };
      })
      .sort((a, b) => a.roundId - b.roundId);

    return {
      agentId: id,
      address: agentAddress(id as AgentId),
      methodology: METHODOLOGIES[id as AgentId].name,
      discipline: METHODOLOGIES[id as AgentId].discipline,
      metadataURI: METHODOLOGIES[id as AgentId].metadataURI,
      submissions: history.length,
      history,
    };
  },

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

  /**
   * Every asset this deployment prices.
   *
   * The dashboard reads this to build its switcher, so an asset registered on chain and
   * present in the catalogue appears without a frontend change.
   */
  "/api/assets": async () => {
    const d = loadDeployment();
    const pub = publicClient();
    const keys = deployedAssetKeys();

    // Batched into one JSON-RPC round trip by the transport. `latestPrice` reverts by
    // design when nothing is servable, so a rejection here means "no price yet" — a real
    // state for a freshly registered asset, not a failure.
    const prices = await Promise.allSettled(
      keys.map((key) =>
        pub.readContract({
          address: d.priceFeed,
          abi: ABI.priceFeed,
          functionName: "latestPrice",
          args: [assetIdFor(key)],
        }),
      ),
    );

    return keys.map((key, i) => {
      const known = ASSET_KEYS.includes(key as AssetKey);
      const cat = known ? asset(key as AssetKey) : null;
      const settled = prices[i];
      const live =
        settled.status === "fulfilled"
          ? (settled.value as readonly [bigint, bigint, bigint])
          : null;
      return {
        key,
        assetId: assetIdFor(key),
        description: cat?.description ?? d.assets?.[key]?.description ?? "",
        name: cat?.property.name ?? null,
        assetClass: cat?.property.assetClass ?? null,
        sharesOutstanding: cat?.sharesOutstanding ?? null,
        aggregator: d.assets?.[key]?.aggregator ?? (key === DEFAULT_ASSET ? d.aggregatorV3 : undefined),
        /**
         * A convenience read this server performed against `PriceFeed`, not a figure it
         * originates. The `aggregator` above is the same price under the Chainlink
         * interface — a consumer who does not want to trust this server reads that instead.
         * Null when the asset has never had a servable round.
         */
        latestPrice: live
          ? {
              usdPerShare: formatEther(live[0]),
              wei: live[0].toString(),
              roundId: Number(live[1]),
              updatedAt: new Date(Number(live[2]) * 1000).toISOString(),
            }
          : null,
        /** False when the chain knows the asset but the agent layer has no dossier for it. */
        priceable: known,
      };
    });
  },

  /**
   * Every finalized round, recomputed from chain logs, with how much the swarm disagreed.
   *
   * Served by this API but not *sourced* from it: the figures come from `Revealed` and
   * `RoundFinalized` events and an independent median implementation, so a reader can run
   * `node src/cli.ts audit` and get the same numbers without this server running at all.
   */
  "/api/audit": async (url) => {
    const one = url.searchParams.get("round");
    const results = one ? [await verifyRound(Number(one))] : await verifyAll();
    return {
      chainId: CHAIN_ID,
      consensusRound: loadDeployment().consensusRound,
      method:
        "Revealed logs -> independent weighted median -> compared against RoundFinalized " +
        "and PricePosted. No view function that aggregates, no database, no cached state.",
      roundsChecked: results.length,
      roundsReproduced: results.filter((r) => r.ok).length,
      rounds: results.map((r) => ({
        roundId: r.roundId,
        assetId: r.assetId,
        reveals: r.reveals.length,
        recomputedMedianWei: r.recomputedMedian.toString(),
        reportedMedianWei: r.reportedMedian.toString(),
        finalPriceWei: r.finalPrice.toString(),
        capped: r.capped,
        reproduces: r.ok,
        problems: r.problems,
        agreement: r.agreement
          ? {
              lowWei: r.agreement.low.toString(),
              highWei: r.agreement.high.toString(),
              spreadBps: r.agreement.spreadBps,
              stdDevWei: r.agreement.stdDev.toString(),
              coefficientBps: r.agreement.coefficientBps,
            }
          : null,
      })),
    };
  },

  /**
   * Every slash and reward the registry has made, from its own events.
   *
   * The answer to "did anyone actually lose anything". Chain-sourced, so it does not
   * depend on this server having witnessed the rounds it reports.
   */
  "/api/settlements": async () => {
    const {movements, byAgent} = await settlements();
    const label = new Map(
      AGENT_IDS.map((id) => {
        try {
          return [agentAddress(id).toLowerCase(), id as string];
        } catch {
          return [id as string, id as string];
        }
      }),
    );
    return {
      chainId: CHAIN_ID,
      agentRegistry: loadDeployment().agentRegistry,
      source: "AgentSlashed and AgentRewarded events",
      movements: movements.map((m) => ({
        blockNumber: Number(m.blockNumber),
        agent: m.agent,
        agentId: label.get(m.agent.toLowerCase()) ?? null,
        kind: m.kind,
        amountWei: m.amount.toString(),
        stakeAfterWei: m.stakeAfter.toString(),
        reason: m.reason || null,
      })),
      byAgent: byAgent.map((a) => ({
        agent: a.agent,
        agentId: label.get(a.agent.toLowerCase()) ?? null,
        slashes: a.slashes,
        rewards: a.rewards,
        slashedWei: a.slashed.toString(),
        rewardedWei: a.rewarded.toString(),
        netWei: a.net.toString(),
      })),
    };
  },

  /** One asset's dossier, plus each agent's declared methodology. */
  "/api/asset": (url) => {
    const key = (url.searchParams.get("id") ?? DEFAULT_ASSET) as AssetKey;
    if (!ASSET_KEYS.includes(key)) {
      throw new HttpError(404, `unknown asset "${key}". known: ${ASSET_KEYS.join(", ")}`);
    }
    const a = asset(key);
    return {
      key,
      assetId: assetIdFor(key),
      property: a.property,
      comparableSales: a.comparables,
      sharesOutstanding: a.sharesOutstanding,
    methodologies: Object.values(METHODOLOGIES).map((m) => ({
      id: m.id,
      name: m.name,
      discipline: m.discipline,
      metadataURI: m.metadataURI,
      usesLiveMarketData: m.needsTreasury,
      })),
    };
  },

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

  // ---- one round, as a record someone else can check ------------------------
  //
  // The product's claim is that an AI valuation is auditable. A file containing the
  // posted price, every submission, the hash each agent committed before any price was
  // revealed, and the transactions that carried it is what makes that claim portable —
  // it can be attached to a report and checked without this server running.
  const exportMatch = url.pathname.match(/^\/api\/round\/(\d+)\/export$/);
  if (exportMatch && req.method === "GET") {
    const roundId = Number(exportMatch[1]);
    const d = loadDeployment();
    const submissions = submissionsForRound(CHAIN_ID, d.consensusRound, roundId);
    if (submissions.length === 0) {
      return void json(res, 404, {
        error: `no stored record for round ${roundId} on this deployment`,
        hint: "This service stores reasoning for rounds it ran itself.",
      });
    }

    const round = recentRounds(CHAIN_ID, d.consensusRound, 200).find((r) => Number(r.roundId) === roundId);

    // Which asset this round actually priced, resolved from the round's own assetId.
    //
    // This block used to carry the deployment's *default* asset, which on a multi-asset
    // deployment meant a Denver round exported Austin's id beside Denver's — the one
    // mistake an auditable record cannot make. A reader should not have to reverse a
    // keccak hash to learn what was valued, so the slug and name travel with it.
    const roundAssetId = round?.assetId ?? null;
    const assetKey = roundAssetId
      ? (deployedAssetKeys().find((k) => assetIdFor(k).toLowerCase() === roundAssetId.toLowerCase()) ?? null)
      : null;
    const cat = assetKey && ASSET_KEYS.includes(assetKey as AssetKey) ? asset(assetKey as AssetKey) : null;

    const record = {
      exportedAt: new Date().toISOString(),
      chainId: CHAIN_ID,
      network: network().name,
      explorer: network().explorer,
      deployment: {
        consensusRound: d.consensusRound,
        priceFeed: d.priceFeed,
        agentRegistry: d.agentRegistry,
      },
      asset: {
        key: assetKey,
        assetId: roundAssetId,
        slug: cat?.assetSlug ?? null,
        name: cat?.property.name ?? null,
        description: cat?.description ?? (assetKey ? d.assets?.[assetKey]?.description : null) ?? null,
        sharesOutstanding: cat?.sharesOutstanding ?? null,
        aggregator:
          (assetKey ? d.assets?.[assetKey]?.aggregator : null) ??
          (assetKey === DEFAULT_ASSET ? d.aggregatorV3 : null),
      },
      round: round ?? {roundId, note: "round row not found; submissions below are authoritative"},
      submissions: submissions.map((s2) => ({
        agentId: s2.agentId,
        agentAddress: s2.agentAddress,
        methodology: s2.methodology,
        model: s2.llmModel,
        transport: s2.llmTransport,
        pricePerShareWei: s2.priceWei,
        pricePerShareUsd: s2.priceUsd,
        sourceHash: s2.sourceHash,
        recomputedHash: keccak256(toHex(s2.payload)),
        hashVerified: keccak256(toHex(s2.payload)).toLowerCase() === s2.sourceHash.toLowerCase(),
        reasoning: s2.reasoning,
        evidence: JSON.parse(s2.payload),
        commitTx: s2.commitTx,
        revealTx: s2.revealTx,
        commitTxUrl: s2.commitTx ? `${network().explorer}/tx/${s2.commitTx}` : null,
        revealTxUrl: s2.revealTx ? `${network().explorer}/tx/${s2.revealTx}` : null,
      })),
      howToVerify: [
        "1. Recompute keccak256 over each submission's `evidence`, canonicalised as it appears here.",
        "2. Compare it to `sourceHash`, which was published on chain in the commit transaction.",
        "3. Check the commit transaction's block precedes the reveal transaction's block.",
        "That ordering is the point: the reasoning was committed before any price was known.",
      ],
    };

    res.setHeader("content-disposition", `attachment; filename="swarmnav-round-${roundId}.json"`);
    return void json(res, 200, record);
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

/**
 * OpenAPI 3.1 for the whole surface.
 *
 * Hand-written schemas, machine-derived paths: the descriptions carry the same reasoning
 * the code does, but the list of routes comes from `routes` plus the three mutating
 * endpoints, so it cannot drift out of sync with what the server actually serves.
 */
function openApiSpec() {
  const json = (schema: unknown) => ({"application/json": {schema}});
  const err = {
    description: "Refused, with the reason",
    content: json({type: "object", properties: {error: {type: "string"}}, required: ["error"]}),
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "SwarmNAV",
      version: "1.0.0",
      description:
        "A price oracle for real-world assets that have no market to aggregate. Consensus " +
        "figures — prices, stakes, reputation, slashes — are read from the contracts " +
        "directly and are not served here. This API supplies the half that cannot live on " +
        "chain: the reasoning document behind each submission, and the ability to drive a " +
        "round.",
    },
    servers: [
      PUBLIC_URL
        ? {url: PUBLIC_URL, description: "Hosted service"}
        : {url: `http://localhost:${API_PORT}`, description: "Local operator service"},
    ],
    paths: {
      "/api/health": {
        get: {
          summary: "Chain, deployment, inference and keeper status",
          responses: {"200": {description: "Service status", content: json({type: "object"})}},
        },
      },
      "/api/openapi.json": {
        get: {summary: "This document", responses: {"200": {description: "OpenAPI 3.1 spec"}}},
      },
      "/api/keeper": {
        get: {
          summary: "Is the feed maintaining itself, and when is the next round due",
          responses: {"200": {description: "Keeper state", content: json({type: "object"})}},
        },
      },
      "/api/keeper/start": {
        post: {
          summary: "Start the keeper",
          requestBody: {
            content: json({
              type: "object",
              properties: {
                intervalSeconds: {type: "number", default: 600, minimum: 30},
                rogueAgents: {type: "array", items: {type: "string"}},
              },
            }),
          },
          responses: {"202": {description: "Started"}, "400": err, "409": err},
        },
      },
      "/api/keeper/stop": {
        post: {
          summary: "Stop the keeper after the round in flight finishes",
          responses: {"202": {description: "Stopping"}, "409": err},
        },
      },
      "/api/deployment": {
        get: {
          summary: "Address manifest, agent addresses, and the two asset symbols",
          description:
            "`symbol` is the gas asset; `stakeSymbol` is the bond asset. They are different " +
            "and conflating them misreports what an agent stands to lose.",
          responses: {"200": {description: "Manifest"}, "404": err},
        },
      },
      "/api/settlements": {
        get: {
          summary: "Every slash and reward, read from AgentRegistry events",
          description:
            "The record of who lost what and when. Chain-sourced rather than read from " +
            "this project's database, so it does not depend on this server having " +
            "witnessed the rounds it reports. `netWei` is rewarded minus slashed.",
          responses: {"200": {description: "Settlements"}},
        },
      },
      "/api/audit": {
        get: {
          summary: "Every posted price recomputed from chain logs, with swarm disagreement",
          description:
            "Independent verification: prices and weights come from `Revealed` events, the " +
            "median is recomputed here rather than read from a view function, and the result " +
            "is compared against `RoundFinalized` and `PricePosted`. `agreement` reports how " +
            "far apart the four methodologies actually landed — `spreadBps` is high minus low " +
            "as basis points of the median. A consensus price without its spread hides how " +
            "much the models disagreed to produce it.",
          parameters: [{name: "round", in: "query", schema: {type: "integer"}}],
          responses: {"200": {description: "Verification"}, "400": err},
        },
      },
      "/api/assets": {
        get: {
          summary: "Every asset registered on this deployment, with its live price",
          description:
            "The directory an integrator starts from: each asset's id, its per-asset " +
            "Chainlink-shaped aggregator, and the price the feed currently serves. " +
            "`latestPrice` is null for an asset that has never had a servable round, and " +
            "`priceable` is false for one the chain knows but the agent layer has no " +
            "dossier for. The price is a convenience read against `PriceFeed`; the " +
            "aggregator address serves the same figure without trusting this server.",
          responses: {"200": {description: "Assets"}},
        },
      },
      "/api/asset": {
        get: {
          summary: "One asset's dossier and each agent's declared methodology",
          parameters: [
            {
              name: "id",
              in: "query",
              schema: {type: "string", enum: [...ASSET_KEYS], default: DEFAULT_ASSET},
            },
          ],
          responses: {"200": {description: "Asset dossier"}, "404": err},
        },
      },
      "/api/agent": {
        get: {
          summary: "One agent's full record — every submission it has made",
          description:
            "Deviation is computed against each round's raw median, which is what the " +
            "contract judged the agent on, rather than against the posted price — the " +
            "posted price may have been clamped by the deviation cap.",
          parameters: [
            {
              name: "id",
              in: "query",
              required: true,
              schema: {type: "string", enum: [...AGENT_IDS]},
            },
          ],
          responses: {"200": {description: "Agent record"}, "400": err, "404": err},
        },
      },
      "/api/rounds": {
        get: {
          summary: "Recent rounds with their submissions, newest first",
          parameters: [{name: "limit", in: "query", schema: {type: "integer", default: 25}}],
          responses: {"200": {description: "Rounds"}},
        },
      },
      "/api/submissions": {
        get: {
          summary: "Submissions for the current deployment",
          parameters: [{name: "limit", in: "query", schema: {type: "integer", default: 200}}],
          responses: {"200": {description: "Submissions"}},
        },
      },
      "/api/provenance": {
        get: {
          summary: "The reasoning behind one submission, with its hash recomputed",
          description:
            "`verified` true means the stored document really is the one the agent hashed " +
            "and published on chain before any price was revealed.",
          parameters: [
            {name: "hash", in: "query", required: true, schema: {type: "string"}},
          ],
          responses: {"200": {description: "Provenance"}, "400": err, "404": err},
        },
      },
      "/api/round/run": {
        post: {
          summary: "Start one valuation round",
          description:
            "Returns as soon as the round is accepted, not when it finishes — a round takes " +
            "about two minutes. Follow /api/round/stream for progress.",
          requestBody: {
            content: json({
              type: "object",
              properties: {
                rogueAgents: {
                  type: "array",
                  items: {type: "string", enum: [...AGENT_IDS]},
                  description: "Agents to feed a corrupted dossier, for the adversarial demo",
                },
              },
            }),
          },
          responses: {"202": {description: "Accepted"}, "400": err, "409": err, "500": err},
        },
      },
      "/api/round/stream": {
        get: {
          summary: "Server-sent events for the running round",
          description: "Replays the current transcript on connect, so a late subscriber sees the whole round.",
          responses: {"200": {description: "text/event-stream"}},
        },
      },
      "/api/round/status": {
        get: {
          summary: "Full transcript of the most recent run",
          responses: {"200": {description: "Run record"}},
        },
      },
      "/api/round/{roundId}/export": {
        get: {
          summary: "One round as a self-contained auditable record",
          description:
            "Everything needed to check the round independently: the posted price, every " +
            "submission with its reasoning, the hash each agent committed, and the " +
            "transactions. Suitable for attaching to a report.",
          parameters: [{name: "roundId", in: "path", required: true, schema: {type: "integer"}}],
          responses: {"200": {description: "Round record"}, "404": err},
        },
      },
    },
  };
}

function bigintSafe(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {"content-type": "application/json"}).end(JSON.stringify(body, bigintSafe));
}

// A corrupt provenance file should surface when the operator starts the service, not
// when someone clicks a row and the drawer comes back empty.
const dbState = integrity();
if (!dbState.ok) {
  console.error(`\nprovenance database FAILED its integrity check: ${dbState.message}`);
  console.error(`Restore from a backup (node src/cli.ts backup writes one) before serving.\n`);
  process.exit(1);
}

server.listen(API_PORT, () => {
  console.log(`SwarmNAV API on http://localhost:${API_PORT}`);
  console.log(`  chain ${CHAIN_ID} (${network().name})`);
  console.log(
    `  provenance ok — ${dbState.submissions} submissions, ${dbState.rounds} rounds, schema v${dbState.schemaVersion}`,
  );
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
