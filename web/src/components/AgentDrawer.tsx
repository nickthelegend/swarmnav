import {useEffect, useRef, useState} from "react";

import {txLink} from "../lib/chain";
import {Icon} from "./Icon";
import {Hash, Skeleton} from "./primitives";

const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8787";

export interface AgentHistoryPoint {
  roundId: number;
  priceWei: string;
  priceUsd: number;
  medianWei: string | null;
  deviationBps: number | null;
  sourceHash: string;
  revealTx: string | null;
  createdAt: string;
}

export interface AgentRecord {
  agentId: string;
  address: string;
  methodology: string;
  discipline: string;
  metadataURI: string;
  submissions: number;
  history: AgentHistoryPoint[];
}

const usd = (n: number) => `$${n.toLocaleString(undefined, {maximumFractionDigits: 0})}`;

/**
 * Every valuation one agent has ever submitted, against the median it was judged on.
 *
 * The swarm table answers "where does this agent stand". This answers "how did it get
 * there", which is the question a reader asks the moment they see one agent carrying 12%
 * of the influence and three carrying 50%. In this deployment the answer is visible at a
 * glance: the DCF agent is not broken, it is *consistently low* — a ten-year discounted
 * cash flow on an 87%-occupied office in an oversupplied submarket lands below a
 * sales-comparison read of the same building, round after round.
 */
export function AgentDrawer({
  agentId,
  outlierBps,
  chainId,
  onClose,
  onAudit,
}: {
  agentId: string;
  outlierBps: number;
  chainId: number;
  onClose: () => void;
  onAudit: (hash: string) => void;
}) {
  const [data, setData] = useState<AgentRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    fetch(`${BASE}/api/agent?id=${encodeURIComponent(agentId)}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        return body as AgentRecord;
      })
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [agentId]);

  useEffect(() => {
    returnTo.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const f = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prev;
      returnTo.current?.focus?.();
    };
  }, [onClose]);

  const withDeviation = data?.history.filter((h) => h.deviationBps != null) ?? [];
  const slashedCount = withDeviation.filter((h) => (h.deviationBps ?? 0) > outlierBps).length;

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside
        ref={panelRef}
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Record for agent ${agentId}`}
        tabIndex={-1}
      >
        <div className="drawer-head">
          <div style={{minWidth: 0, flex: 1}}>
            {data ? (
              <>
                <div style={{fontWeight: 600, fontSize: "var(--fs-md)"}}>
                  <span className="mono">{data.agentId}</span> · {data.methodology}
                </div>
                <div className="faint tiny" style={{marginTop: 2}}>
                  {data.discipline} · {data.submissions} submissions on this deployment
                </div>
              </>
            ) : (
              <Skeleton w="55%" h={18} />
            )}
          </div>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close">
            <Icon name="close" size={15} />
          </button>
        </div>

        <div className="drawer-body">
          {error && (
            <div className="notice alert">
              <Icon name="alert" size={15} className="ico" />
              <div>{error}</div>
            </div>
          )}

          {!data && !error && (
            <div className="stack">
              <Skeleton w="100%" h={120} />
              <Skeleton w="100%" h={80} />
            </div>
          )}

          {data && withDeviation.length === 0 && (
            <div className="empty">
              <Icon name="inbox" size={28} className="ico" />
              <h3>No submissions recorded</h3>
              <p>
                This agent has not submitted a valuation on the current deployment yet. Run a
                round and its record starts here.
              </p>
            </div>
          )}

          {data && withDeviation.length > 0 && (
            <>
              <div className="drawer-section" style={{marginTop: 0}}>
                <h2>Distance from consensus, by round</h2>
                <span className="faint tiny">
                  shaded band = inside {(outlierBps / 100).toFixed(0)}%, where the bond is safe
                </span>
              </div>
              <DeviationChart points={withDeviation} outlierBps={outlierBps} />

              <div className="kv" style={{marginTop: "var(--row)"}}>
                <span className="k">Rounds outside the band</span>
                <span className={`v${slashedCount > 0 ? " " : ""}`}>
                  <span style={{color: slashedCount > 0 ? "var(--alert)" : "var(--good)"}}>
                    {slashedCount}
                  </span>{" "}
                  <span className="faint">of {withDeviation.length}</span>
                </span>
              </div>
              <div className="kv">
                <span className="k">Median distance</span>
                <span className="v">
                  {(
                    withDeviation.reduce((a, h) => a + (h.deviationBps ?? 0), 0) /
                    withDeviation.length /
                    100
                  ).toFixed(1)}
                  %
                </span>
              </div>
              <div className="kv">
                <span className="k">Wallet</span>
                <span className="v">
                  <Hash value={data.address} chars={8} label="agent address" />
                </span>
              </div>

              <div className="drawer-section">
                <h2>Every submission</h2>
                <span className="faint tiny">click one to read the reasoning behind it</span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Round</th>
                      <th className="right">Valuation</th>
                      <th className="right">Median</th>
                      <th className="right">Distance</th>
                      <th>Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...withDeviation].reverse().map((h) => {
                      const out = (h.deviationBps ?? 0) > outlierBps;
                      return (
                        <tr
                          key={h.roundId}
                          className="clickable"
                          role="button"
                          tabIndex={0}
                          aria-label={`Read the reasoning behind round ${h.roundId}`}
                          onClick={() => onAudit(h.sourceHash)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onAudit(h.sourceHash);
                            }
                          }}
                        >
                          <td className="num">{h.roundId}</td>
                          <td className="right num">{usd(h.priceUsd)}</td>
                          <td className="right num faint">
                            {h.medianWei ? usd(Number(h.medianWei) / 1e18) : "—"}
                          </td>
                          <td className="right num" style={{color: out ? "var(--alert)" : undefined}}>
                            {((h.deviationBps ?? 0) / 100).toFixed(1)}%
                          </td>
                          <td>
                            {h.revealTx ? (
                              <a
                                href={txLink(chainId, h.revealTx as `0x${string}`)}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Icon name="external" size={12} />
                              </a>
                            ) : (
                              <span className="faint">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

/**
 * Deviation per round against the slashing band.
 *
 * Plotted as distance from the median rather than as raw price, because that is the axis
 * the contract actually judges on — a chart of prices would show the market moving, not
 * the agent's accuracy.
 */
function DeviationChart({points, outlierBps}: {points: AgentHistoryPoint[]; outlierBps: number}) {
  const W = 560;
  const H = 132;
  const PAD = 10;

  const devs = points.map((p) => p.deviationBps ?? 0);
  const max = Math.max(outlierBps * 1.25, ...devs) || 1;

  const x = (i: number) => PAD + (i / Math.max(points.length - 1, 1)) * (W - PAD * 2);
  const y = (bps: number) => H - PAD - (bps / max) * (H - PAD * 2);

  const line = devs.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d).toFixed(1)}`).join(" ");

  return (
    <>
      <svg
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Distance from consensus across ${points.length} rounds`}
      >
        {/* The band inside which a bond is safe. */}
        <rect x={0} y={y(outlierBps)} width={W} height={H - y(outlierBps)} fill="var(--good-field)" />
        <line className="grid-line" x1={0} y1={y(outlierBps)} x2={W} y2={y(outlierBps)} />
        <path className="line" d={line} />
        {devs.map((d, i) => (
          <circle
            key={points[i].roundId}
            className={`pt${d > outlierBps ? " void" : ""}`}
            cx={x(i)}
            cy={y(d)}
            r={2.5}
          />
        ))}
      </svg>
      <div className="row" style={{justifyContent: "space-between", marginTop: 6}}>
        <span className="faint tiny">round {points[0].roundId}</span>
        <span className="faint tiny">
          slash threshold {(outlierBps / 100).toFixed(0)}%
        </span>
        <span className="faint tiny">round {points[points.length - 1].roundId}</span>
      </div>
    </>
  );
}

/**
 * A single agent's recent distance from consensus, small enough to sit inside a table row.
 *
 * Drawn from the same real submissions as the chart above, not a decorative squiggle: a
 * flat line near the bottom is an agent that tracks consensus, a line riding the top is
 * one about to lose its bond.
 */
export function Sparkline({points, outlierBps}: {points: number[]; outlierBps: number}) {
  if (points.length < 2) return <span className="faint tiny">—</span>;

  const W = 64;
  const H = 16;
  const max = Math.max(outlierBps * 1.25, ...points) || 1;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => H - (v / max) * H;
  const d = points.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const breached = points[points.length - 1] > outlierBps;

  return (
    <svg
      className="spark"
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      role="img"
      aria-label={`Distance from consensus over the last ${points.length} rounds`}
    >
      <line x1={0} y1={y(outlierBps)} x2={W} y2={y(outlierBps)} className="spark-threshold" />
      <path d={d} className={`spark-line${breached ? " out" : ""}`} />
    </svg>
  );
}
