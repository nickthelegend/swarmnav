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
| A1 | `GET /api/health` | 200; `ok:true`, `deployed:true`, `chainId:968`, `canRunRounds:true`, `inferenceTransports` non-empty, `database.ok:true`, `keeper` object present | |
| A2 | `GET /api/openapi.json` | 200; valid OpenAPI 3.1; every path in it exists as a real route and every real route appears in it | |
| A3 | `GET /api/deployment` | 200; all 9 contract addresses; `agentAddresses` for all 4 agents; `symbol` tBOT and `stakeSymbol` SWARM distinct | |
| A4 | `GET /api/assets` | 200; both assets; each with `assetId`, own `aggregator`, `latestPrice` matching what the chain serves, `priceable:true` | |
| A5 | `GET /api/asset` (default) | 200; Austin dossier; 4 methodologies | |
| A6 | `GET /api/asset?id=denver` | 200; Denver dossier — 61,500 sqft, 1,500 shares, not Austin's figures | |
| A7 | `GET /api/asset?id=nonexistent` | **404** with a message naming the known keys — not a 500, not a silent default to Austin | |
| A8 | `GET /api/rounds?limit=5` | 200; ≤5 rounds newest-first; each with `assetId`, `state`, and submissions | |
| A9 | `GET /api/submissions` | 200; array; every entry has `sourceHash` and no `payload` leaked in the list view | |
| A10 | `GET /api/agent?id=comps` | 200; every submission comps made, with `deviationBps` against the round's raw median | |
| A11 | `GET /api/agent?id=bogus` | **404** naming valid agents | |
| A12 | `GET /api/agent` (no id) | **400** "missing ?id=" | |
| A13 | `GET /api/provenance?hash=<real>` | 200; full reasoning payload; recomputed hash matches the stored `sourceHash` | |
| A14 | `GET /api/provenance?hash=0xdead…` | **404**, not a 500 | |
| A15 | `GET /api/round/{id}/export` | 200; `asset` block naming the round's *own* asset; `howToVerify`; `hashVerified:true` on every submission | |
| A16 | `GET /api/round/999999/export` | **404** with a hint, not a 500 | |
| A17 | `GET /api/audit` | 200; every finalized round; `roundsReproduced === roundsChecked`; `agreement` present per round | |
| A18 | `GET /api/settlements` | 200; movements from registry events; `byAgent` net figures summing to the movement totals | |
| A19 | `GET /api/keeper` | 200; keeper state with `assets` array and `nextAsset` | |
| A20 | `GET /api/round/status` | 200; `{running, run}` — `run:null` when nothing has run this process | |
| A21 | `GET /api/nonexistent` | **404**, not a hang or 500 | |

## B. Browser — dashboard surfaces

| # | Item | Correct means | Status |
|---|---|---|---|
| B1 | Load `/` cold | Price, agent table, history, keeper, vault all render; **zero console errors**; zero failed requests | |
| B2 | Price block | Figure matches `latestPrice` on chain for the selected asset; round id and timestamp match | |
| B3 | Staleness countdown | "stale in Xh Ym" where X/Y = (updatedAt + 21600 − now); ticks down every second | |
| B4 | Agreement line | Spread matches `cli audit` for the same round, to 0.1% | |
| B5 | Asset switcher → denver | Price, history, agent figures all change to Denver's; URL gains `?asset=denver` | |
| B6 | Deep link `?asset=denver` cold | Loads straight into Denver without a flash of Austin's figures | |
| B7 | Deep link `?asset=bogus` | Falls back to the first real asset rather than rendering an empty/broken feed | |
| B8 | Agent drawer | Opens for a clicked agent; shows that agent's real submission history and sparkline | |
| B9 | Provenance drawer | Opens from a submission; shows reasoning; recomputed hash matches and is shown as verified | |
| B10 | Deep link `?agent=comps` | Opens comps' drawer on load | |
| B11 | Deep link `?round=27` | Highlights round 27 in history | |
| B12 | Help overlay (`?`) | Opens; lists every shortcut; Escape closes | |
| B13 | Price history chart | Renders real series for the selected asset; cap/void markers where they occurred | |
| B14 | Keeper panel — stopped | Shows "stopped", `—` for next round/asset/interval | |
| B15 | Keeper panel — running | Shows "running", counts down, `NEXT ASSET` shows a real key, rotation prose appears | |
| B16 | Export round | Downloads/serves the export for the displayed round with the right asset | |
| B17 | Copy-as-markdown | Puts a real markdown record on the clipboard | |
| B18 | Responsive 375px | No horizontal body scroll; content readable | |
| B19 | Reduced motion | Animations suppressed; numbers land on final values | |
| B20 | API down mid-session | Shows the "cannot reach service" state, recovers on its own when the API returns | |

## C. Live round flow (browser)

| # | Item | Correct means | Status |
|---|---|---|---|
| C1 | Run valuation round | Phase rail advances inference → open → commit → reveal → settle; 4 agents show real valuations; a real round id appears | |
| C2 | SSE stream | Events arrive live; no polling fallback; stream survives the whole round | |
| C3 | SSE reconnect | Killing and restoring the connection replays the transcript rather than losing it | |
| C4 | Round cost line | Round log prints measured cost with tx count and gas | |
| C5 | Attack (rogue agent) | `comps` fed a corrupted dossier produces a genuinely wrong valuation and is slashed on chain | |
| C6 | Concurrent round guard | Starting a second round while one runs is refused, not queued or duplicated | |

## D. On-chain interactions

| # | Item | Correct means | Status |
|---|---|---|---|
| D1 | Both aggregators | Each `latestRoundData()` returns its own asset's price, 18 decimals | |
| D2 | Stake invariant | `stakeToken.balanceOf(registry) == totalStaked + slashPool` | |
| D3 | `latestPrice` staleness | Reverts rather than serving a stale or zero price | |
| D4 | Dispute → fallback | Disputing a fresh round makes the feed serve the previous good price | |
| D5 | Resolve dismissed | Price servable again at maturity; bond forfeited to the feed | |
| D6 | Redemption | Burns SWARM, reduces supply, pays BOT at the immutable rate | |
| D7 | Independent audit | Every finalized round reproduces from event logs alone | |
| D8 | Settlement ledger | Slash/reward totals from events reconcile per agent | |
| D9 | Quorum failure | A round with too few reveals settles Failed and posts no price | |
| D10 | Wallet-signed finalize / dispute from UI | Requires a browser wallet extension | |

## E. CLI — 18 commands

| # | Item | Correct means | Status |
|---|---|---|---|
| E1 | `doctor` | 9 checks, all ok, exit 0 | |
| E2 | `status` | Network, contracts, bond economy, all 4 agents, round count, live price | |
| E3 | `assets` | Both assets with live prices | |
| E4 | `audit` | All rounds reproduce; exit 0 | |
| E5 | `audit <round>` | Single round; spread reported | |
| E6 | `ledger` | Movements + per-agent lifetime P&L | |
| E7 | `check` | DB integrity ok, schema v2 | |
| E8 | `backup` | Writes a real copy that opens as a valid DB | |
| E9 | `verify <hash>` | Recomputes and confirms a real submission hash | |
| E10 | `verify <bad hash>` | Clear "not found", non-zero exit — not a crash | |
| E11 | `unstick` | Reports per-wallet nonce state truthfully | |
| E12 | `dispute <closed round>` | Refuses with the window explanation, non-zero exit | |
| E13 | `redeem <agent> <amt>` | Real burn + payout | |
| E14 | `redeem <agent> <too much>` | Refuses, explains bonded vs unbonded | |
| E15 | `lending` | Exercises the vault against the live feed | |
| E16 | `round --asset denver` | Prices Denver specifically | |
| E17 | Unknown command | Prints help, does not crash | |
| E18 | `keeper --every N` | Rotates assets; a failed round does not advance rotation | |

## F. External integrations

| # | Item | Correct means | Status |
|---|---|---|---|
| F1 | US Treasury daily yield curve | Real HTTP fetch to home.treasury.gov; a real 10Y rate with its date used in the macro methodology | |
| F2 | Claude inference | Real `claude -p` calls; 4 distinct valuations; no offline fallback path exists | |
| F3 | BOT Chain RPC | Real reads and real signed writes | |
| F4 | Blockscout explorer links | Resolve to real transactions | |

## G. Repo-level gates

| # | Item | Correct means | Status |
|---|---|---|---|
| G1 | `./scripts/check.sh` | All 10 checks pass | |
| G2 | Contract tests | 124 pass | |
| G3 | No mocks/stubs | Gate check 7 clean | |
| G4 | No secrets | Gate check 8 clean | |
| G5 | Web typecheck + build | Clean | |
