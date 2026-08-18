# SwarmNAV

**Live dashboard:** https://swarmnav-web-production.up.railway.app
**Live API:** https://swarmnav-api-production.up.railway.app/api/health ·
[OpenAPI](https://swarmnav-api-production.up.railway.app/api/openapi.json)
**Contracts (BOT Chain testnet 968):** [ConsensusRound](https://scan.bohr.life/address/0x14Fe8f5041f9a8925dEc9BC93d178e210b0d33A6) ·
[PriceFeed](https://scan.bohr.life/address/0x7B12416E33f94A55f9933F4269C766EfdfeffBFD) ·
[AgentRegistry](https://scan.bohr.life/address/0xA13ED5816bEbC78312D81D4c0c878BdD4cFb9fAD) — source verified
**Package:** [`rwa-feeds`](https://www.npmjs.com/package/rwa-feeds) on npm

The hosted instance is read-only on purpose: it holds no private keys, so the round controls
are disabled and it says so. Every figure it serves is read from the chain, and every
provenance document verifies against a hash the chain already holds.

**A price oracle for real-world assets that have no market to aggregate.**

Built for the BOT Chain hackathon — AI Native Applications track.

---

## For judges

**90 seconds, three keystrokes.** Open the dashboard.

1. **Look at the price.** It is cyan because it is servable right now — matured past its
   dispute window, undisputed, not stale. Every figure on the page is read from the
   contracts, not from a server.
2. **Press <kbd>A</kbd>.** One agent is fed a corrupted comparables dossier. Watch the
   round: four models reason independently, seal their prices, reveal, and the chain
   settles. About two minutes. The rogue agent submits something absurd, the median ignores
   it, and it loses half its bond to the other three.
3. **Click any revealed row.** The reasoning behind that valuation, with its hash
   recomputed. It was published on chain *before* any price was revealed, so it could not
   have been written afterwards to fit the outcome.

Then press <kbd>?</kbd> for everything else, or **Start keeper** to watch the feed maintain
itself with nobody driving it.

### How this scores against the criteria

| Criterion | What to look at |
|---|---|
| **Product completion (30%)** | 124 tests. Nine contracts deployed and source-verified. A keeper that runs rounds unattended, a Chainlink adapter a real integration can consume, a provenance store, an export format, and a dashboard that reads chain state directly. `./scripts/check.sh` runs the whole gate in one command. |
| **Mainnet integration (25%)** | Testnet only, and the README says so rather than implying otherwise. The $SWARM design was specifically chosen so a mainnet launch costs gas rather than four funded bonds — the deploy is one command and one human decision away. |
| **Innovation (20%)** | Producing a price where no market exists, by making AI output economically accountable. Commit–reveal ordering is what turns "the AI said so" from an assertion into a checkable claim. |
| **UX (15%)** | A round is legible while it happens. `R` and `A` are the whole demo. The counterfactual panel puts a number on why a median beats a mean, computed live from that round's own reveals. |
| **Technical quality (10%)** | Six stateful invariants over 128,000 random operation sequences. A median fuzzed against an independent reference. [THREAT-MODEL.md](THREAT-MODEL.md) states what is *not* defended. |

### Comparison

| | Chainlink / Pyth | UMA | SwarmNAV |
|---|---|---|---|
| Where the price comes from | Observed markets | Human token vote | AI judgement, several methodologies |
| Works with no market | No — nothing to aggregate | Yes, slowly | Yes |
| Speed | Seconds | Days | ~2 minutes |
| Runs unprompted | Yes | No — only on dispute | Yes, via the keeper |
| Reasoning auditable | N/A | Vote rationale, off chain | Hashed on chain before reveal |
| Wrong answers cost the reporter | Yes | Yes | Yes |

Chainlink and Pyth are excellent at what they do; this is not a replacement for them. For
an asset that trades continuously, use them. This exists for the assets they cannot price.

### What a round costs

Measured by the system, not estimated — four inference calls plus ten transactions per
round. Every transaction goes through one `send`, which meters its receipt and prices it at
the `effectiveGasPrice` that receipt was actually charged, so the figure is a count rather
than a projection:

| Asset | Transactions | Gas | Cost |
|---|---|---|---|
| Austin (round 25) | 10 | 1,452,027 | 0.02904054 tBOT |
| Aurora (round 24) | 10 | 1,550,708 | 0.03101416 tBOT |

The round log prints it, `GET /api/rounds` carries it per round, and it is stored, so the
number is reproducible rather than something quoted once in a README. Rounds run before the
meter existed keep a null cost instead of a backfilled average.

The inference is the real cost driver, and the local CLI transport does not report per-call
token usage, so the dollar figure is honestly unknown rather than guessed at. That gap is
recorded in [IDEAS-V2.md](IDEAS-V2.md) rather than filled with a made-up number.

---

## What the agents actually read

Two kinds of input, and the distinction matters:

**Issuer-disclosed property facts** — the rent roll, the lease schedule, square footage,
comparable sales. This is what an RWA disclosure *is*: the party tokenising the asset states
the facts, and the oracle prices what it was told. It lives in
[`agents/src/data/assets.ts`](agents/src/data/assets.ts). If the issuer lies, every agent
reasons correctly from a false premise — that limitation is in
[THREAT-MODEL.md](THREAT-MODEL.md) and is not solved here.

**Live market data** — fetched every round from public federal sources, no API key:

| Input | Series | Source | Why it matters |
|---|---|---|---|
| 10-year Treasury | `DGS10` | FRED | The risk-free base of any cap rate |
| Corporate credit spread | `BAMLC0A0CM` | FRED | The market's current price of risk |
| 30-year mortgage | `MORTGAGE30US` | FRED | The financing cost a buyer faces |
| Commercial property price growth | `COMREPUSQ159N` | FRED | What comps should be adjusted against |
| Rental vacancy rate | `RRVRUSQ156N` | FRED | Vacancy assumptions |
| PPI, nonresidential lessors | `PCU5311205311202` | FRED | Landlord pricing power |
| PPI, construction materials | `WPU1361` | FRED | The cost approach's replacement cost |
| CPI, rent of primary residence | `CUUR0000SEHA` | BLS | Rent growth |
| Metro unemployment | `AUST448URN` / `DENV708URN` | FRED | Demand for the space, per metro |
| Metro nonfarm employment | `AUST448NA` / `DENV708NA` | FRED | Same |

If a supporting series cannot be fetched — the BLS free tier allows only a few dozen
requests a day — its field is null, it is listed in `unavailable`, and the prompt says
`UNAVAILABLE this fetch — treat as unknown, do not assume a value`. Only the risk-free rate
is required; losing it fails the round, because a cap rate built without it has no
foundation. Nothing is ever substituted, and the gap is committed into the provenance hash
alongside the figures that were available.

All four methodologies see the same snapshot, fetched once per round — if each agent fetched
its own, part of the spread between them would be fetch timing rather than method, and the
spread is the signal this system publishes.

Every figure carries its series id, as-of date, **age in days**, and source URL, and all of
it is committed into each agent's provenance hash (`swarmnav.provenance.v2`). So a third
party can re-fetch the input as well as re-check the arithmetic. Publication lag is stated
rather than hidden: the Treasury yield is days old, commercial property price growth can be
over a year in arrears, and a valuation that treats those alike is wrong invisibly.

The data layer is a standalone package — [`packages/rwa-feeds`](packages/rwa-feeds) —
installable on its own:

```bash
npm install rwa-feeds
npx rwa-feeds snapshot --metro austin
```

There is no fallback in it. A source that cannot be reached throws; nothing is substituted.

---

## Don't trust this, check it

Every other check in this repo asks something to vouch for itself. `getRound` is the
contract reporting its own arithmetic. The API is this project's own server. The provenance
database is a file this project writes. All three could agree and still be wrong together.

```bash
cd agents && node src/cli.ts audit
```

That reads the `Revealed` logs — the prices and weights the agents actually put on chain —
runs an independent weighted median written from the definition rather than ported from the
Solidity, and checks the answer against `RoundFinalized` and `PricePosted`. It calls no view
function that aggregates, opens no database, and asks no API. Every posted price on this
deployment reproduces exactly, and the two rounds the deviation cap clamped are identified
as clamped.

**How much the models actually disagree.** The same command reports the spread, because a
consensus price published without it hides the most useful thing the round knows:

```
OK   round  27  4 reveals  median $5,923.77
     spread $4,840.02–$7,026.89  36.9% of median  sigma 13.6%
```

Four methodologies valuing the same building land 34–40% apart. That is not a defect being
confessed — it is the honest state of valuing an asset with no market, and it is the entire
argument for a median over independent reasoners rather than one appraiser's number. The
spread is published beside every price for the same reason.

**Did anyone actually lose anything.** `node src/cli.ts ledger` reads `AgentSlashed` and
`AgentRewarded` straight from the registry: 160.3 SWARM slashed and 145.6 redistributed
across 59 movements, `income` up 62.9 lifetime and `comps` down 66.4. The slashing is not
decorative.

---

## The problem

Chainlink, Pyth and RedStone are excellent at what they do: an asset trades continuously
somewhere, a real market has already produced a real number, and the oracle's job is to
fetch it and agree on it. Aggregation is the right tool because the price already exists.

SwarmNAV exists for the assets where it doesn't.

A commercial building. A private credit pool. A warehouse of inventory. Nobody trades
these every second, so there is no number to fetch — someone has to **estimate** it, from
fundamentals, using judgement. That is not a data-fetching problem. It is a reasoning
problem, and it is why an oracle for these assets has to be built differently.

SwarmNAV runs several independent AI agents that each research and value the asset, stake
real BOT to participate, and settle their disagreement on chain. Agents close to consensus
are paid out of the bonds of agents that are far from it. Being wrong costs money.

**What this is not:** not a chatbot, not a prediction market, not a wrapper that prints
what a model said. The agents' output moves money — bonds are slashed, a price is
finalized, a lending market liquidates — automatically, with no human in the loop.

---

## Quickstart

```bash
git clone --recursive <repo-url> && cd swarmnav
```

Already cloned without `--recursive`? `git submodule update --init --recursive`.

**1. Contracts**

```bash
cd contracts && forge test
```

115 tests, including one per failure mode in the security model below and one per
property the bond economy depends on.

**2. Configure**

```bash
cp .env.example .env      # then fill in keys; `cast wallet new` generates them
```

Inference needs either `ANTHROPIC_API_KEY` in `.env`, or the [Claude CLI](https://claude.com/claude-code)
signed in locally. There is no offline fallback — see [Honest limitations](#honest-limitations).

**3. Deploy**

```bash
cd contracts && forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast
```

Writes an address manifest to `contracts/deployments/<chainid>.json` that the agents and
dashboard both read, so nothing is hardcoded. The same run issues $SWARM bonds to every
`AGENT_*_ADDRESS` in your `.env` and seeds the redemption floor, so a fresh deployment can
run a round immediately. If those addresses were not set, `node src/cli.ts mint` does the
issuing afterwards.

**4. Start the service and dashboard**

```bash
cd agents && npm install && npm run serve   # API on :8787
cd web && npm install && npm run dev        # dashboard on :5173
```

**5. Run a round**

Press <kbd>R</kbd> in the dashboard, or click **Run valuation round**. Four models value the
asset independently, commit sealed prices, reveal, and the chain settles who was right —
streamed to the browser step by step over server-sent events as it happens. Takes about two
minutes; <kbd>A</kbd> runs the same round with one agent fed a corrupted dossier so you can
watch it get slashed.

The CLI does the same thing, if you prefer it:

```bash
cd agents
node src/cli.ts fund              # native gas -> agent wallets
node src/cli.ts mint              # $SWARM bonds -> agent wallets
node src/cli.ts assets            # every asset on chain, with its live price
node src/cli.ts market [asset]    # the live market data the agents value against
node src/cli.ts round             # research -> commit -> reveal -> finalize
node src/cli.ts round --asset denver  # price a specific asset
node src/cli.ts round --rogue comps   # same, with one corrupted agent
node src/cli.ts keeper --every 600    # keep running rounds, indefinitely
node src/cli.ts register          # bond every agent into the registry
node src/cli.ts lending           # exercise the vault against the live feed
node src/cli.ts verify <hash>     # recompute one submission's provenance hash
node src/cli.ts backup            # safe copy of the provenance database
node src/cli.ts check             # verify the database and report what it holds
node src/cli.ts doctor            # diagnose the whole stack, say what to fix
node src/cli.ts audit             # recompute every price from chain logs alone
node src/cli.ts ledger            # every slash and reward, from registry events
node src/cli.ts dispute 27        # challenge a provisional price, posting the bond
node src/cli.ts resolve 27 dismissed   # rule on it
node src/cli.ts redeem comps 2    # burn $SWARM for real BOT
node src/cli.ts unstick           # clear a wallet whose nonce is blocked
```

Gas and bonds are two different assets doing two different jobs: `fund` sends the coin that
pays for transactions, `mint` issues the token an agent stands to lose. The round's
pre-flight refuses to start if either is short, and names which one.

### Service endpoints

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/health` | chain, deployment and inference-transport status |
| `GET` | `/api/deployment` | address manifest + agent addresses |
| `GET` | `/api/assets` | every asset registered on this deployment, with its live price |
| `GET` | `/api/asset?id=` | one asset's dossier and each agent's methodology |
| `GET` | `/api/rounds` | recent rounds with their submissions |
| `GET` | `/api/submissions` | every submission on the current deployment |
| `GET` | `/api/agent?id=` | one agent's full record — every valuation it has submitted |
| `GET` | `/api/provenance?hash=` | the reasoning document behind a `sourceHash`, with the hash recomputed |
| `POST` | `/api/round/run` | start a round; body `{"rogueAgents": ["comps"]}` optional |
| `GET` | `/api/round/stream` | server-sent events for the running round (replays the transcript on connect) |
| `GET` | `/api/round/status` | full transcript of the most recent run |
| `GET` | `/api/keeper` | is the feed maintaining itself, and when is the next round due |
| `POST` | `/api/keeper/start` | start the keeper; body `{"intervalSeconds": 600}` |
| `POST` | `/api/keeper/stop` | stop it after the round in flight finishes |
| `GET` | `/api/round/{id}/export` | one round as a self-contained auditable record |
| `GET` | `/api/audit` | every price recomputed from chain logs, with swarm disagreement |
| `GET` | `/api/settlements` | every slash and reward, from registry events |
| `GET` | `/api/openapi.json` | this table, machine-readable (OpenAPI 3.1) |

The dashboard reads every *consensus* figure — prices, stakes, reputation, slashes —
straight from the contracts. This service only supplies what cannot live on chain: the
reasoning document behind each submission, and the ability to drive a round.

---

## How a round works

```
research   each agent values the asset from its own slice of evidence (real inference)
   |
open       a round opens on chain — permissionless, anyone can call it
   |
commit     agents publish keccak256(roundId, agent, price, salt). Prices stay sealed.
   |
reveal     once the commit window closes, agents open their commitments
   |
finalize   stake-weighted median -> deviation cap -> slash outliers -> pay the accurate
```

Research happens **before** the round opens. Model inference takes tens of seconds, and
opening first would mean the commit window expiring while the agents were still thinking.

### Why commit–reveal

This is not in the original design and it is the most important thing added to it.

Under a plain one-phase submit, the last agent to act can read every earlier price
straight off the chain. It can copy the running median for a free accuracy reward, or
place itself precisely at the edge of the outlier band to drag consensus as far as the
rules allow. Either way the submissions stop being independent — and independence is the
entire assumption the median's robustness rests on. Sealing prices until the window
closes is what makes "four independent estimates" true rather than aspirational.

Weight is also snapshotted at **commit** time, not reveal, so nobody can size their
influence after inferring where consensus is heading.

---

## The four agents

Each agent is a different appraisal discipline **and sees a different slice of the asset
dossier**. The income agent never sees the comparable sales; the comps agent never sees
the rent roll. That is what makes their disagreement real rather than one model asked the
same question four times.

| Agent | Discipline | Evidence it is given |
|---|---|---|
| `income` | Direct capitalization of net operating income | Rent roll, operating statement, submarket |
| `comps` | Sales comparison, adjusted $/sqft | Five comparable transactions, physical detail |
| `cost` | Depreciated replacement cost plus land | Construction cost basis, age, obsolescence |
| `macro` | 10-year DCF | Financials **+ the live US Treasury yield curve** |

The DCF agent fetches the **current 10-year Treasury yield** from the US Treasury's public
API on every round and builds its discount rate from it. Commercial property values are
anchored to the risk-free rate, so this is the input that makes two runs a month apart
legitimately produce different valuations. No API key; it is public data.

A representative round:

```
live 10Y Treasury: 4.68% (08/14/2026)
  cost    Cost Approach              $6,600,092
  income  Income Capitalization      $5,887,289
  comps   Sales Comparison           $6,952,134
  macro   Discounted Cash Flow       $5,078,252

consensus $6,244 per share  (NAV $6,243,691)
```

---

## Security model

The short version is below. [THREAT-MODEL.md](THREAT-MODEL.md) is the long one — including
the trust assumptions this system makes and the five things it genuinely does not defend.

Every claim below is backed by a test. If a claim here is not demonstrated by a test in
[`contracts/test/Adversarial.t.sol`](contracts/test/Adversarial.t.sol), it does not belong
in this README.

| Failure mode | Defence | Test |
|---|---|---|
| An agent hallucinates | Stake-weighted **median**, not mean | `test_3_1_HallucinatingAgentBarelyMovesConsensus` |
| An agent lies deliberately | Slash scales with distance from consensus | `test_3_2_MaliciousAgentSlashedProportionally` |
| Coordinated one-round price attack | Deviation cap bounds the posted move | `test_3_3_CoordinatedAttackBoundedByDeviationCap` |
| A rich newcomer tries to skew | Weight is bond × reputation; newcomers start at ~1% | `test_3_4_NewAgentCannotSkewDespiteLargeStake` |
| Sybil identities | Weight is **linear** in bond, so splitting is weight-neutral | `test_3_5_SplittingStakeAcrossIdentitiesGainsNoWeight` |
| An agent goes offline | Round settles on quorum; absence decays reputation | `test_3_6_RoundFinalizesWithQuorumWhenAnAgentIsOffline` |
| "Why did the AI say that?" | Every reveal carries a hash of its reasoning | `test_3_7_SourceHashIsRecordedAndAuditable` |
| A bad price still gets through | Optimistic dispute window before it is consumable | `test_3_8_UpheldDisputeVoidsThePrice` |

Three details carry more weight than they look like they do:

**The median is not a stylistic choice.** A mean is linear in its inputs, so one agent
reporting an absurd number drags the result in proportion to how absurd it is. Three
honest agents at $2.0M and one hallucinating agent at $20M average to $6.5M. The median
moves to $2.025M. Measured in the test, side by side.

**Weight is linear in stake on purpose.** Under a concave weight like `sqrt(stake)`,
splitting one bond across N identities would *increase* total influence — the scheme would
pay for Sybil attacks. Linear weighting makes splitting exactly weight-neutral, and because
every new identity restarts at the bootstrap floor, splitting is strictly worse than
staking once.

**Slashing is judged against the raw median, not the posted price.** When the deviation cap
binds, the posted price is deliberately *not* the swarm's estimate. Judging agents against
the clamped number would slash honest agents for correctly reporting a large genuine move —
the circuit breaker would eat the very agents it exists to protect.
`test_3_3_CapDoesNotSlashHonestAgentsOnLegitimateMove` pins this.

### Calibration learned by running it

The first live round slashed an agent that was 11.3% from the median — a *legitimate*
sales-comparison result. The three recognised appraisal approaches disagree by 15–25% on
real illiquid assets as a matter of course; that spread is the signal, not noise, and it is
why aggregating several methodologies is worth doing at all.

The outlier band was widened to 20%, **separately from** the 10% per-round move cap. They
are different parameters answering different questions: how far a *submission* may sit from
consensus before it is punished, versus how far the *posted price* may move in one round.
A broken input lands hundreds of percent out and is still caught.

---

## The bond

An agent's valuation is only worth trusting because being wrong costs it something. That
something is **$SWARM**.

**Why a token rather than the chain's native coin.** Bonding in the gas asset means a
mainnet launch has to fund four agent wallets with real money before the oracle can produce
its first price — a launch cost with no relationship to how much security the system needs
on day one. $SWARM decouples them: deployment costs gas, and the bond is denominated in a
token this system issues.

**The obvious objection, answered rather than skipped.** A bond in a token the issuer
prints freely is theatre. Three properties are what stop that here, and all three are
checkable on chain:

1. **The supply cap is set at construction and is immutable.** No function can raise it, so
   the issuer cannot dilute a bond after an agent has posted it.
2. **`SwarmRedeemer` holds real native coin** and exchanges it for burned $SWARM at a rate
   fixed at deployment. That gives the bond a floor with a real exchange value. The rate is
   immutable for the same reason the cap is: an operator who could reprice redemptions could
   devalue a posted bond retroactively.
3. **`backingBps()` reports what fraction of circulating supply that floor actually covers.**
   The dashboard shows the number. It is currently 100%, and if it were 40% the interface
   would say 40% — the claim is only worth anything if it can come out low.

`lockBacking()` is how an operator permanently gives up the ability to withdraw the floor.
Until it is called, the ability to drain it is a real trust assumption, and this paragraph
is where that is stated rather than buried.

```bash
node src/cli.ts mint 100     # issue 100 $SWARM to every agent
node src/cli.ts status       # bonds, reputation, and the current backing percentage
```

---

## Keeping the price current

An oracle that only updates when someone presses a button is a demo. The keeper is what
makes it a feed:

```bash
node src/cli.ts keeper --every 600          # a round every 10 minutes, indefinitely
node src/cli.ts keeper --every 600 --rogue comps   # continuously adversarial
```

When a deployment prices more than one asset the keeper rotates across them, one round
each, so a single process maintains a portfolio rather than a single feed. It rotates
rather than running them in parallel because the contract rejects two concurrent rounds for
the same asset, and pricing several at once multiplies the inference cost of a tick without
making any one feed fresher. A round that fails does not advance the rotation — the asset
that went unpriced is the one retried.

It runs rounds sequentially, backs off exponentially when one fails — an RPC outage, an
unavailable inference transport and empty wallets all get worse under retry pressure —
refuses to collide with a round started from the dashboard, and finishes the round in
flight before exiting on a signal. `GET /api/keeper` reports whether it is running, how
many rounds it has completed and failed, and when the next one is due.

**The one failure it cannot recover from.** An RPC outage on this chain can accept a
transaction, never mine it, and then fail to find it by hash. The nonce it consumed stays
consumed, so everything behind it queues forever. Exponential backoff makes that worse
rather than better — each retry queues another transaction behind the same wall. A round's
pre-flight therefore checks for a blocked nonce and refuses in about a second with the
command that fixes it, rather than stalling silently for eight minutes. `node src/cli.ts
unstick` replaces the stuck nonces with no-ops at a gas price high enough to displace them.
It is a separate command because replacing a transaction that may still be in flight is an
operator's call, not a round's.

It is a foreground process on purpose. An operator watching the log is the supervision, and
anything longer-lived belongs to systemd or a container runtime that already knows how to
restart things.

---

## More than one asset

Every contract function has taken a `bytes32 assetId` since the first commit, so a second
asset is a registration rather than a redeployment:

```bash
cd contracts
forge script script/RegisterAsset.s.sol --rpc-url bot_testnet --broadcast
```

That registers the asset on `ConsensusRound`, sets its dispute window, deploys its own
Chainlink-shaped `AggregatorV3Interface` adapter, and writes all three into the deployment
manifest that the agents and the dashboard both read. It is idempotent, and it is additive —
the first asset's rounds and price history are untouched, which is why this repo can show
two live feeds sharing one registry, one bond and one set of agents.

One adapter per asset, deliberately: that is what lets each expose the exact no-argument
Chainlink interface a consumer already integrates against while being unable to serve any
other asset's price.

```bash
node src/cli.ts assets                  # both feeds, with their live prices
node src/cli.ts round --asset denver    # price the second one
curl localhost:8787/api/assets          # the same directory, for an integrator
```

The dashboard's asset switcher re-reads chain state for the selected asset, and `?asset=`
deep-links to it.

**The honest limit.** The second asset is a second *property*. All four methodologies —
sales comparison, income capitalisation, cost approach, DCF — genuinely apply to both, so
the same agent set generalises across them. A different asset *class*, private credit or
fine art, would need a different methodology set. The contracts already support that; the
agent layer does not, and this README would rather say so than let a switcher imply it.

---

## Integrating

SwarmNAV ships a Chainlink-compatible view of each asset, so a protocol that already holds
an `AggregatorV3Interface` points at it by changing one address.

```solidity
// Nothing here knows SwarmNAV exists.
AggregatorV3Interface feed = AggregatorV3Interface(SWARMNAV_AGGREGATOR);

(, int256 answer,,,) = feed.latestRoundData();
uint256 value = (units * uint256(answer)) / (10 ** feed.decimals());
```

`contracts/test/AggregatorAdapter.t.sol` contains exactly that consumer, written against
Chainlink and never modified, reading a SwarmNAV price correctly.

Two behaviours differ from a typical Chainlink USD feed, and both are deliberate:

**`decimals()` returns 18, not 8.** Read the function rather than hardcoding `1e8`. A
consumer that assumes 8 is wrong by ten orders of magnitude.

**`latestRoundData()` reverts when no price is safe to serve** — none posted yet, the
newest is still inside its dispute window, it is under active dispute, or it is past its
staleness bound. It never returns zero and never returns a stale answer. This is the single
most important property of the feed: a lending market that reads a collateral value of zero
liquidates every position it holds. Handle the revert the way you would handle any
aggregator reverting on an unknown round.

One adapter is deployed per asset — same as Chainlink deploys one contract per pair — which
is what lets it expose the no-argument interface safely. `SwarmNAVAggregatorV3` cannot
return another asset's price; the asset is immutable and set at construction.

For multi-asset consumers, `PriceFeed` itself exposes `latestPrice(assetId)` and
`latestRoundData(assetId)` directly, with the same refusal semantics.

---

## Who consumes this

`PriceFeed.sol` is the entire integration surface.

```solidity
(uint256 price, uint256 roundId, uint64 updatedAt) = feed.latestPrice(assetId);
```

`latestPrice` **reverts** rather than returning zero or a stale number. That is deliberate:
a lending market that reads a zero collateral price liquidates every position it has. It
serves the newest price that is matured past its dispute window, undisputed, unvoided and
inside its staleness bound — falling back to the previous matured price while the newest
one is still provisional, so a consumer always has a usable value or an explicit failure.

There is also `latestRoundData(assetId)` in Chainlink's shape, so an existing integration
can swap SwarmNAV in with a one-line change.

[`RWACollateralVault.sol`](contracts/src/examples/RWACollateralVault.sol) is a working
lending market built on it — real ERC20 collateral, real borrowing, real liquidation. It
demonstrates the property that matters: a sustained markdown by the swarm eventually makes
a position liquidatable, but the deviation cap means **no single round of agent output can
do it**. `test_SwarmMarkdownEventuallyTriggersLiquidation` measures it at five rounds.

That is the whole safety argument for lending against an AI-produced number, and it is
executable.

---

## Auditable AI

The chain stores a 32-byte `sourceHash` with every submission. The dashboard fetches the
document that hash commits to — the exact evidence the agent saw and the exact reasoning
it produced — recomputes keccak256 over it in the browser, and shows both hashes together.

```bash
node src/cli.ts verify 0x<sourceHash>
```

This is what turns "the AI said $6,244" from an assertion into a claim someone can check.
If a valuation is later shown to be wrong, anyone can point at exactly which inputs and
which reasoning produced it — and prove the explanation was committed *before* the outcome
was known, not written afterwards.

---

## Progressive decentralization

Being explicit about what is real matters more than looking finished.

**Shipped:**
- Registered agent set bonded in $SWARM, redeemable for the chain's native coin
- Stake-weighted median, deviation cap, proportional slashing, reward redistribution
- Reputation-weighted influence — new agents start at ~1% and earn weight over rounds
- Optimistic dispute window with bonded challenges
- A keeper that maintains the feed without a human
- A Chainlink `AggregatorV3Interface` adapter an unmodified consumer can read

**Designed, not built:**
- Fully permissionless agent entry (the weighting already supports it; entry is gated)
- Reputation scored per asset class rather than globally — an agent good at real estate
  should not be automatically trusted on private credit
- Reputation decay for inactive agents over wall-clock time, not just missed rounds
- Dispute resolution by DAO vote rather than by the `disputeResolver` address

This mirrors how Chainlink, Pyth and Allora actually launched: curated node sets first,
permissionless later.

---

## Honest limitations

- **Majority-weight capture is bounded, not prevented.** If attackers control most of the
  consensus weight they *do* control the raw median, and honest agents get marked as
  outliers. What stops it being a catastrophe is the deviation cap (bounding the damage per
  round) and the dispute window (buying time to react) — not the slashing.
  `test_3_3_CoordinatedAttackBoundedByDeviationCap` asserts exactly this and no more.
- **`disputeResolver` is a single address** in this build. Documented above as a known
  centralization point on the roadmap to a DAO vote.
- **Inference has no offline fallback, by design.** If no transport is available the agent
  raises and declines to submit. An oracle that invents a number when its reasoning step is
  broken is worse than one that misses a round.
- **The asset dossier is issuer-disclosed data, not a live property feed.** The Treasury
  yield is live; the rent roll and comparable sales are the fixed offering material an
  appraiser would be handed. Wiring a live CRE data provider is an integration, not a
  redesign — `methodologies.ts` is where it would land.

---

## Architecture

```
                       ┌─ income  ─┐
  asset dossier  ──────┼─ comps   ─┼──▶  each agent reasons alone
  + live Treasury      ├─ cost    ─┤     (real inference, no fallback)
                       └─ macro   ─┘
                             │
                             ▼
              keccak256(reasoning) ──▶ COMMIT  ── on chain, price still sealed
                             │
                    commit window closes
                             │
                             ▼
                          REVEAL  ── price + salt + hash
                             │
                             ▼
   ConsensusRound.finalize:  stake-weighted median
                             ├─ deviation cap clamps the posted move
                             ├─ outliers slashed vs the RAW median
                             └─ slash pool paid to the accurate
                             │
                             ▼
                        PriceFeed  ── dispute window ──▶ servable
                             │                              │
              SwarmNAVAggregatorV3                  RWACollateralVault
              (Chainlink interface)                 (a real consumer)
```

The keeper drives this loop on an interval. The dashboard reads every consensus figure
straight from the contracts; the API only serves what cannot live on chain — the reasoning
document behind each submission.

## Repository

```
contracts/
  src/        AgentRegistry, ConsensusRound, PriceFeed, WeightedMedian
              SwarmToken ($SWARM, the bond), SwarmRedeemer (its floor in native coin)
              adapters/SwarmNAVAggregatorV3 — Chainlink-compatible view
              examples/RWACollateralVault — a real consumer of the feed
  test/       115 tests across 8 files; Adversarial.t.sol is one test per failure
              mode above, SwarmToken.t.sol is one per bond-economy property
agents/       Node + TypeScript — four agents, real inference, orchestrator,
              keeper daemon, CLI, provenance API
web/          React + viem dashboard
```

Run `node agents/src/cli.ts` with no arguments for the full command list.

---

## Live deployment — BOT Chain testnet (968)

Every contract below is **source-verified on [scan.bohr.life](https://scan.bohr.life)** —
click any address and read the code that is running. Seven valuation rounds have been run
against them end to end.

| Contract | Address | |
|---|---|---|
| ConsensusRound | [`0x14Fe8f5041f9a8925dEc9BC93d178e210b0d33A6`](https://scan.bohr.life/address/0x14Fe8f5041f9a8925dEc9BC93d178e210b0d33A6) | commit–reveal, median, slashing |
| AgentRegistry | [`0xA13ED5816bEbC78312D81D4c0c878BdD4cFb9fAD`](https://scan.bohr.life/address/0xA13ED5816bEbC78312D81D4c0c878BdD4cFb9fAD) | bonds, reputation, weight |
| PriceFeed | [`0x7B12416E33f94A55f9933F4269C766EfdfeffBFD`](https://scan.bohr.life/address/0x7B12416E33f94A55f9933F4269C766EfdfeffBFD) | posted prices, dispute window |
| SwarmToken | [`0x6f50B2544018868dB1557C06e56BaC746120aA5E`](https://scan.bohr.life/address/0x6f50B2544018868dB1557C06e56BaC746120aA5E) | $SWARM — the bond |
| SwarmRedeemer | [`0x98F698e9dc8e8af014B674015D6A9A705b84DDbD`](https://scan.bohr.life/address/0x98F698e9dc8e8af014B674015D6A9A705b84DDbD) | the floor under it |
| SwarmNAVAggregatorV3 | [`0x01EdF1548062C6f5515F63F9DB7194469897CC29`](https://scan.bohr.life/address/0x01EdF1548062C6f5515F63F9DB7194469897CC29) | Chainlink-compatible view |
| RWACollateralVault | [`0x2B1477E3CA44624De9A169267ea274721D3DA429`](https://scan.bohr.life/address/0x2B1477E3CA44624De9A169267ea274721D3DA429) | a real consumer |
| RWAShareToken | [`0xDd017a5F924D1983d2af36B90AE10227cA1eCe00`](https://scan.bohr.life/address/0xDd017a5F924D1983d2af36B90AE10227cA1eCe00) | the asset's shares |
| USDX | [`0x3FeF6F9ef47D18BC0Df2852633Ef70Ca3c920B9A`](https://scan.bohr.life/address/0x3FeF6F9ef47D18BC0Df2852633Ef70Ca3c920B9A) | the lending unit of account |

**The bond economy, as it stands right now:** 400 $SWARM issued against a 1,000,000 cap,
with the redeemer holding 0.1 tBOT — **100% of circulating supply is redeemable**. The
dashboard reads that percentage from the chain and shows it rather than asserting the bond
is sound, because partial backing is a legitimate state and hiding it would make every
other number less trustworthy.

### What seven rounds actually exercised, on chain

Prices moved from **$5,994.45** in round 1 to **$6,423.06** in round 7, through a high of
$6,905.43 — a real series produced by four models reasoning independently each time, not a
replayed fixture.

The interesting part is the scoreboard. `comps`, `income` and `cost` are 7 for 7. The DCF
agent is **4 for 7 — slashed three times**, because a ten-year discounted cash flow on an
87%-occupied office in an oversupplied submarket lands systematically below a sales-
comparison read of the same building. That is the reputation system doing exactly what it
is for: `macro` still participates, still submits, and still gets counted, but its
influence has fallen to 7.5% while the other three sit at 44.8%. Nobody tuned that. It is
seven rounds of being wrong, compounding.

Earlier deployments also exercised the paths this one has not yet hit: a corrupted-feed
attack that produced a $28,148/share submission against a $6,130 median and lost 50% of its
bond; a deviation-cap clamp; and a dispute that was raised, upheld, and voided the price so
the feed re-anchored on the previous round. Those runs are recorded in `TEST-PLAN.md` with
their transaction hashes. Press <kbd>A</kbd> in the dashboard to run the attack again.

## Networks

| | Mainnet | Testnet |
|---|---|---|
| Chain ID | 677 | 968 |
| RPC | `https://rpc.botchain.ai` | `https://rpc.bohr.life` |
| Explorer | [scan.botchain.ai](https://scan.botchain.ai) | [scan.bohr.life](https://scan.bohr.life) |
| Faucet | — | [faucet.botchain.ai/basic](https://faucet.botchain.ai/basic) |

Deployed addresses live in `contracts/deployments/<chainid>.json`. Mainnet is not deployed —
it spends real BOT, so `deploy-and-demo.sh` requires an explicit typed confirmation first.
