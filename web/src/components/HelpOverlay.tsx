import {useEffect, useRef} from "react";

import {Icon} from "./Icon";

const SHORTCUTS: {keys: string[]; what: string; why: string}[] = [
  {keys: ["R"], what: "Run a valuation round", why: "Four models value the asset, commit, reveal, and settle on chain"},
  {keys: ["A"], what: "Run the attack", why: "Same round, with one agent fed a corrupted dossier — watch it get slashed"},
  {keys: ["E"], what: "Export the current round", why: "Downloads the full auditable record as JSON"},
  {keys: ["?"], what: "This list", why: ""},
  {keys: ["Esc"], what: "Close a drawer or this list", why: ""},
];

/**
 * The shortcuts, on demand.
 *
 * R and A are the fastest path through the demo and they are otherwise invisible — a
 * reader has to notice the kbd hints in body copy to know they exist. `?` is the
 * convention for asking an interface what it can do, so it is the one shortcut worth
 * discovering by guessing.
 */
export function HelpOverlay({onClose}: {onClose: () => void}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    returnTo.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      returnTo.current?.focus?.();
    };
  }, [onClose]);

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div
        ref={panelRef}
        className="help"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
      >
        <div className="block-head">
          <h2>Keyboard</h2>
          <div className="spacer" />
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close">
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="block-body">
          <dl className="shortcuts">
            {SHORTCUTS.map((s) => (
              <div className="shortcut" key={s.keys.join("+")}>
                <dt>
                  {s.keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </dt>
                <dd>
                  <span className="who">{s.what}</span>
                  {s.why && <span className="what"> — {s.why}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </>
  );
}
