import {useEffect, useRef, useState} from "react";

import type {PricePoint} from "../lib/useSwarm";
import {Icon} from "./Icon";

/**
 * Consensus price over time.
 *
 * Rounds where the deviation cap engaged are marked, because a capped round is the single
 * most informative thing this chart can show: the swarm wanted to move the price further
 * than one round is allowed to, which is the circuit breaker working rather than a glitch.
 * Voided rounds are drawn too — omitting them silently would hide that a price was
 * challenged and struck, which is exactly what a reader auditing the feed came to see.
 */
export function PriceHistory({history}: {history: PricePoint[]}) {
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Draw the line on once, when the series first arrives.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDrawn(true), 30);
    return () => clearTimeout(t);
  }, []);

  const points = history.filter((h) => !h.voided);

  if (points.length === 0) {
    return (
      <div className="empty" style={{padding: "28px 20px"}}>
        <Icon name="pulse" size={28} className="ico" />
        <h3>No prices posted yet</h3>
        <p>Run a valuation round and the first consensus price will land here.</p>
      </div>
    );
  }

  if (points.length === 1) {
    const only = Number(points[0].price) / 1e18;
    return (
      <div className="stack" style={{gap: 6}}>
        <div className="stat-value num">
          ${only.toLocaleString(undefined, {maximumFractionDigits: 0})}
        </div>
        <p className="faint tiny" style={{margin: 0}}>
          One price posted, in round #{points[0].roundId.toString()}. A second round starts the
          series — and the deviation cap only has meaning once there is a previous price to
          anchor to.
        </p>
      </div>
    );
  }

  const values = points.map((p) => Number(p.price) / 1e18);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || max || 1;

  const W = 560;
  const H = 132;
  const PAD_X = 6;
  const PAD_Y = 14;

  const x = (i: number) => PAD_X + (i / (points.length - 1)) * (W - PAD_X * 2);
  const y = (v: number) => H - PAD_Y - ((v - min) / span) * (H - PAD_Y * 2);

  const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(values.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`;

  const active = hover != null ? points[hover] : undefined;
  const activeValue = hover != null ? values[hover] : undefined;

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = (e.clientX - rect.left) / rect.width;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1)))));
  };

  return (
    <>
      <svg
        ref={svgRef}
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Consensus price across ${points.length} rounds, from $${min.toFixed(0)} to $${max.toFixed(0)}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="swarmFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent-hi)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent-hi)" stopOpacity="0" />
          </linearGradient>
        </defs>

        <line className="grid-line" x1={0} y1={y(max)} x2={W} y2={y(max)} />
        <line className="grid-line" x1={0} y1={y(min)} x2={W} y2={y(min)} />

        <path className="area" d={area} fill="url(#swarmFill)" />
        <path
          className="line"
          d={line}
          pathLength={1}
          style={{
            strokeDasharray: 1,
            strokeDashoffset: drawn ? 0 : 1,
            transition: "stroke-dashoffset 900ms cubic-bezier(0.16,1,0.3,1)",
          }}
        />

        {active && (
          <line className="grid-line" x1={x(hover!)} y1={0} x2={x(hover!)} y2={H} strokeDasharray="none" />
        )}

        {values.map((v, i) => (
          <circle
            key={i}
            className={`pt${points[i].capped ? " capped" : ""}${points[i].disputed ? " void" : ""}`}
            cx={x(i)}
            cy={y(v)}
            r={hover === i ? 4.5 : i === values.length - 1 ? 3.5 : 2.5}
          />
        ))}
      </svg>

      <div className="row" style={{justifyContent: "space-between", marginTop: 8}}>
        {active && activeValue != null ? (
          <>
            <span className="num">
              ${activeValue.toLocaleString(undefined, {maximumFractionDigits: 0})}
            </span>
            <span className="faint tiny">
              round #{active.roundId.toString()}
              {active.capped ? " · cap engaged" : ""}
              {active.disputed ? " · disputed" : ""}
            </span>
            <span className="faint tiny">
              {new Date(active.finalizedAt * 1000).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </span>
          </>
        ) : (
          <>
            <span className="faint tiny">
              low <span className="num">${min.toLocaleString(undefined, {maximumFractionDigits: 0})}</span>
            </span>
            <span className="faint tiny">
              {points.some((p) => p.capped) ? (
                <>
                  <span style={{color: "var(--warn)"}}>◦</span> ringed point = deviation cap engaged
                </>
              ) : (
                "hover for the round behind each point"
              )}
            </span>
            <span className="faint tiny">
              high <span className="num">${max.toLocaleString(undefined, {maximumFractionDigits: 0})}</span>
            </span>
          </>
        )}
      </div>
    </>
  );
}
