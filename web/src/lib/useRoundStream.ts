/**
 * Subscribes to a live valuation round.
 *
 * A round is the product: four models reason independently, seal their answers, reveal
 * them, and the chain slashes whoever was wrong. That takes about two minutes, and the
 * whole point is lost if a viewer sees only a spinner and then a finished number. This
 * turns the server's event stream into the state the dashboard renders as it happens.
 */
import {useCallback, useEffect, useRef, useState} from "react";

const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8787";

export type Phase = "register" | "research" | "open" | "commit" | "reveal" | "finalize";

export const PHASE_ORDER: Phase[] = ["research", "open", "commit", "reveal", "finalize"];

export const PHASE_LABEL: Record<Phase, string> = {
  register: "Bonding",
  research: "Inference",
  open: "Round open",
  commit: "Commit",
  reveal: "Reveal",
  finalize: "Settle",
};

export interface AgentProgress {
  state: "researching" | "valued" | "committed" | "revealed";
  valuationUsd?: number;
  pricePerShareWei?: string;
  rogue?: boolean;
  tx?: string;
  ms?: number;
}

export interface LogLine {
  id: number;
  level: "info" | "ok" | "warn" | "error";
  message: string;
  at: number;
}

export interface RoundStream {
  running: boolean;
  runId: string | null;
  phase: Phase | null;
  agents: Record<string, AgentProgress>;
  countdown: number | null;
  roundId: string | null;
  log: LogLine[];
  outcome: unknown | null;
  error: string | null;
  connected: boolean;
  /** Starts a round. Resolves once the server accepts it, not when it finishes. */
  start: (rogueAgents?: string[]) => Promise<void>;
  starting: boolean;
  startError: string | null;
  clearStartError: () => void;
}

interface ServerEvent {
  kind: string;
  [k: string]: unknown;
}

export function useRoundStream(): RoundStream {
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [agents, setAgents] = useState<Record<string, AgentProgress>>({});
  const [countdown, setCountdown] = useState<number | null>(null);
  const [roundId, setRoundId] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [outcome, setOutcome] = useState<unknown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const logSeq = useRef(0);

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    // Back off on repeated failures so a stopped API server doesn't spin the tab.
    let delay = 1000;

    const connect = () => {
      if (closed) return;
      source = new EventSource(`${BASE}/api/round/stream`);

      source.onopen = () => {
        setConnected(true);
        delay = 1000;
      };

      source.onerror = () => {
        setConnected(false);
        source?.close();
        if (closed) return;
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15_000);
      };

      source.onmessage = (ev) => {
        let e: ServerEvent;
        try {
          e = JSON.parse(ev.data) as ServerEvent;
        } catch {
          return;
        }

        switch (e.kind) {
          case "replay": {
            // A fresh transcript is arriving — drop whatever we had so a reconnect
            // doesn't duplicate the log.
            setRunId(e.runId as string);
            setRunning(e.status === "running");
            setLog([]);
            setAgents({});
            setOutcome(null);
            setError(null);
            setPhase(null);
            setCountdown(null);
            // The id belongs to the round being replayed; carrying the previous one over
            // would label a running round with the number of the one before it.
            setRoundId(null);
            break;
          }
          case "phase":
            // Research is the first phase of a round, so its arrival is the signal that a
            // NEW round has begun — whichever client started it. Without this, a round
            // started from the CLI, the keeper, or another tab leaves the previous round's
            // per-agent prices on screen beside the words "running inference", which
            // attributes a real figure to the wrong round.
            if (e.phase === "research") {
              setAgents({});
              setRoundId(null);
              setOutcome(null);
              setError(null);
            }
            setPhase(e.phase as Phase);
            if (e.phase !== "commit") setCountdown(null);
            setRunning(true);
            break;
          case "log":
            setLog((prev) => {
              logSeq.current += 1;
              const next = [
                ...prev,
                {
                  id: logSeq.current,
                  level: e.level as LogLine["level"],
                  message: e.message as string,
                  at: Date.now(),
                },
              ];
              // Bounded: a long session should not grow the DOM without limit.
              return next.length > 120 ? next.slice(-120) : next;
            });
            break;
          case "agent":
            setAgents((prev) => ({
              ...prev,
              [e.agentId as string]: {
                ...prev[e.agentId as string],
                state: e.state as AgentProgress["state"],
                valuationUsd: (e.valuationUsd as number | undefined) ?? prev[e.agentId as string]?.valuationUsd,
                pricePerShareWei:
                  (e.pricePerShareWei as string | undefined) ?? prev[e.agentId as string]?.pricePerShareWei,
                rogue: (e.rogue as boolean | undefined) ?? prev[e.agentId as string]?.rogue,
                tx: (e.tx as string | undefined) ?? prev[e.agentId as string]?.tx,
                ms: (e.ms as number | undefined) ?? prev[e.agentId as string]?.ms,
              },
            }));
            break;
          case "round":
            setRoundId(e.roundId as string);
            break;
          case "countdown":
            setCountdown(e.secondsRemaining as number);
            break;
          case "done":
            setOutcome(e.outcome);
            setRunning(false);
            setPhase(null);
            setCountdown(null);
            break;
          case "failed":
            setError(e.error as string);
            setRunning(false);
            setPhase(null);
            setCountdown(null);
            break;
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      source?.close();
    };
  }, []);

  const start = useCallback(async (rogueAgents: string[] = []) => {
    setStarting(true);
    setStartError(null);
    try {
      const res = await fetch(`${BASE}/api/round/run`, {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({rogueAgents}),
      });
      const body = (await res.json()) as {runId?: string; error?: string};
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);

      setRunId(body.runId ?? null);
      setRunning(true);
      setOutcome(null);
      setError(null);
      setAgents({});
      setLog([]);
      // Not known until the round is opened on chain, a step that comes after inference.
      setRoundId(null);
    } catch (err) {
      setStartError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  }, []);

  return {
    running,
    runId,
    phase,
    agents,
    countdown,
    roundId,
    log,
    outcome,
    error,
    connected,
    start,
    starting,
    startError,
    clearStartError: useCallback(() => setStartError(null), []),
  };
}
