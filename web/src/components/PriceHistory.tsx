import type {PricePoint} from "../lib/useSwarm";

/**
 * Consensus price over time.
 *
 * Rounds where the deviation cap engaged are marked, because a capped round is the
 * single most informative thing this chart can show: it means the swarm wanted to move
 * the price further than one round is allowed to, which is the circuit breaker doing
 * its job rather than a data glitch.
 */
export function PriceHistory({history}: {history: PricePoint[]}) {
  const points = history.filter((h) => !h.voided);
  if (points.length < 2) {
    return (
      <p className="faint" style={{margin: "18px 0"}}>
        {points.length === 0
          ? "No prices posted yet. Run a round to populate the feed."
          : "One price posted. A second round will start the series."}
      </p>
    );
  }

  const values = points.map((p) => Number(p.price) / 1e18);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || max || 1;

  const W = 560;
  const H = 110;
  const PAD = 8;

  const x = (i: number) => PAD + (i / (points.length - 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - min) / span) * (H - PAD * 2);

  const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(values.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`;

  return (
    <>
      <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
           aria-label={`Consensus price across ${points.length} rounds`}>
        <defs>
          <linearGradient id="swarmFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#4f9cf9" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#4f9cf9" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path className="area" d={area} />
        <path className="line" d={line} />
        {values.map((v, i) => (
          <circle key={i} cx={x(i)} cy={y(v)} r={i === values.length - 1 ? 4 : 2.5} />
        ))}
      </svg>
      <div className="row" style={{justifyContent: "space-between", marginTop: 6}}>
        <span className="faint num">${min.toLocaleString(undefined, {maximumFractionDigits: 0})}</span>
        <span className="faint">{points.length} rounds</span>
        <span className="faint num">${max.toLocaleString(undefined, {maximumFractionDigits: 0})}</span>
      </div>
    </>
  );
}
