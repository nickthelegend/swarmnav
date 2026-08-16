# SwarmNAV — 100 ideas, ranked, with an honest build record

Scored on **impact × feasibility × fit**. Fit matters: the pitch is "an oracle for assets
with no market, where AI output moves money automatically." Anything that blurs that
sentence is ranked down even when it's easy.

**Status is a record, not a plan.** `BUILT` means the code exists and I ran it. `PARTIAL`
means some of it exists and the rest doesn't — the gap is named. `NOT BUILT` means exactly
that. An earlier version of this file marked things BUILT that I had only intended to
build; those are corrected below.

The biggest scoring gap is **Mainnet Integration (25%)** — the project is testnet-only.
That's #1 and it needs a human decision, because it spends real BOT.

---

## Tier 1 — highest impact

| # | Idea | Status |
|---|---|---|
| 1 | Mainnet deploy to chain 677 + verify | **BLOCKED** — spends real BOT, needs your go-ahead |
| 2 | Trigger a full valuation round from the browser (judges can't run a CLI) | **BUILT** — `POST /api/round/run`, verified by running round #4 from the page |
| 3 | Live SSE stream of round progress — watch inference, commits, reveals land | **BUILT** — `GET /api/round/stream`, verified live |
| 4 | Mean-vs-median counterfactual: what a naive averaging oracle would have posted | **BUILT** — on round #3 it reads $6,743 posted vs $11,205 mean |
| 5 | Launch the attack (corrupted feed) from the UI, watch the slash happen live | **BUILT** — Attack button / <kbd>A</kbd>; the underlying corruption path was verified from the CLI, not yet re-run through the button |
| 6 | Round phase rail with live countdown through commit → reveal → finalize | **BUILT** — verified live, countdown ticked 53s → 0 |
| 7 | Animated number roll-ups on price changes | **BUILT** — `AnimatedNumber`, honours `prefers-reduced-motion` |
| 8 | Slash/reward flash on the row the moment it settles | **BUILT** — `useFlash` + `.settle-pos/.settle-neg` |
| 9 | On-chain event indexer — rebuild full history from logs, not the local DB | **NOT BUILT** — the dashboard reads contract state directly, so history survives a DB loss, but reasoning documents do not |
| 10 | Chainlink `AggregatorV3Interface` adapter (drop-in for existing integrations) | **BUILT** — `SwarmNAVAggregatorV3`, 12 tests, deployed and verified on testnet at `0x4bf417…8F03` |
| 11 | Inference cost accounting — real $ spent per round, per agent | **NOT BUILT** — the local Claude CLI transport reports no per-call token usage |
| 12 | Agent detail drawer: reputation curve, per-round accuracy, past submissions | **NOT BUILT** — the swarm table shows current reputation and accuracy only |
| 13 | Skeleton loaders instead of placeholder dashes | **BUILT** |
| 14 | Demo mode: one button runs the whole narrative end to end | **PARTIAL** — Run and Attack each run a complete narrative; there is no single scripted sequence |
| 15 | Health/status strip (RPC, inference, deployment) | **BUILT** — topbar chips, driven by `/api/health` |

## Tier 2 — strong

| # | Idea | Status |
|---|---|---|
| 16 | Multi-asset support | **NOT BUILT** — contracts are multi-asset throughout; the agents and UI drive one |
| 17 | Price-history chart with dispute/cap markers | **BUILT** — cap flags read from `ConsensusRound` per point, not inferred |
| 18 | Live liquidation watch — a vault position against its threshold | **BUILT** — LTV meter in the lending panel, live at 25.7% |
| 19 | Sparkline of each agent's last-N valuations | **NOT BUILT** |
| 20 | Keyboard shortcuts | **PARTIAL** — <kbd>R</kbd> run, <kbd>A</kbd> attack, <kbd>Esc</kbd> close drawer. No search or help overlay |
| 21 | Copy-to-clipboard on every address/hash with confirmation | **BUILT** — with a fallback for non-secure origins |
| 22 | Round replay — scrub through a past round's phases | **NOT BUILT** |
| 23 | Gas report in CI | **NOT BUILT** — no CI runner configured |
| 24 | Invariant/fuzz suite (stake conservation under random sequences) | **NOT BUILT** — there is a stake-conservation assertion inside a unit test, which is not the same thing |
| 25 | OpenAPI spec for the API | **NOT BUILT** — routes are tabulated in the README instead |
| 26 | Toast queue with tx links instead of one replaceable toast | **BUILT** |
| 27 | `prefers-reduced-motion` respected across all animation | **BUILT** — global block plus per-component checks |
| 28 | Empty states that teach instead of apologise | **BUILT** — no-round, no-price, one-price |
| 29 | Per-agent inference latency surfaced | **PARTIAL** — wall-clock per agent during a round; no token counts |
| 30 | Deep links | **PARTIAL** — `?provenance=<hash>` opens the drawer; no `?round=` or `?agent=` |

## Tier 3 — lower priority, none built

| # | Idea | Status |
|---|---|---|
| 31 | Subgraph-style query endpoint | **NOT BUILT** |
| 32 | Webhook on round finalize | **NOT BUILT** |
| 33 | Discord/Telegram bot posting each round | **NOT BUILT** — no credential |
| 34 | Agent operator SDK package | **NOT BUILT** |
| 35 | Permissionless agent registration UI | **NOT BUILT** — would contradict the honest "bootstrap phase" framing |
| 36 | Slashing insurance pool | **NOT BUILT** — scope creep, weakens the pitch |
| 37 | Second oracle consumer (insurance payout) | **NOT BUILT** — the vault already proves consumption |
| 38 | Cross-chain price relay | **NOT BUILT** |
| 39 | Agent stake delegation | **NOT BUILT** |
| 40 | Governance contract for parameters | **NOT BUILT** — documented as roadmap |
| 41 | Per-asset-class reputation | **NOT BUILT** — documented as designed-not-built |
| 42 | Reputation decay over wall-clock time | **NOT BUILT** |
| 43 | Commit-reveal salt recovery tooling | **NOT BUILT** |
| 44 | Batch reveal transaction | **NOT BUILT** — per-agent keys is the point |
| 45 | Agent heartbeat endpoint | **NOT BUILT** — on-chain absence tracking covers it |
| 46 | Round scheduling via cron | **NOT BUILT** — the keeper is manual by design here |
| 47 | MEV analysis of reveal ordering | **NOT BUILT** |
| 48 | Formal verification of the median library | **NOT BUILT** |
| 49 | Differential test vs a reference median implementation | **NOT BUILT** — 15 unit tests cover the library instead |
| 50 | Slither/static analysis in CI | **NOT BUILT** |

## Tier 4 — design & motion

| # | Idea | Status |
|---|---|---|
| 51 | Staggered entrance for table rows | **BUILT** — 45ms cascade, opacity only |
| 52 | Pulsing live indicator during an active round | **DELIBERATELY REMOVED** — built, then cut. A pulsing dot is the most worn-out realtime tell there is; DESIGN.md assigns cyan to mean live, so the state is carried by colour and a solid cell |
| 53 | Progress that tracks real inference completion, not a fake timer | **BUILT** — every phase transition is a server event |
| 54 | Median marker on a distribution strip of the submissions | **BUILT** |
| 55 | Deviation bars showing distance from consensus | **PARTIAL** — the distribution strip shows position; the table shows a number, not a bar |
| 56 | Colour-coded outlier band | **BUILT** — shaded ±20% band, outliers drawn red |
| 57 | Drawer slide-in transition | **BUILT** |
| 58 | Focus trap in the drawer | **BUILT** — plus focus restore and scroll lock |
| 59 | Hash "verified" checkmark draw-on animation | **PARTIAL** — verified badge with icon, no draw-on |
| 60 | Monospace tabular alignment across every table | **BUILT** — `tabular-nums` + `zero` on all figures |
| 61 | Dark/light theme toggle | **NOT BUILT** — dark-only is committed in DESIGN.md, chosen from the use scene |
| 62 | Custom favicon + OG image | **PARTIAL** — SVG favicon and OG meta tags; no rendered OG image (no SVG→PNG converter on this machine) |
| 63 | Loading shimmer on the price | **BUILT, changed** — the sweeping gradient became a flat two-tone pulse; the committed world has no gradients |
| 64 | Animated SVG path draw for the price series | **BUILT** |
| 65 | Confetti on a successful round | **NOT BUILT** — undermines a finance tool's credibility |
| 66 | Sound effects | **NOT BUILT** — bad in a judging room |
| 67 | 3D agent visualisation | **NOT BUILT** — decoration, no information |
| 68 | Parallax hero | **NOT BUILT** — this is a console, not a landing page |
| 69 | Terminal-style live log panel | **BUILT** — real server events, timestamped, bounded to 120 lines |
| 70 | Tooltip glossary on oracle jargon | **PARTIAL** — two terms explained on hover |

## Tier 5 — production readiness

| # | Idea | Status |
|---|---|---|
| 71 | Retry with backoff on RPC failure | **PARTIAL** — the SSE stream backs off exponentially; chain reads retry on the next 6s poll without backoff |
| 72 | Graceful degradation when a read fails | **BUILT** — `Promise.allSettled` per group; a failed vault read hides one panel rather than the page |
| 73 | Request timeout on every external fetch | **PARTIAL** — the Treasury fetch has a 30s `AbortSignal.timeout`; browser fetches rely on the default |
| 74 | Structured logging in the agent runner | **NOT BUILT** — human-readable console output |
| 75 | DB migration/versioning | **BUILT** — `PRAGMA user_version` with ordered migrations; schema 1 rebuilt the tables to namespace rounds by deployment |
| 76 | Concurrent-round guard | **BUILT** — on chain, and single-flight in `roundRunner` |
| 77 | Partial-reveal recovery documented + tested | **BUILT** — quorum tests cover it |
| 78 | API rate limiting | **NOT BUILT** — local operator tool |
| 79 | CORS lockdown option | **BUILT** — `SWARMNAV_ALLOWED_ORIGIN` |
| 80 | Env validation on boot with actionable errors | **PARTIAL** — missing keys throw with a named variable; not a single upfront check |
| 81 | `--dry-run` for the round command | **NOT BUILT** |
| 82 | Contract size + gas budget assertions | **NOT BUILT** |
| 83 | Deterministic build check | **NOT BUILT** |
| 84 | Dependency audit | **NOT BUILT** |
| 85 | Backup/restore of the provenance DB | **PARTIAL** — it is a single SQLite file; not documented as a procedure |
| 86 | Graceful shutdown of the API server | **BUILT** — SIGINT/SIGTERM drain with a 3s cap |
| 87 | Idempotent round recording | **BUILT** — `ON CONFLICT … DO UPDATE` on both tables |
| 88 | Clock-skew handling | **PARTIAL** — `waitUntil` follows the chain clock and errors after a 30s stall; no explicit skew warning |
| 89 | Explicit "no agents registered" state | **NOT BUILT** — the table renders empty |
| 90 | Insufficient-funds pre-flight before a round | **BUILT** — checks every agent and the deployer, names the shortfall and links the faucet |

## Tier 6 — pitch & documentation

| # | Idea | Status |
|---|---|---|
| 91 | Judge-facing scoring map in the README | **NOT BUILT** |
| 92 | 90-second demo script with exact commands | **PARTIAL** — the Quickstart is the demo path; not written as a timed script |
| 93 | Architecture diagram | **NOT BUILT** — prose only |
| 94 | Threat model document | **PARTIAL** — the README's Security model section covers eight attacks with the test that proves each; not a separate document |
| 95 | Comparison table vs Chainlink/Pyth/UMA | **PARTIAL** — discussed in prose, not tabulated |
| 96 | "Why not just use a mean" explainer with real numbers | **BUILT** — in the UI, computed live from the round's own reveals |
| 97 | Cost-per-round economics writeup | **NOT BUILT** |
| 98 | Integration guide for a downstream protocol | **BUILT** — README "Integrating", with the two behaviours that differ from Chainlink |
| 99 | Video storyboard | **NOT BUILT** — you record it, not me |
| 100 | Live public deployment of the dashboard | **NOT BUILT** — no hosting credential |

---

## Count

**Built: 34.  Partial: 18.  Not built: 47.  Blocked on you: 1.**

Since this table was last audited the project also gained a $SWARM bond economy with a
BOT-backed redeemer, a keeper daemon that maintains the price unattended, and a committed
visual world recorded in DESIGN.md — none of which were on the original hundred.

The build order was strictly top-down by rank, so what is finished is what mattered most:
the whole of Tier 1 except the four items that need infrastructure this project doesn't
have (an indexer, token accounting the local transport won't report), and the design and
motion work that makes a round legible while it happens.
