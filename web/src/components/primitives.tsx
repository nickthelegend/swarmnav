/**
 * Small shared pieces: numbers that roll, values you can copy, and skeletons.
 *
 * Every one of these exists because of a specific failure in an oracle dashboard. A price
 * that snaps from one number to another gives no sense of direction or magnitude. A hash
 * you have to select by hand is a hash nobody checks. A dash where a number will be reads
 * as "broken" rather than "loading".
 */
import {useEffect, useRef, useState} from "react";

import {Icon} from "./Icon";

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Ease-out cubic: fast commit, gentle settle. Reads as decisive rather than floaty. */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * Counts from the previous value to the next one.
 *
 * The point is not decoration — it's that the eye catches the *direction and size* of a
 * change it would otherwise miss entirely between two poll intervals.
 */
export function AnimatedNumber({
  value,
  format,
  duration = 650,
  className,
}: {
  value: number;
  format: (n: number) => string;
  duration?: number;
  className?: string;
}) {
  const [shown, setShown] = useState(value);
  const fromRef = useRef(value);
  const frameRef = useRef(0);

  useEffect(() => {
    const from = fromRef.current;
    if (from === value) return;

    // Land on the truth immediately whenever the animation cannot be trusted to run.
    //
    // requestAnimationFrame is throttled to a stop in a background tab, so an animation
    // started just before the reader switches away never completes — and the figure stays
    // frozen at whatever fraction it reached, indefinitely. On this page that meant the
    // price could read one round while the timestamp beside it read another. A wrong
    // number displayed confidently is far worse than no transition.
    const snap = () => {
      cancelAnimationFrame(frameRef.current);
      fromRef.current = value;
      setShown(value);
    };

    if (reducedMotion() || document.hidden) {
      snap();
      return;
    }

    const started = performance.now();
    const tick = (now: number) => {
      const t = Math.min((now - started) / duration, 1);
      if (t >= 1) {
        // Finish exactly on the target rather than on the last interpolated step, so
        // repeated updates can never accumulate drift.
        fromRef.current = value;
        setShown(value);
        return;
      }
      setShown(from + (value - from) * easeOut(t));
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);

    document.addEventListener("visibilitychange", snap);
    return () => {
      document.removeEventListener("visibilitychange", snap);
      // An interrupted animation must still leave the correct number on screen: this
      // effect is torn down whenever `value` changes again mid-flight, and stranding the
      // partial figure there is the bug this whole comment exists about.
      cancelAnimationFrame(frameRef.current);
      fromRef.current = value;
      setShown(value);
    };
  }, [value, duration]);

  return <span className={className}>{format(shown)}</span>;
}

/**
 * Copies a value and says so.
 *
 * Addresses and 32-byte hashes are displayed truncated, so the visible text is not the
 * value — selecting it by hand gets you the wrong string. Copy has to be a real control.
 */
export function Copy({value, label}: {value: string; label?: string}) {
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1400);
    return () => clearTimeout(t);
  }, [done]);

  return (
    <button
      type="button"
      className={`copy${done ? " done" : ""}`}
      aria-label={done ? "Copied" : `Copy ${label ?? "value"}`}
      onClick={(e) => {
        e.stopPropagation();
        // Older Safari and any non-secure origin have no clipboard API; the fallback
        // keeps the control honest rather than silently doing nothing.
        const write = navigator.clipboard?.writeText(value);
        if (write) void write.then(() => setDone(true)).catch(() => undefined);
        else {
          const ta = document.createElement("textarea");
          ta.value = value;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          try {
            document.execCommand("copy");
            setDone(true);
          } finally {
            ta.remove();
          }
        }
      }}
    >
      <Icon name={done ? "check" : "copy"} size={13} />
    </button>
  );
}

export function Skeleton({w, h = 14}: {w: string | number; h?: number}) {
  return <span className="sk" style={{width: typeof w === "number" ? `${w}px` : w, height: h}} />;
}

/** A monospace, middle-truncated hash or address with a copy control beside it. */
export function Hash({
  value,
  href,
  chars = 6,
  label,
}: {
  value: string;
  href?: string;
  chars?: number;
  label?: string;
}) {
  const short =
    value.length > chars * 2 + 4 ? `${value.slice(0, chars + 2)}…${value.slice(-chars)}` : value;
  return (
    <span className="hash">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" title={value} onClick={(e) => e.stopPropagation()}>
          <span className="mono">{short}</span>
          <Icon name="external" size={11} />
        </a>
      ) : (
        <span className="mono" title={value}>
          {short}
        </span>
      )}
      <Copy value={value} label={label} />
    </span>
  );
}

export interface Toast {
  id: number;
  kind: "good" | "alert" | "info";
  title: string;
  detail?: string;
  href?: string;
}

/**
 * A queue, not a single slot.
 *
 * A round settles four agents at once. One replaceable toast shows the last of them and
 * silently drops the other three — exactly the events worth seeing.
 */
export function Toasts({items, dismiss}: {items: Toast[]; dismiss: (id: number) => void}) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <Icon
            name={t.kind === "good" ? "checkCircle" : t.kind === "alert" ? "alert" : "info"}
            size={15}
          />
          <div style={{minWidth: 0}}>
            <div className="toast-title">{t.title}</div>
            {t.detail ? <div className="toast-detail">{t.detail}</div> : null}
            {t.href ? (
              <a className="toast-link" href={t.href} target="_blank" rel="noreferrer">
                view transaction <Icon name="external" size={10} />
              </a>
            ) : null}
          </div>
          <button type="button" className="toast-x" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <Icon name="close" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Fires a one-shot CSS class when a value changes, for the settle flash. */
export function useFlash(key: string | number | undefined, ms = 1100): boolean {
  const [on, setOn] = useState(false);
  const seen = useRef(key);

  useEffect(() => {
    if (key === undefined || seen.current === key) return;
    seen.current = key;
    if (reducedMotion()) return;
    setOn(true);
    const t = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(t);
  }, [key, ms]);

  return on;
}
