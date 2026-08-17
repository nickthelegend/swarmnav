import {useCallback, useEffect, useRef, useState} from "react";

import {startKeeper, stopKeeper, type Health, type KeeperState} from "../lib/api";
import {Icon} from "./Icon";

/**
 * The keeper: whether this feed is maintaining itself, and when it next will.
 *
 * Without this the most important claim the project makes — that it is a feed rather than
 * a demo someone drives by hand — is only visible in curl output. A reader has to take it
 * on trust, which is the one thing this product refuses to ask for anywhere else.
 *
 * The countdown ticks locally between polls because a number that only moves every six
 * seconds reads as broken; it is re-anchored to the server's `nextRunAt` on every poll, so
 * it can drift for at most one interval and never diverges.
 */
export function Keeper({health, onRefresh}: {health: Health; onRefresh: () => void}) {
  const server = health.keeper;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const interval = useRef(600);

  // Local clock, so the countdown moves every second rather than every poll.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const act = useCallback(
    async (fn: () => Promise<KeeperState>) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        onRefresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [onRefresh],
  );

  if (!server) return null;

  const secondsToNext =
    server.nextRunAt != null ? Math.max(0, Math.round((server.nextRunAt - now) / 1000)) : null;
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

  // Repeated failure is the state an operator most needs to see, so it gets its own
  // treatment rather than being folded into "not running".
  const struggling = server.consecutiveFailures > 0;

  return (
    <section className="block">
      <div className="block-head">
        <h2>Keeper</h2>
        <span className="faint tiny">the feed maintaining itself</span>
        <div className="spacer" />
        <span className={`badge ${server.running ? (struggling ? "head" : "live") : ""}`}>
          {server.running && <span className="cell" />}
          {server.running ? (server.stopping ? "stopping" : "running") : "stopped"}
        </span>
      </div>

      <div className="block-body">
        <div className="keeper-grid">
          <div className="stat">
            <span className="stat-label">Next round</span>
            <span className="stat-value">
              {server.running ? (secondsToNext != null ? mmss(secondsToNext) : "now") : "—"}
            </span>
          </div>
          <div className="stat">
            <span className="stat-label">Completed</span>
            <span className="stat-value num">{server.roundsCompleted}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Failed</span>
            <span className={`stat-value num${server.roundsFailed > 0 ? " is-alert" : ""}`}>
              {server.roundsFailed}
            </span>
          </div>
          <div className="stat">
            <span className="stat-label">Next asset</span>
            <span className="stat-value" style={{fontSize: "var(--fs-md)"}}>
              {server.running ? (server.nextAsset ?? "—") : "—"}
            </span>
          </div>
          <div className="stat">
            <span className="stat-label">Interval</span>
            <span className="stat-value num">
              {server.running ? `${server.intervalSeconds}s` : "—"}
            </span>
          </div>
        </div>

        {struggling && (
          <div className="notice head" style={{marginTop: "var(--row)"}}>
            <Icon name="alert" size={15} className="ico" />
            <div>
              <strong>
                Backing off after {server.consecutiveFailures} consecutive failure
                {server.consecutiveFailures === 1 ? "" : "s"}.
              </strong>{" "}
              The keeper doubles its wait each time rather than hammering a chain or an
              inference transport that is already struggling. It recovers on its own once the
              cause clears.
              {server.lastError && (
                <div className="faint mono tiny" style={{marginTop: 6, overflowWrap: "anywhere"}}>
                  {server.lastError}
                </div>
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="notice alert" style={{marginTop: "var(--row)"}}>
            <Icon name="alert" size={15} className="ico" />
            <div>{error}</div>
          </div>
        )}

        <div className="row" style={{marginTop: "var(--row)"}}>
          {server.running ? (
            <button
              type="button"
              className="btn"
              disabled={busy || server.stopping}
              onClick={() => act(stopKeeper)}
            >
              <Icon name="close" size={13} />
              {server.stopping ? "Stopping…" : "Stop keeper"}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !health.canRunRounds}
                onClick={() => act(() => startKeeper(interval.current))}
              >
                <Icon name="pulse" size={14} />
                Start keeper
              </button>
              <label className="keeper-interval">
                every
                <select
                  defaultValue="600"
                  onChange={(e) => {
                    interval.current = Number(e.target.value);
                  }}
                  aria-label="Seconds between rounds"
                >
                  <option value="300">5 min</option>
                  <option value="600">10 min</option>
                  <option value="1800">30 min</option>
                  <option value="3600">1 hour</option>
                </select>
              </label>
            </>
          )}
        </div>

        <p className="prose faint tiny" style={{marginTop: "var(--row-half)", marginBottom: 0}}>
          {server.running ? (
            <>
              {server.assets.length > 1 &&
                `Rotating across ${server.assets.length} assets, one round each. `}
              Rounds run one after another with no human involved. The same process runs from the
              CLI as <span className="mono">node src/cli.ts keeper</span>, which is what an operator
              would actually use in production — this control exists so the behaviour is visible,
              not because a browser is the right place to run it.
            </>
          ) : (
            "An oracle that only updates when someone presses a button is a demo. Start the keeper and the price maintains itself."
          )}
        </p>
      </div>
    </section>
  );
}
