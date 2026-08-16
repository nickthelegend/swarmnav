import {useEffect, useState} from "react";
import {api, type Provenance} from "../lib/api";
import {txLink} from "../lib/chain";

/**
 * Why did this agent say that number?
 *
 * The chain stores a 32-byte `sourceHash` alongside every submission. This panel pulls
 * the document that hash commits to and recomputes the hash over it, so a reader can
 * confirm the reasoning shown here is the reasoning the agent actually committed to —
 * not a story written afterwards. That check is the whole point: it turns a model's
 * output from an assertion into something auditable.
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const assumptions = data?.payload?.output?.keyAssumptions ?? [];

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Submission provenance">
        <button className="close" onClick={onClose}>
          Close
        </button>

        {error && (
          <div className="notice bad" style={{marginTop: 34}}>
            {error}
            <div style={{marginTop: 8}} className="faint">
              The provenance API stores reasoning for rounds it ran itself. A submission
              made from another machine will not have its document here — the on-chain
              hash still proves one exists.
            </div>
          </div>
        )}

        {!data && !error && <p className="faint" style={{marginTop: 34}}>Loading provenance…</p>}

        {data && (
          <>
            <h3 style={{marginTop: 22}}>{data.methodology}</h3>
            <p className="faint" style={{marginTop: 0}}>
              Agent <span className="mono">{data.agentId}</span> · round #{data.roundId} ·{" "}
              {data.model} via {data.transport}
            </p>

            <div className="row" style={{margin: "14px 0 18px"}}>
              <span className={`badge ${data.verified ? "good" : "bad"}`}>
                <span className="dot" />
                {data.verified ? "Provenance verified" : "Hash mismatch"}
              </span>
              <span className="badge info">
                ${data.priceUsd.toLocaleString(undefined, {maximumFractionDigits: 0})} / share
              </span>
              {data.payload?.output?.confidence && (
                <span className="badge">{data.payload.output.confidence} confidence</span>
              )}
            </div>

            <div className="card" style={{padding: "12px 14px", marginBottom: 18}}>
              <div className="kv">
                <span className="k">Committed on chain</span>
                <span className="v hashline">{data.sourceHash}</span>
              </div>
              <div className="kv">
                <span className="k">Recomputed here</span>
                <span className="v hashline">{data.recomputedHash}</span>
              </div>
              {data.revealTx && (
                <div className="kv">
                  <span className="k">Reveal transaction</span>
                  <span className="v">
                    <a href={txLink(chainId, data.revealTx)} target="_blank" rel="noreferrer">
                      {data.revealTx.slice(0, 10)}…{data.revealTx.slice(-8)}
                    </a>
                  </span>
                </div>
              )}
            </div>

            <div className="section-title" style={{marginTop: 0}}>Reasoning</div>
            <div className="reasoning">{data.reasoning}</div>

            {assumptions.length > 0 && (
              <>
                <div className="section-title">Key assumptions</div>
                <ul className="assumptions">
                  {assumptions.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              </>
            )}

            <div className="section-title">Evidence the agent was given</div>
            <pre className="payload">{String(data.payload?.rawPrompt ?? "(not recorded)")}</pre>

            <div className="section-title">Full hashed document</div>
            <pre className="payload">{JSON.stringify(data.payload, null, 2)}</pre>
          </>
        )}
      </aside>
    </>
  );
}
