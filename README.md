# SwarmNAV

**A price oracle for real-world assets that have no market to aggregate.**

Built for the BOT Chain hackathon — AI Native Applications track.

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

87 tests, including one per failure mode in the security model below.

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
dashboard both read, so nothing is hardcoded.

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
node src/cli.ts fund              # deployer -> agent wallets
node src/cli.ts round             # research -> commit -> reveal -> finalize
node src/cli.ts round --rogue comps   # same, with one corrupted agent
```

### Service endpoints

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/health` | chain, deployment and inference-transport status |
| `GET` | `/api/deployment` | address manifest + agent addresses |
| `GET` | `/api/asset` | the asset under valuation and each agent's methodology |
| `GET` | `/api/rounds` | recent rounds with their submissions |
| `GET` | `/api/provenance?hash=` | the reasoning document behind a `sourceHash`, with the hash recomputed |
| `POST` | `/api/round/run` | start a round; body `{"rogueAgents": ["comps"]}` optional |
| `GET` | `/api/round/stream` | server-sent events for the running round (replays the transcript on connect) |
| `GET` | `/api/round/status` | full transcript of the most recent run |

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
- Registered agent set with real BOT bonds
- Stake-weighted median, deviation cap, proportional slashing, reward redistribution
- Reputation-weighted influence — new agents start at ~1% and earn weight over rounds
- Optimistic dispute window with bonded challenges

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

## Repository

```
contracts/    Foundry — AgentRegistry, ConsensusRound, PriceFeed, RWACollateralVault
  test/       85 tests; Adversarial.t.sol is one test per failure mode above
agents/       Node + TypeScript — four agents, real inference, orchestrator, CLI, API
web/          React + viem dashboard
```

Run `node agents/src/cli.ts` with no arguments for the full command list.

---

## Live deployment — BOT Chain testnet (968)

All verified on [scan.bohr.life](https://scan.bohr.life), with three valuation rounds run
end to end against them.

| Contract | Address |
|---|---|
| ConsensusRound | [`0x72380349F416Ace30A0d1D18c812106b0a3149a3`](https://scan.bohr.life/address/0x72380349F416Ace30A0d1D18c812106b0a3149a3) |
| AgentRegistry | [`0xCF15Ca6ED2f340c16EF69805C117A6457502739C`](https://scan.bohr.life/address/0xCF15Ca6ED2f340c16EF69805C117A6457502739C) |
| PriceFeed | [`0xc4dcA1d66abC8c6EDF4fc53c828BB58D1badB7a5`](https://scan.bohr.life/address/0xc4dcA1d66abC8c6EDF4fc53c828BB58D1badB7a5) |
| RWACollateralVault | [`0xD838FD5C321CBE80e2C7ac4aE2C9420fb5D563C9`](https://scan.bohr.life/address/0xD838FD5C321CBE80e2C7ac4aE2C9420fb5D563C9) |
| RWAShareToken | [`0xBd81eE90FDe10f007588c2cdEF65521A80982a86`](https://scan.bohr.life/address/0xBd81eE90FDe10f007588c2cdEF65521A80982a86) |
| USDX | [`0xA9023B7A4Ed249D77fa16887C43E0a7bC11Abb8a`](https://scan.bohr.life/address/0xA9023B7A4Ed249D77fa16887C43E0a7bC11Abb8a) |

What those three rounds actually exercised, on chain:

- **Round 1** — four independent valuations, median $6,310.155/share posted. The DCF agent
  came in 21.4% low and was slashed; the other three were paid out of its bond.
- **Round 2** — median $6,130.433. An agent slashed below the minimum bond in round 1 was
  ejected, then re-bonded and rejoined carrying its damaged reputation forward.
- **Round 3** — the income agent was fed a genuinely corrupted feed and returned
  $25,373,061. The raw median moved to $7,011, but the **deviation cap clamped the posted
  price to $6,743.476** — exactly 110% of round 2. That price was then **disputed, the
  challenge upheld, and the record voided**; the feed re-anchored on round 2 and the lending
  vault followed it rather than consuming the voided number.

`TEST-PLAN.md` records all 79 verification items with their results.

## Networks

| | Mainnet | Testnet |
|---|---|---|
| Chain ID | 677 | 968 |
| RPC | `https://rpc.botchain.ai` | `https://rpc.bohr.life` |
| Explorer | [scan.botchain.ai](https://scan.botchain.ai) | [scan.bohr.life](https://scan.bohr.life) |
| Faucet | — | [faucet.botchain.ai/basic](https://faucet.botchain.ai/basic) |

Deployed addresses live in `contracts/deployments/<chainid>.json`. Mainnet is not deployed —
it spends real BOT, so `deploy-and-demo.sh` requires an explicit typed confirmation first.
