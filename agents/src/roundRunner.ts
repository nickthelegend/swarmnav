/**
 * Runs one round at a time and fans its progress out to subscribers.
 *
 * A round takes a couple of minutes — four real inference calls, ten transactions and a
 * commit window — so the dashboard cannot simply await it. This holds the in-flight
 * round, replays everything that has happened so far to a client that connects late,
 * and pushes each new step as it lands.
 *
 * Single-flight on purpose: the contract already rejects a second concurrent round for
 * the same asset, and letting the UI fire two would just produce a confusing revert.
 */
import {runRound, type RoundEvent} from "./orchestrator.ts";
import type {AgentId} from "./config.ts";
import type {AssetKey} from "./data/assets.ts";

export interface RunRecord {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "done" | "failed";
  rogueAgents: AgentId[];
  assetKey?: AssetKey;
  events: RoundEvent[];
  error?: string;
}

type Subscriber = (e: RoundEvent) => void;

let current: RunRecord | null = null;
let last: RunRecord | null = null;
const subscribers = new Set<Subscriber>();

/** Monotonic id — no randomness, so a resumed log reads in order. */
let seq = 0;
function nextRunId(): string {
  seq += 1;
  return `run-${Date.now().toString(36)}-${seq}`;
}

export function activeRun(): RunRecord | null {
  return current;
}

export function lastRun(): RunRecord | null {
  return current ?? last;
}

export function subscribe(fn: Subscriber): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function publish(e: RoundEvent): void {
  current?.events.push(e);
  for (const fn of subscribers) {
    try {
      fn(e);
    } catch {
      // A broken client connection must not take down the round.
    }
  }
}

export class RoundAlreadyRunning extends Error {
  runId: string;
  constructor(runId: string) {
    super(`a round is already running (${runId})`);
    this.runId = runId;
  }
}

/**
 * Starts a round in the background and returns immediately with its id.
 * Progress arrives via `subscribe`; the full transcript stays on the record.
 */
export function startRound(opts: {rogueAgents?: AgentId[]; assetKey?: AssetKey} = {}): RunRecord {
  if (current) throw new RoundAlreadyRunning(current.runId);

  const record: RunRecord = {
    runId: nextRunId(),
    startedAt: new Date().toISOString(),
    status: "running",
    rogueAgents: opts.rogueAgents ?? [],
    assetKey: opts.assetKey,
    events: [],
  };
  current = record;

  void runRound({rogueAgents: opts.rogueAgents, assetKey: opts.assetKey, onEvent: publish})
    .then(() => {
      record.status = "done";
    })
    .catch((err: unknown) => {
      record.status = "failed";
      record.error = err instanceof Error ? err.message : String(err);
      publish({kind: "failed", error: record.error});
    })
    .finally(() => {
      record.finishedAt = new Date().toISOString();
      last = record;
      current = null;
    });

  return record;
}
