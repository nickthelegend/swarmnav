# SwarmNAV — Verification Plan

Every item below states the **specific** expected result. An item passes only when the
real, running system produces exactly that. "It didn't error" is not a pass.

Executed against BOT Chain testnet (chain 968) and the live dashboard, with the browser
console and network panel checked on every UI item.

Status key: `PASS` / `FAIL` / `UNTESTABLE` (with reason).

---

## A. On-chain — contracts on BOT Chain testnet (968)

| # | Item | Correct means | Status |
|---|---|---|---|
| A1 | Deploy all six contracts | `PriceFeed`, `AgentRegistry`, `ConsensusRound`, `RWAShareToken`, `USDX`, `RWACollateralVault` all have non-zero bytecode at the manifest addresses on chain 968 | |
| A2 | Contract wiring | `AgentRegistry.consensus()` and `PriceFeed.consensus()` both return the `ConsensusRound` address | |
| A3 | Asset registered | `ConsensusRound.assetConfig(assetId)` returns `registered=true`, `maxDeviationBps=1000`, `outlierThresholdBps=2000`, `minQuorum=3`; `PriceFeed.assetInfo` returns `disputeWindow=60`, `maxAge=21600` | |
| A4 | Agent registration bonds real value | After `register`, `getAgent(a).stake == minStake`, `active==true`, `reputation==100`; registry native balance increases by the same amount | |
| A5 | Round opens permissionlessly | `openRound` from the deployer returns a new id; `roundState` = `Committing`; `commitDeadline == openedAt + 60` | |
| A6 | Commit hides the price | After 4 commits, `getSubmission(round, agent).commitment != 0` **and** `.price == 0` for every agent | |
| A7 | Reveal binds price to commitment | Each reveal succeeds; `.revealed==true`, `.price` equals the committed value, `.sourceHash` non-zero | |
| A8 | Finalize aggregates and settles | State `Finalized`; `rawMedian` equals the stake-weighted median of the four revealed prices; `finalPrice` posted to `PriceFeed`; sum of agent stakes conserved (slashes ≡ rewards + pool residue) | |
| A9 | Provisional price is not servable | Immediately after finalize, `PriceFeed.latestPrice(assetId)` **reverts** with `NoPriceAvailable` | |
| A10 | Matured price is servable | After the 60s dispute window, `latestPrice` returns `(price, roundId, updatedAt)` matching the finalized round | |
| A11 | Deviation cap on a large move | A round whose raw median is >10% from the previous posted price posts a price clamped to exactly ±10%, with `capped==true` | |
| A12 | Outlier slashing | An agent >20% from the raw median has `.slashed==true` and a strictly lower stake after finalize | |
| A13 | Accurate agents are paid | Agents inside the band have a strictly higher stake after a round in which someone was slashed | |
| A14 | Dispute voids a price | `dispute` with the exact bond marks the record disputed; `latestPrice` reverts; `resolveDispute(upheld=true)` sets `voided==true` and refunds the bond | |
| A15 | Vault reads the feed | `RWACollateralVault.collateralPrice()` returns the same value as `PriceFeed.latestPrice` | |
| A16 | Vault borrow respects LTV | Deposit 10 shares, `availableToBorrow` == 50% of collateral value; borrowing that amount succeeds; borrowing $1 more reverts | |
| A17 | Vault blocked on unservable price | While the newest price is provisional/disputed, `borrow` reverts (not a zero valuation) | |
| A18 | Contracts verified on explorer | All four core contracts show verified source on `scan.bohr.life` | |

## B. Agent framework — CLI

| # | Item | Correct means | Status |
|---|---|---|---|
| B1 | `status` before deploy | On a chain with no manifest, prints the deploy instruction and exits 0 — no stack trace | |
| B2 | `status` after deploy | Prints all contract addresses, four agents with bond/reputation/weight/accuracy, round count, and either a consensus price or an explicit "no matured price" line | |
| B3 | `fund` | Sends the stated amount to each of the four agent addresses; each balance increases by exactly that; prints a tx hash per agent | |
| B4 | `register` | Bonds any unregistered agent; second invocation prints `already` for all four and sends no transactions | |
| B5 | `round` full flow | Four real inference calls → 4 commits → 4 reveals → finalize; prints per-agent valuations, the consensus price, and any slash/reward lines; every tx hash resolves on the explorer | |
| B6 | `round --rogue income` | The named agent is fed the corrupted dossier, produces a materially wrong number, is slashed at finalize, and the others are paid | |
| B7 | `round --rogue nosuch` | Prints `unknown agent "nosuch"` with the valid list; exits 1; sends no transactions | |
| B8 | `verify <hash>` | Prints `MATCH` for all three checks (recomputed hash, on-chain hash, on-chain price) and the agent's reasoning; exits 0 | |
| B9 | `verify <unknown hash>` | Prints "no stored provenance"; exits 1 | |
| B10 | `verify` with no argument | Prints usage; exits 1 | |
| B11 | `lending` | Deposits collateral, reports borrowing power = 50% of collateral value, borrows, reports resulting LTV; all on-chain | |
| B12 | No inference transport | With `ANTHROPIC_API_KEY` unset **and** the Claude CLI unavailable, `round` fails loudly with the "will not fabricate a valuation" message and submits nothing | |
| B13 | Live Treasury fetch | The macro agent's round output prints a 10Y yield matching the US Treasury's current published figure | |
| B14 | No-argument CLI | Prints the command list; exits 0 | |

## C. Provenance API

| # | Item | Correct means | Status |
|---|---|---|---|
| C1 | `GET /api/health` | 200, `{ok:true, chainId:968, network:"BOT Chain Testnet", deployed:true, inferenceTransports:[...]}` | |
| C2 | `GET /api/deployment` | 200, all six addresses + `assetId` + `agentAddresses` for all four agents; **no private keys anywhere in the response** | |
| C3 | `GET /api/asset` | 200, property dossier, 5 comparable sales, 4 methodologies with `usesLiveMarketData` true only for `macro` | |
| C4 | `GET /api/rounds` | 200, array newest-first; each round carries its submissions; no `payload` field (stripped) | |
| C5 | `GET /api/submissions` | 200, array; each row has `sourceHash`, `priceUsd`, `reasoning`; no `payload` | |
| C6 | `GET /api/provenance?hash=<valid>` | 200, `verified:true`, `recomputedHash === sourceHash`, full `payload` and `reasoning` present | |
| C7 | `GET /api/provenance?hash=0xdead…` | 404 with a JSON `error` message, not a stack trace | |
| C8 | `GET /api/provenance` (no hash) | 400 with `missing ?hash=` | |
| C9 | `GET /api/nope` | 404 with the list of valid routes | |
| C10 | CORS | `access-control-allow-origin: *` on responses; `OPTIONS` returns 204 | |
| C11 | BigInt serialization | No response throws on serializing a bigint; numeric fields are strings or numbers, never `[object Object]` | |

## D. Dashboard — real browser, console + network checked on every item

| # | Item | Correct means | Status |
|---|---|---|---|
| D1 | Initial load | Page renders fully; **zero console errors/warnings**; every network request 200 (no 4xx/5xx, no failed CORS) | |
| D2 | Header | Shows "BOT Chain Testnet" badge, an inference-transport badge, and a Connect wallet button | |
| D3 | Consensus price — servable | Shows the price matching `PriceFeed.latestPrice`, the round number, and the posting timestamp | |
| D4 | Consensus price — provisional | When the newest price is inside its dispute window, shows "Not servable" plus the specific reason ("still provisional"), **not** `$0` or a crash | |
| D5 | Price history chart | Renders one point per posted round; min/max labels match the real series; no SVG path errors | |
| D6 | Round panel | Shows round number, live state badge, committed count, revealed count vs quorum, raw median and posted price when finalized | |
| D7 | Cap explanation | On a capped round, shows the deviation-cap notice explaining agents were judged on the raw median | |
| D8 | Submissions table | One row per committed agent; sealed rows show "sealed"; revealed rows show valuation, weight, deviation %, and PASS/slashed badge matching chain state | |
| D9 | Provenance drawer opens | Clicking a revealed row opens the drawer with that agent's methodology and round | |
| D10 | Provenance verified | Drawer shows "Provenance verified" badge, both hashes identical, the model's reasoning, and key assumptions | |
| D11 | Drawer close | Both the Close button and the Escape key dismiss it; no console error on unmount | |
| D12 | Agent swarm table | Four rows with bond, reputation bar %, weight, accuracy ratio, and status badge — each matching a direct chain read | |
| D13 | Economics cards | Staked / slash pool / min bond / rounds run match `AgentRegistry` reads exactly | |
| D14 | Safety parameters card | Max move 10%, outlier band 20%, quorum 3, dispute window 60s — matching `assetConfig` | |
| D15 | Lending market card | Max LTV 50%, liquidation 75%, collateral and debt totals matching vault reads | |
| D16 | Contracts card | Six addresses, each linking to `scan.bohr.life/address/<addr>` and resolving to a real contract page | |
| D17 | Open round button | Disabled while a round is live; when enabled and clicked without a wallet, shows a clear "No injected wallet" message rather than a silent failure | |
| D18 | Finalize button | Disabled unless the round is past its reveal deadline and unsettled | |
| D19 | Dispute button | Disabled unless the newest price is provisional | |
| D20 | Polling | State refreshes on its own within ~6s of an on-chain change, with no unbounded network growth or console noise | |
| D21 | API unreachable | With the API stopped, shows the "Cannot reach the provenance API" panel with the start command — not a blank page | |
| D22 | Mobile viewport | At 375px wide, no horizontal page scroll; tables scroll inside their own container | |
| D23 | Explorer link correctness | A contract link opened from the dashboard loads that contract on `scan.bohr.life` | |

## E. External integrations

| # | Item | Correct means | Status |
|---|---|---|---|
| E1 | US Treasury yield curve | Live fetch returns today's published 2Y/10Y/30Y; the value used by the macro agent matches the feed | |
| E2 | Treasury unavailable | If the fetch fails, the macro agent raises `MarketDataUnavailable` and no round is opened — no stale or invented rate | |
| E3 | Claude inference | Each agent's valuation comes from a real model call; the recorded transport/model are accurate and the reasoning is specific to that agent's evidence | |
| E4 | BOT Chain RPC | All reads resolve against `rpc.bohr.life`; chain id 968 | |
| E5 | Blockscout verification | Deployed contracts show verified source on `scan.bohr.life` | |
