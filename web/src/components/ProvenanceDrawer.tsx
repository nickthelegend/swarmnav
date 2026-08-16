import {useEffect, useRef, useState} from "react";

import {api, type Provenance} from "../lib/api";
import {txLink} from "../lib/chain";
import {Icon} from "./Icon";
import {Hash, Skeleton} from "./primitives";

/**
 * Why did this agent say that number?
 *
 * The chain stores a 32-byte `sourceHash` alongside every submission. This panel pulls the
 * document that hash commits to and recomputes the hash over it, so a reader can confirm
 * the reasoning shown here is the reasoning the agent actually committed to — not a story
 * written afterwards. That check is the whole point: it turns a model's output from an
 * assertion into something auditable.
 */
export function ProvenanceDrawer({
  sourceHash,
  chainId,
  onClose,
}: {
  sourceHash: string;
  chainId: number;
  onClose: () => void;
}) {
  const [data, setData] = useState<Provenance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    api
      .provenance(sourceHash)
      .then((p) => live && setData(p))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [sourceHash]);

  // A dialog that leaves focus behind it strands keyboard and screen-reader users on the
  // page underneath — they tab through a document they cannot see. Focus moves in, cycles
  // inside, and returns to whatever opened the drawer.
  useEffect(() => {
    returnFocusTo.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;

      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = previousOverflow;
      returnFocusTo.current?.focus?.();
    };
  }, [onClose]);

  const assumptions = data?.payload?.output?.keyAssumptions ?? [];

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside
        ref={panelRef}
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Submission provenance"
        tabIndex={-1}
      >
        <div className="drawer-head">
          <div style={{minWidth: 0, flex: 1}}>
            {data ? (
              <>
                <div style={{fontWeight: 600, fontSize: "var(--fs-md)", letterSpacing: "-0.01em"}}>
                  {data.methodology}
                </div>
                <div className="faint tiny" style={{marginTop: 2}}>
                  <span className="mono">{data.agentId}</span> · round #{data.roundId} · {data.model}{" "}
                  via {data.transport}
                </div>
              </>
            ) : (
              <Skeleton w="60%" h={18} />
            )}
          </div>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close">
            <Icon name="close" size={15} />
          </button>
        </div>

        <div className="drawer-body">
          {error && (
            <div className="notice neg">
              <Icon name="alert" size={15} className="ico" />
              <div>
                <strong>No stored document for this hash.</strong>
                <div style={{marginTop: 6}}>
                  This service stores reasoning for rounds it ran itself. A submission made from
                  another machine will not have its document here — the on-chain hash still proves
                  one exists, and whoever ran it can produce it.
                </div>
                <div className="faint mono tiny" style={{marginTop: 8, overflowWrap: "anywhere"}}>
                  {error}
                </div>
              </div>
            </div>
          )}

          {!data && !error && (
            <div className="stack">
              <Skeleton w="45%" h={26} />
              <Skeleton w="100%" h={92} />
              <Skeleton w="88%" h={92} />
            </div>
          )}

          {data && (
            <>
              <div className="row" style={{marginBottom: 18}}>
                <span className={`badge ${data.verified ? "pos" : "neg"}`}>
                  <Icon name={data.verified ? "checkCircle" : "xCircle"} size={12} />
                  {data.verified ? "Provenance verified" : "Hash mismatch"}
                </span>
                <span className="badge accent">
                  ${data.priceUsd.toLocaleString(undefined, {maximumFractionDigits: 0})} / share
                </span>
                {data.payload?.output?.confidence && (
                  <span className="badge">{data.payload.output.confidence} confidence</span>
                )}
              </div>

              {data.verified && (
                <p className="faint tiny" style={{marginTop: -8, marginBottom: 16, maxWidth: "68ch"}}>
                  The document below was hashed and that hash was published on chain{" "}
                  <em>before</em> any price was revealed. Recomputing it here gives the same 32
                  bytes, so this reasoning is what the agent committed to — it could not have been
                  edited afterwards to fit the outcome.
                </p>
              )}

              <div className="panel" style={{marginBottom: 20}}>
                <div className="panel-body" style={{padding: "4px 14px"}}>
                  <div className="kv">
                    <span className="k">Committed on chain</span>
                    <span className="v">
                      <Hash value={data.sourceHash} chars={10} label="source hash" />
                    </span>
                  </div>
                  <div className="kv">
                    <span className="k">Recomputed here</span>
                    <span className="v">
                      <Hash value={data.recomputedHash} chars={10} label="recomputed hash" />
                    </span>
                  </div>
                  {data.commitTx && (
                    <div className="kv">
                      <span className="k">Commit transaction</span>
                      <span className="v">
                        <Hash
                          value={data.commitTx}
                          href={txLink(chainId, data.commitTx)}
                          chars={8}
                          label="commit tx"
                        />
                      </span>
                    </div>
                  )}
                  {data.revealTx && (
                    <div className="kv">
                      <span className="k">Reveal transaction</span>
                      <span className="v">
                        <Hash
                          value={data.revealTx}
                          href={txLink(chainId, data.revealTx)}
                          chars={8}
                          label="reveal tx"
                        />
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="section-head" style={{marginTop: 0}}>
                <h2>Reasoning</h2>
              </div>
              <div className="reasoning">{data.reasoning}</div>

              {assumptions.length > 0 && (
                <>
                  <div className="section-head">
                    <h2>Key assumptions</h2>
                  </div>
                  <ul className="assumptions">
                    {assumptions.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </>
              )}

              <div className="section-head">
                <h2>Evidence the agent was given</h2>
              </div>
              <pre className="payload">{String(data.payload?.rawPrompt ?? "(not recorded)")}</pre>

              <div className="section-head">
                <h2>Full hashed document</h2>
                <span className="hint">this exact text hashes to the value above</span>
              </div>
              <pre className="payload">{JSON.stringify(data.payload, null, 2)}</pre>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
