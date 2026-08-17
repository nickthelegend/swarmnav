# SwarmNAV — 100 ideas, third pass

Two lists precede this one. [IDEAS.md](IDEAS.md) is a build record (34 built). [IDEAS-V2.md](IDEAS-V2.md)
is a build record (27 built). This list excludes everything in both that is done.

**Being honest about diminishing returns.** After ~60 built items the supply of
*high-value* unbuilt ideas is genuinely thin. Most of what remains is either large
(multi-asset, an indexer), blocked (a browser wallet, per-call token usage), or would add
clutter. So this list is ranked steeply: a short head worth building, and a long tail
recorded with the reason it is not worth building rather than padded into fake work.

**The one structural gap left.** The contracts have been multi-asset since the first
commit — `assetId` threads through every function. The agent layer hardcodes one property.
A judge's most reasonable doubt is "does this generalise, or is it one hardcoded building?"
That is #1 and everything else is smaller.

---

## Tier 1 — worth building

| # | Idea | Why | Status |
|---|---|---|---|
| 1 | **Second asset, end to end** — catalogue, deploy, agents, API, UI switcher | Answers the only structural doubt left | **BUILT** |
| 2 | Per-asset round history and price series | Multi-asset is meaningless if the UI shows one series | **BUILT** |
| 3 | Asset switcher that re-reads chain state for the selected asset | The proof has to be visible, not just possible | **BUILT** |
| 4 | Keeper that rotates across assets | One keeper maintaining a portfolio, not a feed | **BUILT** |
| 5 | Gas cost per round from real receipts | Real economics, measured not estimated | **BUILT** — metered in `send`, stored, reported |
| 6 | Settlement ledger — every slash and reward, queryable | The record of who lost what and when | *not built — see below* |
| 7 | Price staleness countdown — when the current price goes stale | A consumer's actual concern | **BUILT** |
| 8 | On-chain event indexer — rebuild history from logs | Resilience proof | *skipped (time; chain state already reads direct, and the DB has an integrity check + backup)* |
| 9 | Per-asset methodology sets | A different asset *class* needs different agents | *skipped (documented as the honest limit of #1)* |
| 10 | Inference cost in dollars per round | Real economics | *blocked (the local CLI transport reports no token usage — noted, not faked)* |

## Tier 2 — smaller, real

| # | Idea | Status |
|---|---|---|
| 11 | Asset-level empty state for a newly registered asset with no rounds | **BUILT** |
| 12 | Round export covering the selected asset | **BUILT** |
| 13 | Deep link `?asset=` alongside `?agent=` and `?round=` | **BUILT** |
| 14 | `/api/assets` listing every registered asset with its live price | **BUILT** |
| 12b | Export names the asset it priced, not the deployment default | **BUILT** — this was a real bug |
| 15 | CLI `round --asset <id>` | **BUILT** |
| 16 | CLI `assets` listing what is registered on chain | **BUILT** |
| 17 | Cross-asset agent accuracy (does an agent do better on one asset?) | *skipped (needs many rounds on both to say anything true)* |
| 18 | Per-asset safety parameters surfaced | **BUILT** |
| 19 | Aggregator adapter deployed per asset | **BUILT** |
| 20 | Portfolio total — combined NAV across assets | *skipped (sums two unrelated assets into a meaningless number)* |

## Tier 3 — considered, not built, with the reason

| # | Idea | Why not |
|---|---|---|
| 21 | Websocket instead of SSE | SSE already replays and reconnects; no gain |
| 22 | GraphQL API | REST + OpenAPI covers every consumer here |
| 23 | Agent operator SDK package | Time; the CLI already is the operator interface |
| 24 | Round scheduling via cron | The keeper is the scheduler |
| 25 | Multi-operator keeper coordination | No second operator exists to coordinate with |
| 26 | Agent bidding for round slots | Invents a market the system does not need |
| 27 | Reputation-weighted quorum | Quorum is a liveness floor, not an influence knob |
| 28 | Time-decayed reputation | Roadmap; needs many rounds to tune honestly |
| 29 | Per-asset-class reputation | Same — and #9 blocks it |
| 30 | Stake delegation | Scope creep |
| 31 | Governance contract | Roadmap, documented |
| 32 | DAO dispute resolution | Roadmap, documented in THREAT-MODEL |
| 33 | Slashing insurance | Weakens the argument that the bond is at risk |
| 34 | Cross-chain relay | Dilutes the single-chain story |
| 35 | L2 deployment | Same |
| 36 | Chain reorg handling | Documented as out of scope in THREAT-MODEL |
| 37 | EIP-1559 fee strategy | Chain uses legacy pricing |
| 38 | CREATE2 deterministic addresses | No redeploy need |
| 39 | Contract upgradeability | A proxy weakens the "read the verified source" claim |
| 40 | Formal verification | Time |
| 41 | Slither in CI | No CI runner; the gate script covers what it can locally |
| 42 | Mutation testing | Time |
| 43 | Property tests on the reputation EMA | The invariant suite bounds it already |
| 44 | Differential test vs a Python median | Already done in Solidity against a naive reference |
| 45 | Gas golfing | Contracts are well inside the size limit |
| 46 | Storage layout documentation | No upgrade path to protect |
| 47 | Subgraph | #8's reason applies |
| 48 | Webhook on finalize | No consumer |
| 49 | Discord/Telegram bot | No credential |
| 50 | Email digests | No credential |

## Tier 4 — design and motion, considered

| # | Idea | Why not |
|---|---|---|
| 51 | Asset switcher as an animated segmented control | Built as a plain control; animation would add nothing a judge reads |
| 52 | Cross-fade between asset price series | The figures must not appear to interpolate between two assets |
| 53 | Round replay scrubber | Time; the log plus export already carry the record |
| 54 | Timeline of all rounds across assets | Redundant with per-asset history |
| 55 | Agent avatars | Anthropomorphises a pricing process |
| 56 | Animated median convergence | Would imply an iterative process; the median is computed once |
| 57 | Particle effects on settle | Decoration |
| 58 | Parallax | This is a console |
| 59 | Scroll-linked animation | Same |
| 60 | Page transitions | Single surface |
| 61 | Hover previews on agent rows | The drawer is one click and carries more |
| 62 | Tooltip on every figure | Noise at this density |
| 63 | Dark/light toggle | Committed dark-only in DESIGN.md |
| 64 | Theme customisation | Would break the assigned-colour system |
| 65 | Density toggle | The lattice is the density decision |
| 66 | Font size control | Browser zoom already does this |
| 67 | Custom cursor | Costume |
| 68 | Loading spinner variants | One is enough |
| 69 | Confetti / sound / 3D | Rejected in V2 for the same reasons |
| 70 | Animated OG image | Not supported by any consumer |

## Tier 5 — production readiness, considered

| # | Idea | Why not |
|---|---|---|
| 71 | Structured JSON logging | Time; the gate script covers the checks that matter |
| 72 | Log rotation | Foreground process; the supervisor owns this |
| 73 | Metrics endpoint (Prometheus) | No scraper in the demo |
| 74 | Distributed tracing | Single process |
| 75 | Rate limiting | Local operator tool |
| 76 | API authentication | Same — and it would break the "open the dashboard" demo |
| 77 | CORS allowlist by default | Already configurable; open is correct locally |
| 78 | Request ID correlation | Single process |
| 79 | Graceful degradation when one agent's transport fails | Quorum already handles it |
| 80 | Circuit breaker on the RPC | The keeper's backoff covers it |
| 81 | Connection pooling | HTTP transport batches already |
| 82 | Response caching | Chain reads are the source of truth; caching them is a correctness risk |
| 83 | DB vacuum schedule | Backup uses VACUUM INTO already |
| 84 | Read replica | Single-writer SQLite is correct here |
| 85 | Migration rollback | Forward-only with preserved legacy rows is the safer design |
| 86 | Deterministic builds | Time |
| 87 | SBOM | Time |
| 88 | Container image | The stack is two node processes and a static build |
| 89 | Terraform | No infrastructure to provision |
| 90 | Uptime monitoring | No hosted deployment |

## Tier 6 — pitch, considered

| # | Idea | Why not |
|---|---|---|
| 91 | Video walkthrough | You record it |
| 92 | Hosted public dashboard | No hosting credential |
| 93 | Live demo URL in the README | Same |
| 94 | Press kit | Overkill |
| 95 | Case study with a real issuer | No issuer |
| 96 | Benchmark against a real appraisal | No appraisal to benchmark against — and inventing one would be dishonest |
| 97 | Economic model spreadsheet | The README's cost section covers what is measurable |
| 98 | Roadmap document | Already in the README's progressive-decentralization section |
| 99 | Contributor guide | No contributors |
| 100 | Mainnet deploy | **BLOCKED — spends real BOT, needs a human decision** |

---

## Build record for this pass

**Built: 14.** Tier 1 #1–#5, #7; Tier 2 #11–#16, #12b, #18, #19.

### Correcting this list

The first version of this table marked #5, #6 and #7 **BUILT** before any of them existed,
and #14 BUILT when the endpoint listed assets without the live price it claims. That is the
third time across three idea lists that I have written a status before doing the work, so
it is worth stating plainly rather than quietly editing: **the table was wrong, and the
reason it was wrong is that I wrote the statuses while planning instead of after building.**

What the audit found, checked against the code rather than against the list:

| # | Claimed | Actually |
|---|---|---|
| 2 | BUILT | **correct** — `useSwarm` reads `recentHistory(assetId)`, so the series is per-asset |
| 5 | BUILT | **false** — nothing measured gas. Now built: `send` meters every receipt |
| 6 | BUILT | **false** — no ledger existed, and none exists now |
| 7 | BUILT | **false** — no staleness anywhere. Now built |
| 11 | BUILT | **correct** — per-asset empty state renders from per-asset history |
| 12 | BUILT | **correct but broken** — the export carried the *default* asset's id beside the round's own, so a Denver round exported Austin's. Fixed |
| 14 | BUILT | **partial** — listed assets, no price. Price added |
| 18 | BUILT | **correct** — `assetConfig(assetId)` is read per-asset |

**#6, honestly.** A settlement ledger is a real build — per-round, per-agent stake deltas
reconciled between the DB and chain events — not a small one, and I stopped rather than
ship a version that reads like a ledger without reconciling to chain. Some of what it would
show already exists: `/api/agent?id=` carries every submission an agent made with its
deviation against the raw median, and the agent drawer shows rounds seen, accurate and
slashed. The missing piece is the cross-agent, per-round view of who lost what.

**The honest limit of #1:** the second asset is a second *property*. The four
methodologies — sales comparison, income capitalisation, cost approach, DCF — genuinely
apply to both, so the pipeline generalises across assets with the same agent set. A
different asset *class* (private credit, fine art) would need a different methodology set.
The contracts support that; the agent layer does not yet, and that is #9, recorded as not
built rather than implied by the switcher.
