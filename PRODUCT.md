# Product

<!-- impeccable:product-schema 1 -->

> Written from repository evidence rather than an interview, at the user's explicit
> instruction ("infer all of this from the code, README, and copy already there — don't ask
> me for it"). Every fact below is traceable to source, tests, deployed contracts, or
> shipped copy. Nothing here is invented; where a fact is genuinely undecided it says so.

## Platform

web

## Users

**The integrating protocol engineer** is the buyer. They run a lending market, vault, or
structured-credit protocol that wants to accept a tokenized real-world asset as collateral,
and they cannot, because no oracle will price it. They arrive asking one question — *can I
trust this number enough to liquidate someone with it?* — and they are looking for the
reasons to say no. They read Solidity. They will check whether the feed returns zero when
it has nothing, because they have been burned by one that did.

**The oracle operator** runs the swarm. They keep this open on a second monitor beside a
terminal, start rounds, and watch them settle. They need to see a round *while it happens*
— which agent is still thinking, which has committed, how long the commit window has left —
because a round that stalls costs a real window and they need to know it stalled, now.

**The challenger** disputes a price they believe is wrong, bonding capital to do it. They
need to audit an individual agent's reasoning before deciding whether to bond against it.

All three are technically sophisticated, skeptical by profession, and reading in an
adversarial frame. None of them wants to be sold to.

## Product Purpose

SwarmNAV produces a price for an asset that has no market to aggregate.

Existing oracles observe a price that already exists somewhere and transport it on chain.
For a single commercial building, a private credit book, or a fine-art position, there is no
tape to observe — the price has to be *produced* by judgment. SwarmNAV makes that judgment
economically accountable: several AI agents, each running a different appraisal
methodology, independently value the asset, bond capital behind their answer, and lose that
bond when they are wrong.

Success is a number a lending protocol is willing to liquidate a position against.

## Positioning

**The mechanism a neighbouring product cannot truthfully copy: the model's reasoning is
hashed on chain before any price is revealed, and being wrong costs bonded capital.**

Chainlink and Pyth aggregate observed market data — they have nothing to aggregate here.
UMA resolves disputes by human token-holder vote, on a timescale of days, and only when
challenged. SwarmNAV differs on both axes at once: it *originates* a price rather than
transporting one, and it holds the originator financially liable for it round by round.

The commit–reveal ordering is what makes "AI said so" auditable rather than assertable. The
`sourceHash` is published before the price is revealed, so the reasoning cannot be edited
afterwards to fit the outcome. A reader recomputes the hash and sees the two match.

## Operating Context

- **Chain:** BOT Chain. Testnet 968 ("bohr", `rpc.bohr.life`, `scan.bohr.life`) is live and
  deployed. Mainnet 677 is not deployed and is an explicit human decision because it spends
  real BOT.
- **The asset under valuation:** a tokenized Austin, TX Class-B office — 42,000 sqft, built
  1998, renovated 2019, 87% occupied — divided into shares. Prices are quoted per share.
- **A round takes about two minutes.** Four real model inferences, ten on-chain
  transactions, and a commit window that must fully elapse. This duration is a fact of the
  product, not a loading state to be hidden.
- **Live external data:** the US Treasury daily par yield curve, fetched per round. The 10Y
  rate feeds the discounted-cash-flow agent's discount rate.
- **Inference is real and has no fallback.** If no transport is configured, no round can
  run. The product will not fabricate a valuation to keep a demo moving.
- **Usage scene:** a second monitor, dark room, beside a terminal, during a working session
  — not a phone on a train, though it must survive one.

## Capabilities and Constraints

**Confirmed, working, deployed:**

- Commit–reveal rounds with a stake-weighted median, deviation cap (circuit breaker),
  proportional slashing against the *raw* median, reputation EMA, and an optimistic dispute
  window.
- Weight is **linear** in bond, deliberately. A concave weight would make splitting a bond
  increase influence, which pays for Sybil attacks.
- `latestPrice()` **reverts** rather than returning zero or stale. A lending market that
  reads zero collateral value liquidates every position it holds.
- A Chainlink `AggregatorV3Interface` adapter, one per asset, so an unmodified consumer can
  read the feed. It returns 18 decimals, not Chainlink's usual 8.
- A round can be driven from the browser, with progress streamed over server-sent events.
- Provenance: every submission's reasoning document is stored and its hash recomputed on
  read, so a reader confirms it is what the agent committed to.
- 99 contract tests, including one per failure mode in the security model.

**Constraints that shape the interface:**

- Four agents. Prices in wei, displayed in USD to whole dollars per share.
- Figures are compared column to column and round to round; they are the content, not
  decoration on it.
- A price can be provisional, disputed, or voided — and the interface must never advertise a
  number the feed itself will not stand behind.
- Agent identity is four fixed methodologies, not an open set. This is a bootstrap phase and
  the product says so rather than implying decentralization it does not have.

**Vocabulary the interface must use correctly and not soften:** commit, reveal, finalize,
bond, slash, quorum, deviation cap, outlier band, dispute window, provisional, voided, raw
median, posted price, weight, reputation.

## Brand Commitments

**Name:** SwarmNAV. NAV as in net asset value.

**Voice — already established across the README, contract comments, and UI copy, and
binding:** plain, technical, and unhedged. It states the mechanism, then states why the
mechanism is that way, usually by naming the failure it prevents. It never markets, never
uses an exclamation mark, and never congratulates the reader.

Shipped examples that define the register:

> "a lending market that reads zero liquidates everybody"

> "Agents were still judged against the raw median — otherwise the circuit breaker would
> slash honest agents for reporting a real move."

> "splitting a stake across identities is exactly weight-neutral"

The voice's signature move is admitting the uncomfortable part rather than routing around
it. Copy that hedges, hypes, or apologises is off-brand here in a way that directly damages
the product, because the entire pitch is "this number is trustworthy" and the prose is the
first evidence a skeptic evaluates.

**Mark:** bonded nodes converging on one — three shells resolving inward to a single point.
Authored, hexagonal, single stroke weight.

## Evidence on Hand

Real, verifiable, and never to be embellished or simulated:

- Deployed contracts on BOT Chain testnet, verified on Blockscout. Manifest at
  `contracts/deployments/968.json`.
- The Chainlink adapter at `0x4bf417658fE8E932DFc27F7c94C87A239C128F03`, serving live.
- Real transaction hashes for every round, commit, reveal, and settlement.
- Round #5, run from the browser: an agent fed a corrupted comparables dossier valued the
  asset at $28,148/share against an honest median of $6,130, and lost 50% of its bond. The
  three honest agents were paid from the slash pool.
- The counterfactual this produced: $6,130 posted versus $11,569 for a naive mean — 88.72%
  off. This is the strongest single number the product owns and it is computed live, never
  hardcoded.
- 99 passing contract tests; `TEST-PLAN.md` records every UI item verified in a real browser
  against the real deployment, including the ones that failed first.

**Absences future work must not fabricate:** no mainnet deployment, no external users, no
audit, no benchmarks, no testimonials, no pricing, no uptime record, no hosted URL.

## Product Principles

1. **Refuse rather than approximate.** Every layer — contract, API, and interface — declines
   to serve a number it cannot stand behind. Zero, stale, and placeholder are failure modes,
   not fallbacks.
2. **Show the mechanism working, don't assert that it works.** A round is legible while it
   happens. A slash is visible as it lands. The reasoning behind a valuation is one click
   from the valuation.
3. **The figures are the content.** Everything else in the interface is scaffolding for
   reading them and must recede.
4. **Name the uncomfortable part.** Provisional prices, the bootstrap agent set, the
   18-decimal mismatch, the absent mainnet. Credibility here is built by disclosure, not
   polish.
5. **Density is a feature.** This reader wants more information per screen, not less. Whitespace
   that buys nothing is cost, not calm.

## Accessibility & Inclusion

- Dark-only is a deliberate instrument aesthetic tied to the usage scene, so contrast must
  be earned within a dark palette rather than assumed.
- Every interactive element must be reachable and operable by keyboard, including table rows
  that open the provenance drawer — that drawer is the feature that makes an AI valuation
  auditable, and mouse-only would put it out of reach.
- Motion conveys state here (a round advancing, a bond being slashed), so
  `prefers-reduced-motion` must deliver the state without the movement rather than simply
  disabling feedback.
- Colour must never be the sole carrier of an outcome; slashed and accurate carry text.
- Touch targets must be comfortable on a coarse pointer without loosening the density the
  desktop reader depends on.
