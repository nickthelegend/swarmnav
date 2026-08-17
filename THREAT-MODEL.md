# SwarmNAV — threat model

What an attacker can do to this system, what stops them, and where the guarantee runs out.

Written as a document a reviewer can argue with. Every defence names the test that proves
it and, where the defence is partial, says so — a threat model that only lists wins is
marketing.

**The asset being protected:** a price that a lending market will liquidate positions
against. The worst outcome is not "the oracle is offline". It is "the oracle posts a wrong
number and something irreversible happens because of it".

---

## Trust assumptions

Stated first, because every claim below is conditional on them.

| Assumption | Why it is needed | If it breaks |
|---|---|---|
| A majority of consensus weight is honest | The median is only meaningful if most weight is | Attackers control the raw median. Bounded by the deviation cap and the dispute window, not prevented — see T3 |
| `disputeResolver` acts honestly | It decides whether a challenge is upheld | A bad price could be kept, or a good one voided. Single address in this build; a known centralisation point on the roadmap to a DAO vote |
| The operator does not withdraw the redemption floor | Backing is what makes the bond worth losing | Slashing loses its teeth. `lockBacking()` is the operator's way of removing themselves from this assumption, permanently |
| BOT Chain does not reorg deeply | Commit and reveal are separate transactions | A deep reorg could reorder them. Not handled; out of scope for this build and stated rather than hidden |
| The inference transport is not adversarial | Agents' reasoning comes from a model API | A compromised transport could bias every agent at once. Mitigated only by methodology diversity, which is weak against this |

---

## Threats

### T1 — An agent hallucinates

**Attack.** One agent returns a number with no relationship to the asset.

**Defence.** The consensus is a **stake-weighted median**, not a mean. A mean is a linear
function of its inputs, so a single absurd value drags it proportionally. A median moves
only if the *majority of weight* moves.

**Evidence.** `test_3_1_HallucinatingAgentBarelyMovesConsensus`. Observed live: round 3 had
a submission of $25,373/share against a $7,011 median — the posted price did not follow it,
and the dashboard's counterfactual panel showed a naive mean would have posted $11,205.

**Residual.** If hallucinations correlate across agents — the same model failing the same
way on the same prompt — the median moves with them. Methodology diversity is the only
mitigation and it is a weak one against a shared model. Genuinely unsolved here.

---

### T2 — An agent lies deliberately

**Attack.** An agent submits a price it knows is wrong, to move the feed.

**Defence.** Slashing scales with distance from the median. Past the outlier band (20%),
the bond is cut proportionally, and the slashed amount is redistributed to the agents who
were accurate — so lying pays the honest agents.

**Evidence.** `test_3_2_MaliciousAgentSlashedProportionally`. Observed live in round 16: the
rogue agent lost 50% of its bond, 27.26 SWARM, and three agents were paid from it.

**Residual.** The deterrent is only as large as the bond's real value. See T8.

---

### T3 — Coordinated attack by a weight majority

**Attack.** Attackers controlling most of the consensus weight all submit the same wrong
price. The median is theirs, and honest agents are marked as outliers and slashed.

**Defence.** This is **bounded, not prevented**, and that distinction is the honest core of
this document.

- The **deviation cap** limits how far the posted price can move in one round (10%). An
  attacker cannot move the price arbitrarily far, only 10% per round.
- The **dispute window** means the price is not consumable until it has matured, giving a
  challenger time to bond against it.
- Slashing is measured against the **raw median, not the capped price** — otherwise the
  circuit breaker would slash honest agents for correctly reporting a genuine large move.

**Evidence.** `test_3_3_CoordinatedAttackBoundedByDeviationCap` asserts exactly this and no
more. `test_3_3_CapDoesNotSlashHonestAgentsOnLegitimateMove` covers the second half.

**Residual.** A patient attacker with sustained weight majority can walk the price 10% per
round indefinitely. Nothing in this system stops that. What stops it in practice is that
each round costs them a slashing risk and the disputes accumulate — but that is an economic
argument, not a guarantee.

---

### T4 — A rich newcomer buys influence

**Attack.** An attacker registers with an enormous bond and immediately dominates.

**Defence.** Weight is `stake × reputation`, and every new agent starts at `repBootstrap`
(~1% of maximum). Influence must be earned over many rounds of being right.

**Evidence.** `test_3_4_NewAgentCannotSkewDespiteLargeStake`.

**Residual.** An attacker patient enough to behave honestly for many rounds does accumulate
real weight. That is intended: at that point they have also accumulated a real bond at risk.

---

### T5 — Sybil identities

**Attack.** Split one bond across many identities to multiply influence.

**Defence.** Weight is **linear** in bond. Splitting a bond of X across N identities yields
exactly the same total weight as bonding X once — and every new identity restarts at ~1%
reputation, so splitting is strictly *worse* than not splitting.

This is why the weight function is linear and not, say, `sqrt(stake)`. Under any concave
weight, splitting *increases* total weight, which pays for the attack.

**Evidence.** `test_3_5_SplittingStakeAcrossIdentitiesGainsNoWeight`,
`test_3_5_SybilsRestartAtBootstrapReputation`, `test_3_5_EachSybilIdentityCostsAFullBond`.

---

### T6 — An agent goes offline, or stalls the round

**Attack.** Withhold a reveal to prevent the round finalizing, or simply disappear.

**Defence.** The round finalizes on **quorum**, not unanimity. An agent that commits and
never reveals is slashed for exactly that ("committed without revealing"), and absence
decays reputation.

**Evidence.** `test_3_6_RoundFinalizesWithQuorumWhenAnAgentIsOffline`,
`test_3_6_ChronicAbsenceCompounds`, `test_3_6_BelowQuorumPublishesNoPrice`.

Observed live, and not by a test: the API process was killed mid-reveal during
verification. The round finalized to **Failed — "quorum not met"**, the three agents who
had committed without revealing were slashed, **no price was posted**, and `latestPrice`
continued serving the previous good round.

---

### T7 — "The AI said so" is unfalsifiable

**Attack.** An operator invents a justification after the fact to defend a bad price.

**Defence.** Each submission commits a `keccak256` of its full reasoning document **in the
commit transaction, before any price is revealed**. The document is served separately and
the hash recomputed on read. The ordering is the proof: the explanation existed before the
outcome was known.

**Evidence.** `test_3_7_SourceHashIsRecordedAndAuditable`. Every round export includes both
hashes and the instructions to check them.

**Residual.** The system proves the reasoning was *committed early*, not that it is *good
reasoning*. A confidently wrong argument hashes exactly as well as a correct one. What
makes it costly is T2, not T7.

---

### T8 — The bond is not worth losing

**Attack.** Slashing a token the issuer prints freely deters nothing.

**Defence.** Three properties, all checkable on chain:

1. `SwarmToken.cap` is **immutable**. No function raises it, so a posted bond cannot be
   diluted after the fact.
2. `SwarmRedeemer` holds native BOT and exchanges it for burned $SWARM at an **immutable
   rate**. An operator who could reprice redemptions could devalue a posted bond
   retroactively.
3. `backingBps()` reports what fraction of circulating supply that floor actually covers,
   and **the dashboard displays it**. Currently 100%.

**Evidence.** 16 tests in `SwarmToken.t.sol`, including that redemption refuses rather than
partially filling, and that issuing more supply visibly dilutes reported backing.

**Residual.** Until `lockBacking()` is called the operator can withdraw the floor. That is
a real trust assumption and it is listed at the top of this document rather than buried.

---

### T9 — A bad price gets through anyway

**Attack.** Every defence above fails and a wrong price is posted.

**Defence.** An **optimistic dispute window**. A price is not servable until it matures.
Anyone may bond a challenge against it; an upheld challenge **voids** the record entirely —
it is never served, and it is skipped when anchoring the next deviation cap, so the feed
re-anchors on the last good price rather than on the bad one.

**Evidence.** `test_3_8_UpheldDisputeVoidsThePrice`,
`test_3_8_DismissedDisputeForfeitsBondAndRestoresPrice`,
`test_3_8_FinalizedPriceIsProvisionalBeforeItMatures`,
`test_3_8_CannotDisputeAfterWindowCloses`.

**Residual.** Resolution is by a single `disputeResolver` address. See trust assumptions.

---

### T10 — A consumer reads a price that does not exist

**Attack.** Not an attack — a failure mode, and the most dangerous one in the system.

An oracle that returns `0` when it has nothing causes a lending market to value all
collateral at zero and liquidate every position it holds.

**Defence.** `latestPrice()` **reverts**. So does the Chainlink adapter's
`latestRoundData()`. There is no code path that returns a stale, zero, disputed, voided or
unmatured price.

**Evidence.** `test_RevertsWhenNoPriceHasEverBeenPosted`,
`test_ARevertNeverDegradesIntoAZeroAnswer`, plus four refusal cases in the adapter suite.
Verified live: calling `latestPrice` for an unregistered asset reverts rather than
returning zero.

---

### T11 — Value leaks out of the registry

**Attack.** Any sequence of register / stake / slash / reward / withdraw that creates or
destroys tokens inside the contract.

**Defence.** The accounting identity
`stakeToken.balanceOf(registry) == totalStaked + slashPool` must hold always.

**Evidence.** Not one scripted assertion — a **stateful invariant** run against random
operation orderings: 128,000 handler calls, zero reverts, in `Invariants.t.sol`. Plus five
further invariants: the slash pool can never exceed what was actually slashed, reputation
stays within bounds, the active set stays bounded, every active agent meets the minimum
bond, and an unbonding agent carries no weight.

Verified continuously on chain during testing, including immediately after a slashing
round: `393112476961389842608 + 6887523038610157392 = 400000000000000000000`, exactly the
registry's token balance.

---

## What is genuinely not defended

Listed plainly, because a reviewer will find them anyway and the pitch is honesty.

- **Correlated model failure.** All four agents call the same model family. A systematic
  failure on this asset class would move all four together and the median with them.
- **Sustained weight majority.** Bounded per round, not prevented. See T3.
- **Deep chain reorgs.** Commit and reveal are separate transactions.
- **A malicious `disputeResolver`.** Single address in this build.
- **Data-source poisoning upstream.** The dossier is issuer-disclosed material. If the
  issuer lies, every agent reasons correctly from a false premise and the oracle prices the
  lie. Only the Treasury yield is independently sourced.
- **A silent change to `maxAge`.** `PriceFeed.setMaxAge` is owner-only and emits no event,
  and `maxAge` lives in a private struct with no getter. So the staleness threshold can be
  changed without any observer being able to detect it, and the countdown the dashboard
  shows is the value from the `AssetRegistered` log — the threshold *as registered*, not
  necessarily the one in force. This is a defect in the deployed contract rather than a
  design decision. It is recorded rather than patched because fixing it means redeploying
  `PriceFeed`, which would discard the price history this deployment exists to demonstrate;
  the fix belongs in the next deploy, as an event on `setMaxAge` and a public getter.
- **A stuck nonce.** An RPC outage can leave a wallet with a consumed nonce and no mined
  transaction, blocking every later transaction from that wallet. The keeper detects this
  and refuses to start rather than retrying into it, but clearing it needs an operator
  (`cli unstick`). An unattended keeper stays down until someone runs that.
