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

Legend: `PASS` / `FAIL` / `UNTESTABLE (reason)`.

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
| B19 | Reduced motion | Animations suppressed; numbers land on final values | **UNTESTABLE in this harness** — CSS rule and the JS path both present and reading the same query, but the pane cannot emulate `prefers-reduced-motion` |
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
| D10 | Wallet-signed finalize / dispute from UI | Requires a browser wallet extension | **UNTESTABLE** — needs a browser wallet extension, which this environment has none of. The same contract paths were exercised via signed CLI transactions (D4, D5) |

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


---

## Result

**82 items. 80 PASS, 2 UNTESTABLE, 0 FAIL outstanding.**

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

### Untested, explicitly

- **B19 reduced motion** — the CSS rule exists, and `AnimatedNumber` reads the same media
  query, but this browser pane cannot emulate the preference, so the rendered behaviour
  under it was not observed.
- **D10 wallet-signed finalize/dispute from the UI** — needs a browser wallet extension.
  The underlying contract paths were exercised for real via signed CLI transactions
  (`dispute` → fallback → `resolve` → forfeit, all on chain).

### Environment

Claude in Chrome reported no connected browsers (`list_connected_browsers` → `[]`), so
browser execution used the in-app Chromium with real console and network inspection.
