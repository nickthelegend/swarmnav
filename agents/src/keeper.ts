/**
 * The keeper: runs valuation rounds forever so the price stays current without a human.
 *
 * An oracle that only updates when someone presses a button is a demo. This is the process
 * that makes it a feed — it starts a round, waits out the interval, and starts another,
 * indefinitely.
 *
 * Three behaviours matter more than the loop itself:
 *
 * **It does not stampede a failing chain.** A round that fails backs off exponentially
 * rather than retrying immediately, because the usual cause is an RPC or an inference
 * transport that is down, and hammering either makes recovery slower.
 *
 * **It does not run a round it cannot pay for.** The round's own pre-flight refuses on
 * insufficient gas or bond, and the keeper treats that as a condition to wait out and
 * report rather than a crash — an operator who tops the wallets up should find the keeper
 * still alive and already recovering.
 *
 * **It reports.** Its state is on `keeperState()` so the dashboard can show when the next
 * round is due, and every transition is logged with a timestamp.
 */
import {startRound, activeRun, type RunRecord} from "./roundRunner.ts";
import {deployedAssetKeys, network, CHAIN_ID, type AgentId} from "./config.ts";
import {ASSET_KEYS, type AssetKey} from "./data/assets.ts";

export interface KeeperState {
  running: boolean;
  startedAt: string | null;
  intervalSeconds: number;
  /** The asset the next round will price. */
  nextAsset: string | null;
  assets: string[];
  roundsCompleted: number;
  roundsFailed: number;
  consecutiveFailures: number;
  /** Epoch ms of the next scheduled start, or null when a round is in flight. */
  nextRunAt: number | null;
  lastError: string | null;
  lastRunId: string | null;
  stopping: boolean;
}

const state: KeeperState = {
  running: false,
  startedAt: null,
  intervalSeconds: 0,
  nextAsset: null,
  assets: [],
  roundsCompleted: 0,
  roundsFailed: 0,
  consecutiveFailures: 0,
  nextRunAt: null,
  lastError: null,
  lastRunId: null,
  stopping: false,
};

export function keeperState(): KeeperState {
  return {...state};
}

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (msg: string) => console.log(`[${stamp()}] keeper  ${msg}`);

/** Resolves when the run finishes, whatever its outcome. */
function settled(record: RunRecord): Promise<RunRecord> {
  return new Promise((resolve) => {
    const poll = setInterval(() => {
      if (record.status !== "running") {
        clearInterval(poll);
        resolve(record);
      }
    }, 500);
  });
}

/** Interruptible sleep, so SIGINT during a long interval does not wait it out. */
function sleep(ms: number, signal: {stopped: boolean}): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (signal.stopped || Date.now() - started >= ms) {
        clearInterval(tick);
        resolve();
      }
    }, 250);
  });
}

export interface KeeperOptions {
  /** Seconds between the end of one round and the start of the next. */
  intervalSeconds: number;
  /** Stop after this many rounds. Omit to run indefinitely. */
  maxRounds?: number;
  /** Agents to feed a corrupted dossier, for a continuously adversarial demo. */
  rogueAgents?: AgentId[];
  /**
   * Assets to price, in rotation. Defaults to every asset this deployment knows.
   *
   * Rotating rather than running them in parallel: the contract rejects two concurrent
   * rounds for one asset, and running several assets at once would multiply the inference
   * cost of a tick without making any single feed fresher.
   */
  assets?: AssetKey[];
}

/**
 * Runs rounds until stopped.
 *
 * Returns a handle rather than blocking, so a caller can shut it down cleanly. The loop
 * itself is sequential on purpose: two concurrent rounds for one asset is a revert, and
 * the contract would reject the second anyway.
 */
export function startKeeper(opts: KeeperOptions): {stop: () => void; done: Promise<void>} {
  if (state.running) throw new Error("keeper is already running");

  const signal = {stopped: false};
  const interval = Math.max(opts.intervalSeconds, 30) * 1000;

  state.running = true;
  state.stopping = false;
  state.startedAt = new Date().toISOString();
  state.intervalSeconds = interval / 1000;

  // Only assets that are both registered on chain and present in the agent catalogue —
  // an asset the agents have no dossier for cannot be priced, and skipping it here is
  // better than failing a round every rotation.
  const rotation = (
    opts.assets ?? (deployedAssetKeys().filter((k) => ASSET_KEYS.includes(k as AssetKey)) as AssetKey[])
  ).filter((k): k is AssetKey => ASSET_KEYS.includes(k));
  if (rotation.length === 0) throw new Error("no priceable assets are registered on this deployment");
  state.assets = rotation;
  state.nextAsset = rotation[0];
  state.roundsCompleted = 0;
  state.roundsFailed = 0;
  state.consecutiveFailures = 0;
  state.lastError = null;

  log(`started on ${network().name} (chain ${CHAIN_ID}), interval ${interval / 1000}s`);
  log(rotation.length > 1 ? `rotating across ${rotation.length} assets: ${rotation.join(", ")}` : `asset: ${rotation[0]}`);
  if (opts.rogueAgents?.length) log(`adversarial mode: ${opts.rogueAgents.join(", ")} fed a corrupted dossier`);

  const done = (async () => {
    let completed = 0;

    while (!signal.stopped) {
      if (opts.maxRounds != null && completed >= opts.maxRounds) {
        log(`reached ${opts.maxRounds} rounds, stopping`);
        break;
      }

      // Something else may have started a round through the API. Wait it out rather than
      // colliding with it.
      const inFlight = activeRun();
      if (inFlight) {
        log(`a round is already running (${inFlight.runId}); waiting`);
        await settled(inFlight);
      }

      state.nextRunAt = null;
      let record: RunRecord | null = null;

      const assetKey = rotation[completed % rotation.length];
      state.nextAsset = assetKey;

      try {
        record = startRound({rogueAgents: opts.rogueAgents, assetKey});
        state.lastRunId = record.runId;
        log(`round started (${record.runId}) on ${assetKey}`);
        await settled(record);
      } catch (err) {
        // startRound throws only on a concurrent round; the round's own failures land on
        // the record instead.
        state.lastError = err instanceof Error ? err.message : String(err);
      }

      if (record?.status === "done") {
        completed += 1;
        state.roundsCompleted += 1;
        state.consecutiveFailures = 0;
        state.lastError = null;
        log(`round complete (${state.roundsCompleted} total)`);
      } else {
        state.roundsFailed += 1;
        state.consecutiveFailures += 1;
        state.lastError = record?.error ?? state.lastError ?? "unknown failure";
        log(`round FAILED: ${state.lastError}`);
      }

      if (signal.stopped) break;

      // Back off on repeated failure, up to ten minutes. The common causes — RPC down,
      // inference transport unavailable, wallets empty — are all made worse by retrying
      // hard, and all recover on their own or with one operator action.
      const backoff =
        state.consecutiveFailures > 0
          ? Math.min(interval * 2 ** Math.min(state.consecutiveFailures, 5), 10 * 60 * 1000)
          : interval;

      state.nextRunAt = Date.now() + backoff;
      state.nextAsset = rotation[completed % rotation.length];
      if (state.consecutiveFailures > 0) {
        log(`backing off ${Math.round(backoff / 1000)}s after ${state.consecutiveFailures} failure(s)`);
      } else {
        log(`next round in ${Math.round(backoff / 1000)}s`);
      }

      await sleep(backoff, signal);
    }

    state.running = false;
    state.stopping = false;
    state.nextRunAt = null;
    log(`stopped after ${state.roundsCompleted} completed, ${state.roundsFailed} failed`);
  })();

  return {
    stop: () => {
      signal.stopped = true;
      state.stopping = true;
      log("stop requested; finishing the current round first");
    },
    done,
  };
}
