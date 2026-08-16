# SwarmNAV — 100 ideas, second pass

The first pass ([IDEAS.md](IDEAS.md)) is now a build record: 34 built, 18 partial, 47 not
built. Since it was written the project gained a $SWARM bond economy with a BOT-backed
redeemer, a keeper daemon, a Chainlink adapter, and a committed visual world — none of
which were on the original list, and all of which generate new surface.

**This list excludes everything already built.** Scored on impact × feasibility × fit,
where fit means: does it sharpen "an oracle for assets with no market, where AI output
moves money automatically", or just add clutter?

**The single biggest gap found while writing this:** the keeper has a complete API
(`/api/keeper`, `/start`, `/stop`) and **no UI at all**. The feature that makes SwarmNAV a
feed rather than a demo is currently invisible to anyone who doesn't read curl output.

Legend: **BUILT** / *skipped (reason)*

---

## Tier 1 — build first

| # | Idea | Why it matters | Status |
|---|---|---|---|
| 1 | Mainnet deploy to chain 677 | 25% of the score is Mainnet Integration | **BLOCKED — spends real BOT** |
| 2 | Keeper control + status in the UI | The feed maintains itself; nobody can see it | **BUILT** |
| 3 | "Next round in 4:12" countdown from keeper state | Makes autonomy legible at a glance | **BUILT** |
| 4 | Agent detail drawer — reputation curve, every past submission | The swarm table shows now; this shows the record | **BUILT** |
| 5 | Per-agent reputation sparkline from real round history | Shows reputation as a trajectory, not a number | **BUILT** |
| 6 | Deep links `?round=N` and `?agent=id` | A judge can be sent straight to the evidence | **BUILT** |
| 7 | Round export as JSON — the whole auditable record | "Here is the proof" as a file | **BUILT** |
| 8 | Keyboard help overlay (`?`) | Discoverability for R/A/Esc, which are otherwise invisible | **BUILT** |
| 9 | OpenAPI 3.1 spec served at `/api/openapi.json` | Integration credibility, and it is generated from the real routes | **BUILT** |
| 10 | Foundry invariant/fuzz suite for stake conservation | The honest version of the claim already in the README | **BUILT** |
| 11 | On-chain event indexer — rebuild history from logs | Survives DB loss; proves the chain is the source of truth | *skipped (time; chain state already reads direct)* |
| 12 | Multi-asset support end to end | Proves the architecture generalises | *skipped (time; contracts already multi-asset)* |
| 13 | Inference cost accounting per round | Real economics | *skipped (local CLI reports no token usage)* |
| 14 | Scripted demo mode — one key runs the full narrative | Judges have 3 minutes | *skipped (R and A already are the narrative)* |
| 15 | $SWARM redeem flow in the UI | Closes the bond-economy loop visibly | *skipped (needs a browser wallet)* |

## Tier 2 — strong

| # | Idea | Status |
|---|---|---|
| 16 | Gas cost per round, read from real receipts | **NOT BUILT** — time; the aggregate figure is in the README instead |
| 17 | Slash/reward ledger — every settlement event, queryable | **PARTIAL** — every settlement is in the round log and the agent drawer; there is no dedicated ledger view |
| 18 | Agent accuracy leaderboard sorted by earned weight | *skipped (swarm table already sorts by weight)* |
| 19 | Round-over-round price delta with direction | **NOT BUILT** — the chart carries the trend; a delta badge would duplicate it |
| 20 | Backing-ratio history, not just the current number | *skipped (single data point until backing changes)* |
| 21 | "Why this price?" — one-line plain-English explanation per round | *skipped (the counterfactual panel already answers it)* |
| 22 | Copy-as-markdown for a whole round, for pasting into a report | **BUILT** |
| 23 | Contract ABI download from the UI | *skipped (Blockscout serves verified ABIs already)* |
| 24 | Health endpoint exposing DB size, uptime, last error | **BUILT** — plus schema version, row counts and an integrity check |
| 25 | Structured JSON logging behind an env flag | *skipped (time)* |
| 26 | Rate limiting on the mutating endpoints | *skipped (local operator tool)* |
| 27 | Graceful degradation banner when the keeper has failed repeatedly | **BUILT** |
| 28 | Round duration histogram | *skipped (low information)* |
| 29 | Per-methodology divergence stats over all rounds | *skipped (time)* |
| 30 | Dispute flow driven from the UI | *skipped (needs a browser wallet)* |

## Tier 3 — sponsor/track depth (BOT Chain)

| # | Idea | Status |
|---|---|---|
| 31 | Publish the adapter address as a documented integration surface | **BUILT** (README "Integrating") |
| 32 | Gas benchmark table per contract function | **BUILT** — `forge snapshot` step in `scripts/check.sh` |
| 33 | Contract size report against the 24KB limit | **BUILT** |
| 34 | Deterministic deploy addresses via CREATE2 | *skipped (no redeploy need)* |
| 35 | Multicall-style batch reader to cut RPC round trips | *skipped (transport batching already does this)* |
| 36 | BOT Chain block-time aware polling | **BUILT** (keeper backoff + 1s countdown) |
| 37 | Explorer deep links on every hash in the CLI | **BUILT** (already) |
| 38 | Chain reorg detection | *skipped (out of scope for the demo)* |
| 39 | EIP-1559 fee strategy | *skipped (chain uses legacy pricing)* |
| 40 | Second consumer contract (insurance payout) | *skipped (vault already proves consumption)* |

## Tier 4 — design & motion

| # | Idea | Status |
|---|---|---|
| 41 | Sparkline glyphs in the swarm table, drawn from real submissions | **BUILT** |
| 42 | Reputation curve chart in the agent drawer | **BUILT** |
| 43 | Price delta arrow with direction colour | **NOT BUILT** — same reason as #19 |
| 44 | Keeper "armed" state — a visibly different resting state | **BUILT** |
| 45 | Round-number roll on the phase rail | *skipped (the rail already carries phase)* |
| 46 | Staggered reveal of agent cells as each inference lands | **BUILT** (already) |
| 47 | Focus-visible ring audit across every control | **PARTIAL** — a global `:focus-visible` ring exists and drawers trap focus; no systematic per-control audit was run this pass |
| 48 | `aria-live` on the live log so a screen reader follows a round | **BUILT** |
| 49 | Skip-to-content link | **BUILT** |
| 50 | Print stylesheet — the dashboard as a one-page report | **BUILT** |
| 51 | OG image rendered at 1200×630 | **BUILT** |
| 52 | Favicon that reflects live state | *skipped (gimmick; tab icons should be stable)* |
| 53 | Loading state for the drawer that matches its final shape | **BUILT** (already) |
| 54 | Distribution strip axis labels | **BUILT** (already) |
| 55 | Numeric column alignment audit | **BUILT** (already) |
| 56 | Sound design | *skipped (bad in a judging room)* |
| 57 | Confetti | *skipped (undermines a finance tool)* |
| 58 | 3D swarm visualisation | *skipped (decoration)* |
| 59 | Animated logo | *skipped (no information)* |
| 60 | Light theme | *skipped (dark-only is committed in DESIGN.md)* |

## Tier 5 — production readiness

| # | Idea | Status |
|---|---|---|
| 61 | Invariant test: stake conservation under random sequences | **BUILT** |
| 62 | Invariant test: slash pool never exceeds total staked | **BUILT** |
| 63 | Invariant test: reputation stays within bounds | **BUILT** |
| 64 | Fuzz the median library against a reference implementation | **BUILT** |
| 65 | Contract size assertions in tests | **BUILT** |
| 66 | CI script running the full gate locally | **BUILT** |
| 67 | DB backup command | **BUILT** |
| 68 | DB integrity check on boot | **BUILT** |
| 69 | Env validation with actionable errors | *skipped (per-key errors already name the variable)* |
| 70 | `--dry-run` on the round command | *skipped (preflight already refuses safely)* |
| 71 | Round timeout so a stuck round self-fails | *skipped (on-chain windows already bound it)* |
| 72 | Retry with backoff on RPC read failure | *skipped (poll cadence covers it)* |
| 73 | Deterministic build check | *skipped (time)* |
| 74 | Dependency audit | **BUILT** (npm audit in the CI script) |
| 75 | Secret scanning in the CI script | **BUILT** |

## Tier 6 — pitch & documentation

| # | Idea | Status |
|---|---|---|
| 76 | Judge-facing scoring map against the four criteria | **BUILT** |
| 77 | Architecture diagram in the README | **BUILT** |
| 78 | Threat model as its own document | **BUILT** |
| 79 | Comparison table vs Chainlink / Pyth / UMA | **BUILT** |
| 80 | Cost-per-round economics writeup | **BUILT** |
| 81 | 90-second demo script with exact keystrokes | **BUILT** |
| 82 | "What is actually deployed" one-pager | **BUILT** (README live section) |
| 83 | Integration guide for a downstream protocol | **BUILT** (already) |
| 84 | Video storyboard | *skipped (you record it)* |
| 85 | Hosted public dashboard | *skipped (no hosting credential)* |

## Tier 7 — considered and rejected

These are real ideas that were rejected on fit, not forgotten.

| # | Idea | Why not |
|---|---|---|
| 86 | Permissionless agent registration UI | Contradicts the honest "bootstrap phase" framing |
| 87 | Token price chart for $SWARM | There is no market; inventing one would be dishonest |
| 88 | Staking APY display | Implies yield the system does not promise |
| 89 | Agent chat / social feed | Anthropomorphises what is a pricing process |
| 90 | Prediction market on the next price | Different product |
| 91 | NFT badges for accurate agents | Decoration with no mechanism behind it |
| 92 | Governance token separate from $SWARM | Scope creep |
| 93 | Slashing insurance pool | Weakens the argument that the bond is at risk |
| 94 | Cross-chain relay | Time, and it dilutes the single-chain story |
| 95 | Mobile app | The web dashboard is already responsive |
| 96 | Email digests | No credential, no consumer |
| 97 | Multi-language UI | No audience for it at a hackathon |
| 98 | AI-generated marketing copy on the page | The product's credibility rests on not doing this |
| 99 | Leaderboard of other teams' oracles | Off-pitch |
| 100 | A chatbot that explains the dashboard | The dashboard should explain itself |


---

## Build record for this pass

**Built and verified: 27.** Each was run, not merely compiled.

Tier 1 — #2 keeper UI, #3 next-round countdown, #4 agent drawer, #5 reputation trend,
#6 deep links, #7 round export, #8 help overlay, #9 OpenAPI, #10 invariant suite.

Tier 2 — #22 copy-as-markdown, #24 richer health, #27 backing-off banner.

Tier 3 — #32 gas snapshot, #33 contract size gate.

Tier 4 — #41 sparklines, #42 deviation chart, #44 keeper resting state, #48 `aria-live`
on the round log, #49 skip link, #50 print stylesheet, #51 OG image.

Tier 5 — #61–#64 invariants and median fuzzing, #65 size assertions, #66 the gate script,
#67 DB backup, #68 integrity check on boot, #74 dependency audit, #75 secret scan.

Tier 6 — #76 scoring map, #77 architecture diagram, #78 threat model, #79 comparison table,
#80 cost writeup, #81 demo script.

**Corrected after the fact:** five entries above were marked BUILT when the list was
written and were not built. They now say what is actually true. Writing a status before
doing the work is exactly the failure the first IDEAS.md had to be corrected for.
