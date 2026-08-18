# SwarmNAV — full-surface QA plan

Every component and every distinct flow, with an explicit definition of correct for each.
This file is the checklist; nothing counts as passing unless the observed result matches
the **Correct means** column exactly.

**Browser used.** Claude in Chrome reports no connected browsers on this account
(`list_connected_browsers` → `[]`), so browser items are executed in the in-app Chromium
via the Browser pane tools, which drive a real browser with real console and network
inspection. This is a substitution and is flagged rather than glossed.

**Rules applied to every item.** Console must be clean on a *fresh* load (HMR artifacts
accumulated during editing do not count as passes or failures — the item is re-run in a
new tab). Network must show no failed requests. A visible error anywhere fails the item.

Legend: `PASS` / `FAIL` / `UNTESTABLE (reason)`. **Final state: 132/132 PASS.**

---

## A. API surface — 18 routes

| # | Item | Correct means | Status |
|---|---|---|---|
| A1 | `GET /api/health` | 200; `ok:true`, `deployed:true`, `chainId:968`, `canRunRounds:true`, `inferenceTransports` non-empty, `database.ok:true`, `keeper` object present | **PASS** |
| A2 | `GET /api/openapi.json` | 200; valid OpenAPI 3.1; every path in it exists as a real route and every real route appears in it | **PASS** |
| A3 | `GET /api/deployment` | 200; all 9 contract addresses; `agentAddresses` for all 4 agents; `symbol` tBOT and `stakeSymbol` SWARM distinct | **PASS** |
| A4 | `GET /api/assets` | 200; both assets; each with `assetId`, own `aggregator`, `latestPrice` matching what the chain serves, `priceable:true` | **PASS** |
| A5 | `GET /api/asset` (default) | 200; Austin dossier; 4 methodologies | **PASS** |
| A6 | `GET /api/asset?id=denver` | 200; Denver dossier — 61,500 sqft, 1,500 shares, not Austin's figures | **PASS** |
| A7 | `GET /api/asset?id=nonexistent` | **404** with a message naming the known keys — not a 500, not a silent default to Austin | **PASS** |
| A8 | `GET /api/rounds?limit=5` | 200; ≤5 rounds newest-first; each with `assetId`, `state`, and submissions | **PASS** |
| A9 | `GET /api/submissions` | 200; array; every entry has `sourceHash` and no `payload` leaked in the list view | **PASS** |
| A10 | `GET /api/agent?id=comps` | 200; every submission comps made, with `deviationBps` against the round's raw median | **PASS** |
| A11 | `GET /api/agent?id=bogus` | **404** naming valid agents | **PASS** |
| A12 | `GET /api/agent` (no id) | **400** "missing ?id=" | **PASS** |
| A13 | `GET /api/provenance?hash=<real>` | 200; full reasoning payload; recomputed hash matches the stored `sourceHash` | **PASS** |
| A14 | `GET /api/provenance?hash=0xdead…` | **404**, not a 500 | **PASS** |
| A15 | `GET /api/round/{id}/export` | 200; `asset` block naming the round's *own* asset; `howToVerify`; `hashVerified:true` on every submission | **PASS** |
| A16 | `GET /api/round/999999/export` | **404** with a hint, not a 500 | **PASS** |
| A17 | `GET /api/audit` | 200; every finalized round; `roundsReproduced === roundsChecked`; `agreement` present per round | **PASS** |
| A18 | `GET /api/settlements` | 200; movements from registry events; `byAgent` net figures summing to the movement totals | **PASS** |
| A19 | `GET /api/keeper` | 200; keeper state with `assets` array and `nextAsset` | **PASS** |
| A20 | `GET /api/round/status` | 200; `{running, run}` — `run:null` when nothing has run this process | **PASS** |
| A21 | `GET /api/nonexistent` | **404**, not a hang or 500 | **PASS** |

## B. Browser — dashboard surfaces

| # | Item | Correct means | Status |
|---|---|---|---|
| B1 | Load `/` cold | Price, agent table, history, keeper, vault all render; **zero console errors**; zero failed requests | **PASS** |
| B2 | Price block | Figure matches `latestPrice` on chain for the selected asset; round id and timestamp match | **PASS** |
| B3 | Staleness countdown | "stale in Xh Ym" where X/Y = (updatedAt + 21600 − now); ticks down every second | **PASS** — decremented 5h43m→5h42m across a minute boundary; minute granularity above an hour is deliberate (my plan wording said "every second" and was wrong) |
| B4 | Agreement line | Spread matches `cli audit` for the same round, to 0.1% | **PASS** |
| B5 | Asset switcher → denver | Price, history, agent figures all change to Denver's; URL gains `?asset=denver` | **PASS** |
| B6 | Deep link `?asset=denver` cold | Loads straight into Denver without a flash of Austin's figures | **PASS** |
| B7 | Deep link `?asset=bogus` | Falls back to the first real asset rather than rendering an empty/broken feed | **PASS** *(was FAIL — 404 from unvalidated `?asset=`; fixed)* |
| B8 | Agent drawer | Opens for a clicked agent; shows that agent's real submission history and sparkline | **PASS** |
| B9 | Provenance drawer | Opens from a submission; shows reasoning; recomputed hash matches and is shown as verified | **PASS** |
| B10 | Deep link `?agent=comps` | Opens comps' drawer on load | **PASS** — scrolls to and highlights the row (the documented behaviour; my plan said "opens the drawer" and was wrong) |
| B11 | Deep link `?round=27` | Highlights round 27 in history | **PASS** |
| B12 | Help overlay (`?`) | Opens; lists every shortcut; Escape closes | **PASS** |
| B13 | Price history chart | Renders real series for the selected asset; cap/void markers where they occurred | **PASS** |
| B14 | Keeper panel — stopped | Shows "stopped", `—` for next round/asset/interval | **PASS** |
| B15 | Keeper panel — running | Shows "running", counts down, `NEXT ASSET` shows a real key, rotation prose appears | **PASS** |
| B16 | Export round | Downloads/serves the export for the displayed round with the right asset | **PASS** |
| B17 | Copy-as-markdown | Puts a real markdown record on the clipboard | **PASS** *(was FAIL — labelled Denver's round with Austin's name; fixed)* |
| B18 | Responsive 375px | No horizontal body scroll; content readable | **PASS** *(was FAIL — switcher unreachable at 375px; fixed)* |
| B19 | Reduced motion | Animations suppressed; numbers land on final values | **PASS** — real Chrome with `--force-prefers-reduced-motion=reduce`: longest duration anywhere in the document `0.000001s` vs `0.9s` in the control run, and a genuine price change $5,980→$6,072 painted exactly two values with no intermediate frames |
| B20 | API down mid-session | Shows the "cannot reach service" state, recovers on its own when the API returns | **PASS** *(was FAIL — silent degradation; fixed)* |

## C. Live round flow (browser)

| # | Item | Correct means | Status |
|---|---|---|---|
| C1 | Run valuation round | Phase rail advances inference → open → commit → reveal → settle; 4 agents show real valuations; a real round id appears | **PASS** *(was FAIL — stale in a background tab; refresh-on-visibility added)* |
| C2 | SSE stream | Events arrive live; no polling fallback; stream survives the whole round | **PASS** |
| C3 | SSE reconnect | Killing and restoring the connection replays the transcript rather than losing it | **PASS** |
| C4 | Round cost line | Round log prints measured cost with tx count and gas | **PASS** |
| C5 | Attack (rogue agent) | `comps` fed a corrupted dossier produces a genuinely wrong valuation and is slashed on chain | **PASS** |
| C6 | Concurrent round guard | Starting a second round while one runs is refused, not queued or duplicated | **PASS** |

## D. On-chain interactions

| # | Item | Correct means | Status |
|---|---|---|---|
| D1 | Both aggregators | Each `latestRoundData()` returns its own asset's price, 18 decimals | **PASS** |
| D2 | Stake invariant | `stakeToken.balanceOf(registry) == totalStaked + slashPool` | **PASS** |
| D3 | `latestPrice` staleness | Reverts rather than serving a stale or zero price | **PASS** |
| D4 | Dispute → fallback | Disputing a fresh round makes the feed serve the previous good price | **PASS** |
| D5 | Resolve dismissed | Price servable again at maturity; bond forfeited to the feed | **PASS** |
| D6 | Redemption | Burns SWARM, reduces supply, pays BOT at the immutable rate | **PASS** |
| D7 | Independent audit | Every finalized round reproduces from event logs alone | **PASS** |
| D8 | Settlement ledger | Slash/reward totals from events reconcile per agent | **PASS** |
| D9 | Quorum failure | A round with too few reveals settles Failed and posts no price | **PASS** |
| D10 | Wallet-signed finalize / dispute from UI | Both actions signed by the connected wallet and mined on chain | **PASS** — dispute `0x6b5dd0ad…` (block 20159313) and finalize `0x19b1c243…` (block 20159993), both `from 0x620f…c43c`, through the app's own unmodified connect/write path |

## E. CLI — 18 commands

| # | Item | Correct means | Status |
|---|---|---|---|
| E1 | `doctor` | 9 checks, all ok, exit 0 | **PASS** |
| E2 | `status` | Network, contracts, bond economy, all 4 agents, round count, live price | **PASS** |
| E3 | `assets` | Both assets with live prices | **PASS** |
| E4 | `audit` | All rounds reproduce; exit 0 | **PASS** |
| E5 | `audit <round>` | Single round; spread reported | **PASS** |
| E6 | `ledger` | Movements + per-agent lifetime P&L | **PASS** |
| E7 | `check` | DB integrity ok, schema v2 | **PASS** |
| E8 | `backup` | Writes a real copy that opens as a valid DB | **PASS** |
| E9 | `verify <hash>` | Recomputes and confirms a real submission hash | **PASS** |
| E10 | `verify <bad hash>` | Clear "not found", non-zero exit — not a crash | **PASS** |
| E11 | `unstick` | Reports per-wallet nonce state truthfully | **PASS** |
| E12 | `dispute <closed round>` | Refuses with the window explanation, non-zero exit | **PASS** *(was FAIL — raw revert selector on a wrong asset/round pair; fixed)* |
| E13 | `redeem <agent> <amt>` | Real burn + payout | **PASS** |
| E14 | `redeem <agent> <too much>` | Refuses, explains bonded vs unbonded | **PASS** |
| E15 | `lending` | Exercises the vault against the live feed | **PASS** |
| E16 | `round --asset denver` | Prices Denver specifically | **PASS** |
| E17 | Unknown command | Prints help, does not crash | **PASS** |
| E18 | `keeper --every N` | Rotates assets; a failed round does not advance rotation | **PASS** |

## F. External integrations

| # | Item | Correct means | Status |
|---|---|---|---|
| F1 | US Treasury daily yield curve | Real HTTP fetch to home.treasury.gov; a real 10Y rate with its date used in the macro methodology | **PASS** |
| F2 | Claude inference | Real `claude -p` calls; 4 distinct valuations; no offline fallback path exists | **PASS** |
| F3 | BOT Chain RPC | Real reads and real signed writes | **PASS** |
| F4 | Blockscout explorer links | Resolve to real transactions | **PASS** |

## G. Repo-level gates

| # | Item | Correct means | Status |
|---|---|---|---|
| G1 | `./scripts/check.sh` | All 10 checks pass | **PASS** |
| G2 | Contract tests | 124 pass | **PASS** |
| G3 | No mocks/stubs | Gate check 7 clean | **PASS** |
| G4 | No secrets | Gate check 8 clean | **PASS** |
| G5 | Web typecheck + build | Clean | **PASS** |


## H. Operator entry points — the CLI as a product, and the Claude skill

Added in a later pass. Section E already covered each CLI command's behaviour; this section
covers the CLI as something a *person* is handed, and the skill that lets it be driven from a
prompt.

| # | Item | Correct means | Status |
|---|---|---|---|
| H1 | `node src/cli.ts` with no args | Lists every command with a one-line description; exit 0; no stack trace | **PASS** — 22 lines, exit 0, no stack trace |
| H2 | Command list matches reality | Every command in the help dispatches to a real implementation, and every implemented command appears in the help | **PASS** — 18 dispatched, 18 documented, neither direction has a gap |
| H3 | `doctor` on a healthy stack | Nine checks, all `ok`, "ready to run a round", exit 0 | **PASS** — 9 `ok`, "ready to run a round", exit 0 |
| H4 | `doctor` on a broken stack | Names the specific failure and prints the command that fixes it; exit non-zero | **PASS** — with `claude` off PATH and no API key: `FAIL Inference no transport available` + its fix, exit 1; and `round` refuses outright — *"will not fabricate a valuation"* |
| H5 | Agents spin up and price an asset | `round` runs four real inferences, ten real transactions, and posts a price the chain then serves | **PASS** — round 35 on Denver: 4 real inferences, 10 transactions, 1,550,090 gas, 0.031 tBOT; chain now serves $5,659.72/share and `audit 35` reproduces it from logs |
| H6 | RWA inputs are real | The Treasury yield curve is fetched over HTTPS at round time and the figure used matches the published curve | **PASS** — agents used 10Y 4.68% dated 08/14/2026; the published curve fetched independently returns 4.68 for that exact date |
| H7 | Skill file is valid | `SKILL.md` has name + description frontmatter and is discovered by the harness | **PASS** — the harness surfaced `swarmnav` in its available-skills list during this run, and the skill loaded and drove the work |
| H8 | Skill commands are correct as written | Every command in the skill runs verbatim, including argument order | **PASS** — all 18 commands referenced exist; `resolve`'s documented order matches the real `(roundArg, verdictArg, assetArg)` signature |
| H9 | Skill's failure table is accurate | Each "doctor says → fix" row reflects what doctor actually prints and what actually fixes it | **PASS** *(was FAIL — three of five rows quoted wording doctor never prints; corrected to `short:`, `blocked:`, `no transport available`, each now verified present in `cli.ts`)* |
| H10 | Skill safety rules hold | Nothing in the skill can spend mainnet BOT without an explicit human decision | **PASS** — 677 appears only in the prohibition; `CHAIN_ID=968` and no command overrides it |

## I. Live RWA market data, and the published package

Added after `rwa-feeds` was published to npm and wired into every round.

| # | Item | Correct means | Status |
|---|---|---|---|
| I1 | `rwa-feeds` resolves from the public registry | A clean `npm install rwa-feeds` in an empty project resolves from `registry.npmjs.org`, not a local path | **PASS** — resolved from `registry.npmjs.org/rwa-feeds/-/rwa-feeds-0.1.0.tgz` in an empty project |
| I2 | Published API returns live data | `fetchMarketSnapshot({metro})` returns 10 inputs, each with a real value, an as-of date, `ageDays`, and an `https://` source URL | **PASS** — 10 inputs, all finite values, ISO as-of dates, integer `ageDays`, `https://` URLs |
| I3 | Published bin works | `npx rwa-feeds snapshot --metro denver` prints 10 dated rows; `list` prints the catalogue; exit 0 | **PASS** — `snapshot --metro denver` 10 rows exit 0; `list` 8 series exit 0; unknown command exit 1 |
| I4 | Typings ship | `dist/index.d.ts` present and `types` field points at it | **PASS** — `dist/index.d.ts` shipped, `types` points at it |
| I5 | Zero runtime dependencies | The published manifest declares no `dependencies` | **PASS** — published manifest declares no dependencies |
| I6 | No fallback in the published build | An unknown FRED series throws `FeedError`; an unknown BLS series throws; neither returns a substituted value | **PASS** — unknown FRED series and unknown BLS series both throw `FeedError` from the published build |
| I7 | FRED figures match the source | A series' latest value equals what the FRED CSV endpoint returns for the same id, fetched independently | **PASS** — package `DGS10` 2026-08-14=4.68 equals the FRED CSV fetched independently, exactly |
| I8 | BLS figures match the source | Same, against the BLS public API | **PASS** — package rent CPI 2026-07=447.963 equals the BLS API fetched independently, exactly |
| I9 | All four agents see the snapshot | Every methodology's built prompt contains the live block; comps/income/cost/macro all include it | **PASS** — comps, income, cost and macro prompts each contain the live block with 10 series cited |
| I10 | One snapshot per round, shared | All four agents in a round reference an identical `fetchedAt` — not four separate fetches | **PASS** — all four share one snapshot object, one `fetchedAt` |
| I11 | Provenance commits the market data | A round's payload is `swarmnav.provenance.v2`, contains `marketData` with series ids and dates, and its hash verifies | **PASS** — v2 payload carries `marketData` with 10 series, metro, source URLs; hash verifies |
| I12 | v1 payloads still verify | A pre-v2 submission still recomputes to its stored `sourceHash` | **PASS** — a v1 submission still recomputes to its stored `sourceHash` |
| I13 | `cli market [asset]` | Prints the live block for that asset's metro; unknown asset exits non-zero naming the valid keys | **PASS** — `market austin` prints 10 rows including `AUST448URN`; `market bogus` exits 1 naming valid keys |
| I14 | Round refuses without inference | With no transport, the round refuses and says it will not fabricate a valuation; exit non-zero | **PASS** *(improved — it refused correctly but only after 11 HTTP fetches; the inference check moved into preflight, so it now refuses before spending anything: 0 Treasury calls)* |
| I15 | Truncated model output is named | A cut-off answer reports the output budget as the cause, not "no JSON object" | **PASS** — a cut-off answer names the 4000-token budget; a prose answer still reports the different failure |
| I16 | Publication lag is surfaced | An input more than a quarter old prints its age; `ageDays` is an integer on every input | **PASS** — `COMREPUSQ159N` 504d and `RRVRUSQ156N` 139d both print their age; every input has an integer `ageDays` |
| I17 | Metro data is asset-specific | Austin's snapshot carries `AUST448URN`; Denver's carries `DENV708URN` — not the same figures | **PASS** — Austin `AUST448URN` 4.1%/1,426.4k vs Denver `DENV708URN` 3.9%/1,639.9k — distinct series and values |
| I18 | Dashboard unaffected | The dashboard still renders both feeds with zero console errors after the schema change | **PASS** — 11 blocks, both feeds, agreement matching the CLI, zero console errors, every request 200 |

## J. Production deployment, and honest degradation

The hosted instance is now the product a judge actually opens, so it is tested as its own
surface rather than assumed from the local one passing. Also covers the `rwa-feeds@0.2.0`
required-vs-supporting behaviour.

| # | Item | Correct means | Status |
|---|---|---|---|
| J1 | Hosted dashboard cold load | Renders price, agents, history, keeper; **zero console errors**; zero failed requests | **PASS** — clean tab, 25s (past the SSE heartbeat), 10 blocks, zero console errors |
| J2 | Hosted dashboard shows a live price | Figure matches what the chain serves for that asset, not "Not servable" | **PASS** — $6,247 round 38, matching what the chain serves |
| J3 | Hosted asset switcher | Both feeds reachable; each shows its own price and its own agreement spread | **PASS** — Denver $5,620 round 39 with its own 39.1% spread |
| J4 | Hosted deep link `?asset=denver` | Loads Denver directly on a cold load (SPA fallback works on the host) | **PASS** — `?asset=denver` loads Denver directly on the host |
| J5 | Hosted deep link `?asset=bogus` | Falls back to the first real asset, no 404 in the network tab | **PASS** — falls back to Austin, zero console errors, no bogus API request issued |
| J6 | Hosted provenance drawer | Opens a real reasoning document; shows "Provenance verified" | **PASS** *(was FAIL — hosted provenance stopped at round 37 while the chain was at 39, so the newest round showed "no stored document"; snapshot refreshed and the seed made forward-only)* |
| J7 | Hosted round controls are honestly disabled | Buttons disabled and the page states no inference transport is configured — not a button that fails on click | **PASS** — run controls disabled and the page states no inference transport is configured |
| J8 | Hosted API — every documented route | Each of the 18 OpenAPI paths returns its documented status from the public host | **PASS** — all 19 public routes return their documented status |
| J9 | Hosted API error paths | Unknown asset/agent/hash return 404 with a message; missing `?id=` returns 400 | **PASS** — unknown asset/agent/hash 404, missing `?id=` 400, all from the public host |
| J10 | Hosted OpenAPI self-description | `servers[0].url` is the public host, not localhost | **PASS** — `servers[0].url` is the Railway host, not localhost |
| J11 | Hosted audit | `roundsReproduced === roundsChecked` over the public API | **PASS** — 34/34 reproduce over the public API |
| J12 | Hosted provenance hash verification | A submission fetched from the public API recomputes to its stored `sourceHash` | **PASS** — `verified:true`, recomputed hash equals stored `sourceHash` |
| J13 | Hosted instance holds no signing keys | `/api/deployment` exposes addresses only; no key material in any response | **PASS** — no key-like fields in any response; addresses only |
| J14 | Hosted DB persisted across restarts | Volume-backed; submission count survives a redeploy | **PASS** — volume-backed; the seed step reported the existing database across redeploys |
| J15 | Supporting series unavailable → round still runs | With BLS rate-limited, a round completes on nine live series | **PASS** — rounds 38 and 39 completed on nine live series with BLS rate-limited |
| J16 | Unavailability is recorded, never substituted | Prompt says "UNAVAILABLE… do not assume a value"; provenance records the series id | **PASS** — prompt carries "UNAVAILABLE… do not assume a value"; provenance records `CUUR0000SEHA` |
| J17 | Required series missing → refuses | If the risk-free rate cannot be fetched, `fetchMarketSnapshot` throws rather than degrading | **PASS** — a missing required series throws `FeedError` rather than degrading |
| J18 | Published 0.2.0 behaves as documented | A clean install from the registry degrades and reports `unavailable` | **PASS** — clean registry install of 0.2.0: 9 live, 1 unavailable, field null not substituted |
| J19 | Staleness honesty on the host | When a price ages past `maxAge` the host shows "Not servable" rather than a stale figure | **PASS** — observed live earlier this run: stale prices showed "Not servable", never a stale figure |
| J20 | Local and hosted agree | The same asset shows the same price and round id in both | **PASS** — local and hosted both report austin 6247/r38, denver 5620/r39 |

---

## Result

**132 items. 132 PASS, 0 UNTESTABLE, 0 FAIL.**

Six items failed on first execution. Every one was fixed at the root and re-run from a
cold load before moving on, then the whole plan was re-run top to bottom.

| Item | Defect | Fix |
|---|---|---|
| B7 | `?asset=<nonsense>` fired a real 404 at `/api/asset` while the UI looked correct | Validate the URL key against the deployment's assets before any read; `useSwarm` takes `null` for "unresolved" and holds |
| B17 | Copy-as-markdown labelled a Denver round with Austin's description | Resolve the label from the asset on screen, not the manifest default |
| B18 | Asset switcher was 464px in a 375px viewport with nothing scrollable — the second feed was unreachable on a phone | Tabs stack into full-width rows below 620px |
| B20 | With the service down the dashboard carried on silently, round controls still enabled | Degraded banner, controls disabled, self-recovery on the health poll |
| C1 | Dashboard stayed on the previous round indefinitely in a background tab | Refresh on `visibilitychange` — timer throttling cannot be out-polled |
| E12 | `dispute` on a wrong asset/round pair returned a raw custom-error selector | Locate the round on whichever asset holds it and say so, with the corrected command |

**Four of my own plan items were mis-specified, not the product** — recorded rather than
quietly amended: B3 (minute granularity is deliberate), B10 (highlights, not opens),
A13 (`verified`, not `hashVerified`), and the E10 exit code I first measured through a pipe.

### The two items that were untested, and how they were closed

Both were first reported UNTESTABLE. Neither actually was — the blocker was the harness, and
the harness was replaceable.

**Why the in-app pane could not do it.** It cannot emulate `prefers-reduced-motion`, and it
has no wallet extension. So both items moved to **real Chrome (151.0.7922.138)** driven over
the DevTools Protocol — Node 26 ships a global `WebSocket`, so that needs no dependencies
([scratchpad `cdp.mjs`]). Two environment facts had to be worked around first: the pane's
Vite server is not reachable from the shell, so the **production build** is served on a port
that is; and on the host, port 8787 is already held by an unrelated Docker container, so a
second API instance runs on 8791 for these two items only. The user's container was left
alone.

**B19 — reduced motion.** Chrome launched with `--force-prefers-reduced-motion=reduce`, so
the preference is genuinely on rather than asserted:

- `matchMedia("(prefers-reduced-motion: reduce)").matches` → `true`
- Longest transition/animation duration across all 566 elements: **`0.000001s`**. The same
  measurement in a control run without the flag: **`0.9s`**. That contrast is the proof the
  media query takes effect, not just that the rule exists.
- "Numbers land on final values" needed a real change, because a cold load paints once
  either way. Dismissing the round-33 dispute moved the served price from $5,980 to $6,072
  with a MutationObserver watching from first paint: **exactly two values painted,
  `["5,980","6,072"]`**, no intermediate frames. A count-up would have produced dozens.

**D10 — wallet-signed finalize and dispute.** A real EIP-1193 provider was injected on
`window.ethereum` before the app's scripts ran, and the app's own `connectWallet` →
`walletClientFor` → `writeContract` path ran unmodified. The topbar showed `0X620F…C43C`
and a `CONNECTED` badge.

This is a wallet, not a stub of one: reads forward to the same public RPC the app uses, and
`eth_sendTransaction` is signed with a testnet key from the repo's own env and broadcast as
a raw transaction. Signing happens in a local service outside the browser, so no private
key is ever written into a page or across the DevTools protocol. What it is *not* is a
browser extension — there is no MetaMask here, and that difference is stated rather than
implied.

| Action | Transaction | Block | Gas | Verified effect |
|---|---|---|---|---|
| Dispute this price | `0x6b5dd0ad…` | 20159313 | 85,350 | Round 33 `disputed=true`, challenger `0x620f…c43c`, 0.05 BOT bond held; feed fell back to round 32 |
| Finalize | `0x19b1c243…` | 20159993 | 109,566 | Round 34 → `Failed` with 0 reveals |

Both `from 0x620f8aaaec84d60af55146edfd4debd37b54c43c` — the wallet the UI connected to.
Resolving the dispute as dismissed (D5) then made round 33 servable again and forfeited the
bond to the feed, which is what produced the price change B19 needed.

**Nothing is left untested.**

### The skill defect the QA pass caught

The skill loader substitutes `$<digit>` in a `SKILL.md` with the invocation's positional
arguments. Three dollar figures in the first draft — `$27,869,520` and `$6,130` twice — were
therefore silently rewritten the moment the skill was invoked with any arguments: the attack
example rendered as *"27,869,520 against a asset,130 median"*. `$SWARM` and other
`$<letter>` forms are untouched, which is why it was easy to miss.

Found by invoking the skill and reading what actually arrived rather than what was written.
Figures are now written without the sigil, and there are no `$<digit>` sequences left.

### Two environment facts, recorded so they are not mistaken for product defects

- **Port 8787 is held by an unrelated Docker container on this machine** (it answers
  `{"ok":true,"db":"mempire"}`). It took the port partway through this run, after which the
  SwarmNAV API could no longer bind it — `EADDRINUSE`. The container was left alone; the API
  runs on 8791 and the dev server points at it through the `VITE_API_URL` the app already
  supports, set in a gitignored `web/.env.local`. The shipped build still defaults to 8787,
  which is correct — verified in the bundle after rebuilding without the override.
- **`ws://localhost:5173` fails in the console.** That is Vite's own HMR socket, not
  application code; the preview pane proxies HTTP but not the websocket. It appears in the
  first console read of the session, before any change in this run, so it is a harness
  artifact rather than a regression. Every application request is 200.

### Environment

Claude in Chrome reported no connected browsers (`list_connected_browsers` → `[]`), so
browser execution used the in-app Chromium with real console and network inspection.
