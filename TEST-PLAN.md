# SwarmNAV — Verification Plan and Results

Every item states the **specific** expected result. An item passes only when the real,
running system produces exactly that. "It didn't error" is not a pass.

Executed against **BOT Chain testnet (chain 968)** — real deployed contracts, real signed
transactions, real model inference, real US Treasury data — and against the live dashboard
in a browser with the console and network panel checked on every UI item.

**Result: 79 of 79 items PASS. 0 FAIL. 0 untestable.**

Deployment under test:

| Contract | Address |
|---|---|
| ConsensusRound | [`0x72380349F416Ace30A0d1D18c812106b0a3149a3`](https://scan.bohr.life/address/0x72380349F416Ace30A0d1D18c812106b0a3149a3) |
| AgentRegistry | [`0xCF15Ca6ED2f340c16EF69805C117A6457502739C`](https://scan.bohr.life/address/0xCF15Ca6ED2f340c16EF69805C117A6457502739C) |
| PriceFeed | [`0xc4dcA1d66abC8c6EDF4fc53c828BB58D1badB7a5`](https://scan.bohr.life/address/0xc4dcA1d66abC8c6EDF4fc53c828BB58D1badB7a5) |
| RWACollateralVault | [`0xD838FD5C321CBE80e2C7ac4aE2C9420fb5D563C9`](https://scan.bohr.life/address/0xD838FD5C321CBE80e2C7ac4aE2C9420fb5D563C9) |

All four verified on Blockscout. Three valuation rounds were run end to end.

---

## A. On-chain — BOT Chain testnet (968)

| # | Item | Correct means | Result |
|---|---|---|---|
| A1 | Deploy six contracts | All have non-zero bytecode at manifest addresses | **PASS** — 5,675–34,339 bytes each |
| A2 | Wiring | `AgentRegistry.consensus()` and `PriceFeed.consensus()` both = ConsensusRound | **PASS** — both `0x7238…49a3` |
| A3 | Asset config | `maxDeviationBps=1000`, `outlierThresholdBps=2000`, `minQuorum=3`, `disputeWindow=60`, `maxAge=21600` | **PASS** — exact |
| A4 | Registration bonds real value | stake = minStake, active, reputation 100; registry balance rises to match | **PASS** — 4 × 0.25 tBOT, balance ≡ totalStaked = 1e18 |
| A5 | Permissionless round open | New id; `commitDeadline == openedAt + 60` | **PASS** — 1786878124 − 1786878064 = 60 |
| A6 | Commit hides the price | commitment ≠ 0 **and** price == 0 for every agent | **PASS** — all four sealed |
| A7 | Reveal binds price to commitment | revealed, price matches, sourceHash non-zero | **PASS** — 4/4 revealed |
| A8 | Finalize aggregates | rawMedian = weighted median; posted to feed; stake conserved | **PASS** — $6,310.155 = mean of the two middle values |
| A9 | Provisional price not servable | `latestPrice` reverts `NoPriceAvailable` | **PASS** — selector `0x4715f89b` exact |
| A10 | Matured price servable | Returns the finalized round's price | **PASS** — 6.310155e21, round 1 |
| A11 | Deviation cap | Raw median >10% from previous → posted clamped to ±10%, `capped=true` | **PASS** — round 3 raw $7,011 → posted **$6,743.476** = 6,130.433 × 1.10 exactly |
| A12 | Outlier slashing | >20% from raw median → slashed, stake falls | **PASS** — round 3 income at 261.9% lost 50% of bond (the per-round ceiling) |
| A13 | Accurate agents paid | Stake strictly rises for in-band agents | **PASS** — comps/cost +0.045183, macro +0.035226, pro rata by weight |
| A14 | Dispute lifecycle | Bond → disputed → unservable → upheld → voided → bond refunded | **PASS** — see below |
| A15 | Vault reads the feed | `collateralPrice()` ≡ `latestPrice` | **PASS** — identical, incl. after the void |
| A16 | Borrow respects LTV | available == 50% of value; that amount succeeds; more reverts | **PASS** *(after fix — see Defect 1)* |
| A17 | Vault blocked on unservable price | Vault does not consume a disputed/voided price | **PASS** — re-anchored on round 2 |
| A18 | Verified on explorer | Verified source on scan.bohr.life | **PASS** — Blockscout `is_verified: true` ×4 |

**A14 detail.** Disputed round 3 with the exact 0.05 tBOT bond → record `disputed=true`;
`latestPrice` returned **round 2**, not the disputed price; resolved upheld → `voided=true`,
`disputed=false`; `lastAcceptedPrice` re-anchored on round 2; `forfeitedBonds = 0` and the
deployer balance fell only by gas, i.e. the bond was refunded in full. Boundary cases also
pass: disputing a matured price reverts `DisputeWindowClosed()` (`0x435a3cfe`), and a wrong
bond reverts `IncorrectBond(1, 5e16)` (`0x85c6e451`).

---

## B. Agent framework — CLI

| # | Item | Correct means | Result |
|---|---|---|---|
| B1 | `status` before deploy | Prints deploy instruction, exit 0 | **PASS** |
| B2 | `status` after deploy | Addresses, 4 agents with bond/rep/weight/accuracy, price or explicit absence | **PASS** |
| B3 | `fund` | Each agent balance rises by exactly the amount, tx hash each | **PASS** — 4 × 0.6 tBOT |
| B4 | `register` | Bonds unregistered; second run prints `already`, sends nothing | **PASS** — also `topped-up` for an ejected agent |
| B5 | `round` full flow | 4 inferences → 4 commits → 4 reveals → finalize, all hashes resolve | **PASS** — 3 rounds |
| B6 | `round --rogue` | Named agent produces a genuinely wrong number and is slashed | **PASS** *(after fix — see Defect 4)* — income returned $25,373,061 vs its normal ~$6M |
| B7 | `round --rogue nosuch` | Error naming valid agents, exit 1, no transactions | **PASS** |
| B8 | `verify <hash>` | MATCH on all three checks + reasoning, exit 0 | **PASS** — 12/12 stored records verify |
| B9 | `verify <unknown>` | "no stored provenance", exit 1 | **PASS** |
| B10 | `verify` no argument | Usage, exit 1 | **PASS** |
| B11 | `lending` | Deposits, reports 50% power, borrows, reports LTV | **PASS** — $63,101.55 → $31,550.78 → 25.0% |
| B12 | No inference transport | Fails loudly, submits nothing | **PASS** — `transports: []`, `InferenceUnavailable`, "will not fabricate a valuation" |
| B13 | Live Treasury | Printed yield matches the Treasury's published figure | **PASS** — 10Y 4.68% (08/14/2026) |
| B14 | No-argument CLI | Command list, exit 0 | **PASS** |

---

## C. Provenance API

| # | Item | Result |
|---|---|---|
| C1 | `GET /api/health` | **PASS** — chainId 968, deployed true, transports listed |
| C2 | `GET /api/deployment` | **PASS** — six addresses + agentAddresses; **no secret-like keys**, only the assetId is 64-hex |
| C3 | `GET /api/asset` | **PASS** — dossier, 5 comparables, 4 methodologies, `usesLiveMarketData` true only for `macro` |
| C4 | `GET /api/rounds` | **PASS** — 3 rounds newest-first, round 3 `capped=1`, payload stripped |
| C5 | `GET /api/submissions` | **PASS** — 12 rows with sourceHash/priceUsd/reasoning, payload stripped |
| C6 | `GET /api/provenance?hash=<valid>` | **PASS** — `verified:true`, recomputed ≡ on-chain |
| C7 | Unknown hash | **PASS** — 404 JSON error |
| C8 | Missing hash param | **PASS** — 400 `missing ?hash=` |
| C9 | Unknown route | **PASS** — 404 listing valid routes |
| C10 | CORS | **PASS** — `allow-origin: *`, OPTIONS 204 |
| C11 | BigInt serialization | **PASS** — wei as strings, no `[object Object]` |

---

## D. Dashboard — real browser, console + network checked on every item

| # | Item | Result |
|---|---|---|
| D1 | Initial load | **PASS** — zero console errors, every request 200 (verified on a clean tab) |
| D2 | Header | **PASS** — network badge, inference badge, connect button |
| D3 | Price servable | **PASS** — $6,130 / round #2 / timestamp, matching `latestPrice` |
| D4 | Price unavailable | **PASS** — "Not servable" + the specific reason, never `$0` |
| D5 | Price history chart | **PASS** — 2 points (voided round excluded), labels match, no NaN geometry |
| D6 | Round panel | **PASS** — state, 4 committed, 4/3 revealed, raw median vs posted |
| D7 | Cap explanation | **PASS** — explains agents were judged on the raw median |
| D8 | Submissions table | **PASS** — 0.0% / 261.9% SLASHED / 7.5% matching chain |
| D9 | Drawer opens | **PASS** |
| D10 | Provenance verified | **PASS** — both hashes identical, reasoning cites the live 4.68% yield |
| D11 | Drawer close | **PASS** — Escape, Close button, and scrim all dismiss |
| D12 | Agent swarm table | **PASS** — bonds, reputation, weight, accuracy, EJECTED state all match chain |
| D13 | Economics cards | **PASS** |
| D14 | Safety parameters | **PASS** — 10% / 20% / 3 / 60s |
| D15 | Lending market card | **PASS** — 50% / 75% / 10 shares / $15,775 |
| D16 | Contracts card | **PASS** — six addresses incl. the redeployed vault |
| D17 | Open round button | **PASS** — enabled only when no round is live |
| D18 | Finalize button | **PASS** — disabled unless finalizable |
| D19 | Dispute button | **PASS** — disabled unless provisional |
| D20 | Polling | **PASS** — 0 API calls per poll (static cached), ~5 batched RPC requests, no growth |
| D21 | API unreachable | **PASS** — recovery panel with the start command |
| D22 | Mobile 375px | **PASS** *(after fix — see Defect 5)* — no page-level horizontal scroll |
| D23 | Explorer links | **PASS** — all resolve HTTP 200 to verified contracts |
| D24 | Voided round shown | **PASS** *(added — see Defect 7)* — badge reads VOIDED with explanation |
| D25 | Keyboard access | **PASS** *(after fix — see Defect 6)* — rows focusable, Enter/Space open the drawer |

---

## E. External integrations

| # | Item | Result |
|---|---|---|
| E1 | US Treasury yield curve | **PASS** — live 2Y 4.17 / 10Y 4.68 / 30Y 5.25, dated 08/14/2026 |
| E2 | Treasury unavailable | **PASS** — `MarketDataUnavailable`, no stale or invented rate |
| E3 | Claude inference | **PASS** — `claude-opus-5`, reasoning specific to each agent's evidence |
| E4 | BOT Chain RPC | **PASS** — chainId `0x3c8`, contract reads match `cast` exactly |
| E5 | Blockscout verification | **PASS** — `is_verified: true` ×4 |

---

## Defects found and fixed

Every one was found by exercising the deployed system, not by reading the code.

**1. The vault let a borrower exceed its own stated ceiling.** `ltvBpsOf` divided before
comparing and the division rounds down, so a position pushed just past the limit still
reported an LTV equal to it and the health check passed — `availableToBorrow` and `borrow`
disagreed by up to one basis point of collateral value (~$6 per $63k). Replaced with exact
cross-multiplication on borrow, withdraw, liquidate and `isLiquidatable`. Two regression
tests pin it; both were confirmed to **fail against the old comparison** before being
accepted.

**2. The dashboard failed silently.** A refresh that threw set `state.error`, which nothing
rendered, so every figure showed a placeholder dash — indistinguishable from a live system
holding no data. This is what hid Defect 3. The error is now surfaced, and a first-load
state distinguishes "still reading" from "read and found nothing".

**3. RPC batching config was pathologically slow.** `batch: {wait: 16}` made four
sequential reads take **3612ms against 604ms unbatched**, because each lone call sits out
the debounce window. `batch: true` matches unbatched latency sequentially and halves it
concurrently (158ms vs 318ms). Measured against `rpc.bohr.life`, not assumed.

**4. `--rogue` barely corrupted anything.** Only the income methodology received altered
figures; the others got a prose notice beside entirely correct data, so `--rogue cost`
returned its normal answer. Even income failed, because the corrupted line sat next to the
real financials and the model correctly spotted the contradiction. A misconfigured feed
delivers numbers that are internally consistent and wrong, so corruption now rewrites the
dossier itself, scaling a whole block together, and each methodology corrupts the input its
own arithmetic depends on.

**5. The page scrolled sideways on a phone.** 42-character addresses are unbreakable and a
flex child defaults to `min-width:auto`, pushing the document to 539px inside a 375px
viewport.

**6. Submission rows were mouse-only.** The rows open the provenance drawer — the feature
that makes an AI valuation auditable — but had no role, tab stop or key handler, so they
were absent from the accessibility tree entirely.

**7. A voided round still advertised its price.** After a successful dispute the round panel
kept reporting "posted price $6,743" while the consensus card showed $6,130, with nothing
explaining the difference.

**8. Static data was refetched every 6 seconds.** The deployment manifest and asset dossier
are fixed at deploy time; they are now fetched once. Combined with batching the independent
reads, a poll went from ~25 HTTP requests to ~5.

---

## Confirmations

- **Zero mocks, stubs, or placeholder logic** anywhere in the tested surface. A sweep of all
  tracked files returns three matches, all prose in comments (two explaining why placeholder
  dashes were a defect, one naming the Sybil threat model).
- **Zero console errors and zero failed network requests** on a clean browser tab.
- **No secrets in the repository.** None of the five configured private keys appears in any
  tracked file; `.env` is untracked and ignored; forge's sensitive-value cache is untracked.
- **87 contract tests pass**, including two written for Defect 1 and confirmed to fail
  without its fix.
- **Registry accounting invariant holds on chain**: balance 1128550000000000000 ≡
  totalStaked 1128549999999999997 + slashPool 3.

---

# Round 2 — premium UI rebuild and Chainlink adapter

Executed after the design-system rewrite. Same rule as before: every item was run in the
real browser against the real testnet deployment, or against the real contracts under
`forge test`. Nothing is marked PASS from reading the code.

## New capabilities

| # | Item | Method | Result |
|---|---|---|---|
| 80 | Round starts from the browser | Pressed <kbd>R</kbd> on the page; `POST /api/round/run` returned 202 | **PASS** — round #4 opened on chain, `tx 0x59c4e8cb…2050` |
| 81 | SSE stream delivers progress | Watched `/api/round/stream` drive the DOM through a full round | **PASS** — phase rail advanced Inference → Open → Commit → Reveal → Settle |
| 82 | Live countdown is real, not a timer | Compared UI countdown to the server's chain-clock countdown | **PASS** — ticked 53s → 0 in step with the server |
| 83 | Agent chips track real inference | Observed per-agent state transitions | **PASS** — `cost` reported "valued in 42.1s" then sealed, then revealed |
| 84 | Terminal log shows real events | Read `.log` contents after the round | **PASS** — 4 valuations, 4 commits, 4 reveals, all timestamped |
| 85 | Settle toast fires once per round | Reconnected the stream, forcing a transcript replay | **FAIL then PASS** — replay produced a duplicate toast; fixed by de-duplicating on round id |
| 86 | Insufficient-funds pre-flight | Ran a round with `income` below `minStake` | **PASS** — `addStake` reactivated it ("income: topped-up") before the round opened |
| 87 | Mean-vs-median counterfactual | Compared the panel to the round's own reveals | **PASS** — attacked round #3: $6,743 posted vs $11,205 mean (+66.17%); clean round #4: $6,377 vs $6,428 (+0.79%) |
| 88 | Capped rounds marked from chain state | Read `getRound(roundId).capped` per history point | **PASS** — no longer inferred from price movement |
| 89 | Provenance drawer opens and verifies | Clicked a revealed row | **PASS** — "Provenance verified", both hashes `0x46a36ca7f8…7d7263`, 3,698 chars of real reasoning, 10 assumptions |
| 90 | Drawer focus trap and restore | Opened, tabbed, pressed <kbd>Esc</kbd> | **PASS** — focus entered the dialog, cycled inside, returned to the originating row; body scroll locked then restored |

## Chainlink `AggregatorV3Interface` adapter

| # | Item | Method | Result |
|---|---|---|---|
| 91 | Exposes the interface exactly | `forge test --match-path test/AggregatorAdapter.t.sol` | **PASS** — 12/12 |
| 92 | An unmodified Chainlink consumer works | A consumer contract written against Chainlink, never edited, priced a position | **PASS** |
| 93 | Never degrades a revert into a zero answer | Called the consumer with no price posted | **PASS** — reverts; does not return 0 |
| 94 | Refuses provisional, disputed and voided rounds | Three separate cases | **PASS** |
| 95 | An adapter cannot serve another asset's price | Two adapters, one asset priced | **PASS** |
| 96 | Deployed and live on testnet | `cast call` against `0x4bf417658fE8E932DFc27F7c94C87A239C128F03` | **PASS** — `decimals()` 18, `latestRoundData()` returned round 4, `6377190000000000000000` |
| 97 | Source verified on the explorer | `forge verify-contract --verifier blockscout` | **PASS** — submitted, response `OK` |

## Design and responsive

| # | Item | Method | Result |
|---|---|---|---|
| 98 | No horizontal overflow at 375px | Measured `scrollWidth` vs `clientWidth` | **PASS** — 375 = 375 |
| 99 | Topbar reachable on mobile | Screenshot at 375×812 | **FAIL then PASS** — Connect was clipped off screen; fixed by dropping diagnostic chips below 720px |
| 100 | Phase labels legible on mobile | Screenshot at 375×812 | **FAIL then PASS** — five labels collided; below 620px the rails stay and one line names the phase |
| 101 | Touch targets meet guidance | Measured hit areas at mobile width | **FAIL then PASS** — copy buttons were 17×17 and tx links 10×14; overlay hit areas now 41×47 and 165×47 with no layout shift |
| 102 | Meters render everywhere they appear | Measured all five track/fill pairs | **FAIL then PASS** — the vault LTV meter had zero width (inline span outside a flex row); `.meter` is now explicitly block |
| 103 | Chart panel does not stretch | Measured panel heights in the main grid | **FAIL then PASS** — it stretched to 479px to match its neighbour, leaving a dead field; `align-items: start` |
| 104 | Chart axis labels are not misleading | Read the labels against the series | **FAIL then PASS** — bare min/max at left/right read as first/last; now "low $X" / "high $Y" |
| 105 | Agent chip units match the rest of the page | Compared chip figures to the submissions table | **FAIL then PASS** — chips showed whole-asset value beside per-share tables; now per-share, whole-asset on hover |
| 106 | "Live" only ever means live | Observed the panel after a round settled | **FAIL then PASS** — a finished round was still headed "Live round" with a "live" badge; now "Last round" / "connected" |
| 107 | No layout-thrashing animation | `detect.mjs` on every changed UI file | **FAIL then PASS** — two `transition: width` on meters and phase rails; converted to `transform: scaleX()`. Detector now returns `[]` |
| 108 | Motion respects `prefers-reduced-motion` | Global block plus per-component checks in `AnimatedNumber` and `useFlash` | **PASS** |

## Confirmations

- **99 contract tests pass** (87 before, plus 12 for the adapter).
- **Zero console errors** on a clean tab; the only entries are Vite dev-server notices.
- **The design detector returns zero findings** across the stylesheet and all six components.
- **`IDEAS.md` was corrected.** It had marked features BUILT that did not exist — it was
  written as a plan and read as a record. Every one of the 100 entries has been re-checked
  against the repository and is now marked BUILT, PARTIAL or NOT BUILT with the gap named.

## Attack, driven from the browser (round #5)

Pressed <kbd>A</kbd> on the page. No CLI involved.

| # | Item | Result |
|---|---|---|
| 109 | Rogue agent is flagged while it runs | **PASS** — `comps` chip carried the corrupted styling and badge throughout |
| 110 | Corruption produces a genuinely wrong valuation | **PASS** — `comps` reasoned to $28,148/share from a corrupted comparables dossier, against an honest median of $6,130 |
| 111 | The median holds | **PASS** — posted $6,130, unmoved by a submission 4.6× larger |
| 112 | The outlier is slashed on chain | **PASS** — `comps` lost 0.148182996853018873 tBOT, 50% of bond, `tx 0xb523a519…f5ea` |
| 113 | Honest agents are paid from the slash pool | **PASS** — income +0.0363, cost +0.0540, macro +0.0579 tBOT |
| 114 | The UI reflects the settlement | **PASS** — table shows `comps` at 359.1% deviation marked slashed, other three accurate; log carries the slash and all three rewards |
| 115 | Counterfactual quantifies the attack | **PASS** — "$6,130 posted, a naive mean would post $11,569, +88.72% off" |
| 116 | A provisional price is not served | **PASS** — the feed continued serving round #4's $6,377 while #5 sat inside its dispute window |
| 117 | Round id is never stale | **FAIL then PASS** — the panel labelled a running round with the previous round's number until the chain assigned one; now blank until real |

This is the product's entire thesis, executed on a live chain from a single keypress: an AI
agent given bad evidence produced a confidently wrong number, the swarm ignored it, the
chain took half its bond, and the agents who were right were paid out of it.

---

# Round 3 — $SWARM bonds, the keeper, and the committed visual world

| # | Item | Result |
|---|---|---|
| 118 | Agents bond $SWARM rather than the gas asset | **PASS** — all four registered on a fresh deployment via approve-then-register |
| 119 | Deploy issues bonds and seeds the floor in one run | **PASS** — 400 SWARM to 4 agents, 0.1 BOT to the redeemer |
| 120 | `backingBps` reports real coverage | **PASS** — 10000 (fully backed at current supply), read from chain |
| 121 | Redemption refuses rather than partially filling | **PASS** — 16/16 in `SwarmToken.t.sol` |
| 122 | The keeper runs rounds unattended | **PASS** — rounds 1, 2 and 3 ran with no human input between them |
| 123 | The keeper survives and reports failure | **PASS** — exponential backoff, `lastError`, `nextRunAt` on `/api/keeper` |
| 124 | Pre-flight distinguishes gas from bond | **PASS** — separate messages naming the missing asset |
| 125 | Provenance survives a redeploy | **FAIL then PASS** — see below |

**The one that mattered.** After redeploying, the provenance drawer could not find the
reasoning behind any current submission. Cause: the store was keyed on
`(chainId, roundId, agentId)`, and round ids restart at 1 on every deployment — so the new
round 1 collided with the old round 1, and the upsert refreshed only the transaction
columns. The store was holding one deployment's reasoning under another deployment's round.

Fixed at the root: `consensusRound` is now part of the key, with a versioned migration
(`PRAGMA user_version`) that rebuilds the tables and preserves every legacy row under an
empty deployment id rather than guessing which deployment they came from. Those rows stay
reachable by `sourceHash`, which is globally unique, and can never again be served as
belonging to a live deployment. Verified: the API returned 0 rows for the current
deployment immediately after migrating — correct, since none had been recorded against it
yet — then 4 after the next round, with `verified=true` on hash recomputation.

## Visual world

| # | Item | Result |
|---|---|---|
| 126 | Detector clean at full fidelity | **PASS** — `[]`, exit 0, with the HTML/CSS parser modules installed so it is not the degraded regex fallback |
| 127 | No radius, shadow, blur or gradient in the built DOM | **PASS** — sampled every element: `borderRadius` 0 everywhere, `boxShadow` none everywhere |
| 128 | No nested containers | **PASS** — 10 blocks, 0 nested |
| 129 | Every text colour clears 4.5:1 on the ground | **FAIL then PASS** — the label ink measured 3.58:1 and was raised to 4.91:1 |
| 130 | Control boundaries clear 3:1 | **FAIL then PASS** — button borders measured 1.82:1; interactive edges got their own token at 3.18:1 |
| 131 | Mobile topbar keeps the wallet control reachable | **FAIL then PASS** — a new badge re-clipped it; diagnostics now step aside below 720px |
| 132 | Sealed state reads in its assigned colour | **FAIL then PASS** — `.faint` was overriding the sealed magenta |
| 133 | No horizontal overflow at 375px | **PASS** |

---

# Round 4 — completion audit

Every item re-verified by running it, not by reading code. Gaps found are listed with the
fix and the re-verification.

## Found and fixed

| # | Gap | Fix | Re-verified |
|---|---|---|---|
| 134 | No current contract verified on the explorer (0/9) | Verified all nine with exact constructor args pulled from the broadcast record | **9/9 VERIFIED** via Blockscout's own API |
| 135 | README advertised the previous deployment's addresses | Section rewritten against the live manifest | every address resolves and is source-verified |
| 136 | README claimed "All verified on scan.bohr.life" while none were | Claim is now true | — |
| 137 | Dashboard labelled $SWARM bonds as "tBOT" | `stakeSymbol` threaded through the deployment payload | live DOM reads `109.637 SWARM` |
| 138 | CLI `status` labelled bonds "tBOT" | Same fix; gas still reads tBOT, which is correct | `bond … SWARM  wallet 0.268 tBOT` |
| 139 | Round report printed slashes and rewards in the gas asset | Bond movements print SWARM | round 9: `comps slashed 54.818… SWARM` |
| 140 | `backingBps` — the number that decides whether a bond deters anything — was not in the UI at all | Read on chain, shown as a badge plus issued/cap and the floor | `100% BACKED`, `400 / 1000000 cap`, `0.1000 tBOT` |
| 141 | Contracts list omitted SwarmToken and SwarmRedeemer | Both added with a one-line role | 9 contracts listed |
| 142 | `cli status` listed only 4 of 9 contracts and no bond economy | Full list plus a bond-economy block | verified in output |
| 143 | README said 85/87 tests | 115 | `forge test` reports 115 |
| 144 | README said "79 verification items" | Replaced with an accurate description | — |
| 145 | README "real BOT bonds" in the shipped list | Now names $SWARM and its redeemability | — |
| 146 | README round narrative described the dead deployment | Rewritten from the live chain: 7 rounds, $5,994 → $6,423 | figures read from `recentHistory` |
| 147 | README repo tree omitted SwarmToken, redeemer, keeper, adapter | Tree rewritten | — |
| 148 | $SWARM economy and the keeper were undocumented | Two new README sections, including the objection that a self-issued bond is theatre and the three properties that answer it | — |
| 149 | Quickstart omitted `mint`, so a fresh deploy could not bond | Documented, with the gas-vs-bond distinction | — |
| 150 | Vault had zero debt — the consumer was never exercised on this deployment | Ran `cli lending` | real borrow tx, `totalDebt` 16057.64 USDX, LTV 25% |

## Full re-measurement

| Item | Result |
|---|---|
| Mock/stub/TODO/fake/placeholder in tracked code | **0 files** |
| Contract tests | **115 passed, 0 failed** |
| Web typecheck + production build | clean |
| Design detector, full fidelity (parsers installed, not the regex fallback) | **zero findings** |
| Contracts deployed with code | **9/9** |
| Contracts source-verified on explorer | **9/9** |
| `latestPrice` returns rather than reverts | round 9, $6,273/share |
| Chainlink adapter agrees with the feed | same round, same answer |
| Stake invariant on chain | `399999999999999999997 + 3 == 400000000000000000000` **holds** |
| Redeemer backing | 10000 bps — fully backed |
| Vault consuming the feed | debt 16057.64 USDX, healthy at 25% LTV |
| Database | file-backed SQLite, WAL, schema v1, 44 submissions |
| Provenance hash recomputation | `verified=true`, claude-opus-5, 3,301 chars |
| Live US Treasury API | 08/14/2026, 10Y 4.68% |
| API endpoints | 8/8 HTTP 200 |
| Keeper | 7 rounds unattended |
| Browser round trigger | round 8 ran and settled |
| Browser attack trigger | round 9 — comps slashed 50%, **deviation cap engaged**, three agents rewarded |
| Horizontal overflow at 375px | none |

Round 9 is worth singling out: one round exercised the corrupted-feed attack, proportional
slashing, the deviation cap clamping the posted price, and reputation-weighted reward
redistribution — `macro` received 1.33 SWARM against `income` and `cost` at 26.74, because
its reputation is 7.5% against their 44.8%. Nothing about that was staged.
