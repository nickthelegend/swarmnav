---
name: swarmnav
description: Operate the SwarmNAV staked AI valuation oracle from the command line — spin up the four AI valuation agents and run a real valuation round on BOT Chain, price a real-world asset, read the live feed, start or stop the keeper that keeps prices current, audit past rounds against chain logs, run the adversarial attack demo, dispute or resolve a price, bond or redeem $SWARM, and diagnose the stack. Use whenever the user wants to run the agents, run a round, price an asset, check the oracle, demo the attack, or find out why a round will not run.
---

# SwarmNAV

Four AI agents independently value a real-world asset, commit sealed prices on chain, reveal,
and the contract settles who was right — paying the accurate ones out of the bonds of the
inaccurate ones. This skill runs that system.

Every command below produces **real signed transactions on BOT Chain testnet (chain 968)**
and **real model inference**. There is no dry-run mode and no offline fallback, by design.

## Where to run

All commands run from the `agents/` directory of the SwarmNAV repo:

```bash
cd agents
```

Node 26+ is required — the code uses native TypeScript type-stripping and `node:sqlite`.

## Always start with doctor

```bash
node src/cli.ts doctor
```

It checks nine things and, when one fails, prints the exact command that fixes it. **Read its
output before running anything else** — it is the difference between a round that works and a
round that dies four minutes in, after paying for inference.

The failures it reports and what they mean:

Doctor prints its own `fix:` line under any failure, so the table below is a reading aid
rather than the source of truth. The wording is quoted exactly as doctor emits it:

| Doctor says | Cause | Fix it prints |
|---|---|---|
| `FAIL  Bonds      short: comps (40.68…)` | That agent was slashed below the 50 SWARM floor and is no longer eligible to submit | `node src/cli.ts mint && node src/cli.ts register` |
| `FAIL  Gas        short: comps (0.0012)` | That agent's wallet cannot pay for its own commit and reveal | `node src/cli.ts fund` |
| `FAIL  Nonces     blocked: comps (2 queued)` | An RPC outage left a transaction accepted but never mined; everything behind it queues forever and retrying re-enters the wall | `node src/cli.ts unstick` |
| `FAIL  Inference  no transport available` | Neither the Claude CLI nor an API key is present | `Set ANTHROPIC_API_KEY, or install the Claude CLI and sign in.` |
| `FAIL  RPC` / `Deployment` / `Contracts` | The chain, the manifest, or the deployed code is unreachable | The printed fix names the RPC or the redeploy command |

Gas and bonds are **two different assets doing two different jobs**: `fund` sends the native
coin that pays for transactions, `mint` issues the $SWARM an agent stands to lose. Confusing
them wastes time — the round's pre-flight names which one is short.

## Running the agents

```bash
node src/cli.ts round                    # one full round on the default asset
node src/cli.ts round --asset denver     # price a specific asset
node src/cli.ts round --rogue comps      # the attack demo — see below
node src/cli.ts keeper --every 600       # run rounds forever, rotating across assets
```

**A round takes four to six minutes** and does not stream a progress bar for the first
minute. That is real inference: four models each reading the issuer's property dossier plus a
live market snapshot — ten series from FRED and the BLS, fetched that round — then reasoning
to a valuation. Do not assume it has hung — watch for
the four `agent  Methodology  $X` lines, then the commit and reveal transactions.

Order of operations inside a round, for reading the log: research (off chain, in parallel) →
open → commit (sealed) → reveal → finalize (median, deviation cap, slashing, rewards) → the
price is posted and provisional for 60 seconds.

**The keeper** is what makes this a feed rather than a demo. It runs rounds back to back,
rotates across every registered asset one round each, backs off exponentially when a round
fails, and refuses to collide with a round started from the dashboard. A failed round does
not advance the rotation — the asset that went unpriced is the one retried.

## The attack demo

```bash
node src/cli.ts round --rogue comps
```

`comps` is fed a deliberately corrupted dossier. It then reasons *honestly over bad inputs*
and produces a genuinely wrong valuation — the same failure a poisoned data source causes in
production. Watch for three things:

1. The corrupted agent's figure is wildly out (a real run produced 27,869,520 USD against a
   6,130 USD median).
2. **The posted price barely moves.** The stake-weighted median absorbs it.
3. The attacker is slashed on chain, and the honest agents are paid from that slash.

This is the single most convincing thing to show someone. Run it with `audit` afterwards to
prove the price was still reproducible.

## Reading the feed

```bash
node src/cli.ts status      # deployment, bond economy, every agent, live price
node src/cli.ts assets      # every asset on chain with its current price
node src/cli.ts ledger      # every slash and reward, from registry events
node src/cli.ts market      # the live market data the agents value against
node src/cli.ts audit       # recompute every posted price from chain logs alone
node src/cli.ts audit 29    # one round, with its agreement spread
```

`audit` is the honesty check: it rebuilds each posted price from public event logs and
compares against what the feed serves. `N/N rounds reproduce exactly` means nothing was
asserted that the chain does not independently support.

**If `status` or the dashboard says the price is not servable**, that is usually correct
rather than broken: a price older than its asset's `maxAge` (six hours) is refused rather
than served stale, because a lending market reading a stale or zero price liquidates people.
Run a round to refresh it.

## Provenance

```bash
node src/cli.ts verify <sourceHash>
```

Each submission commits a 32-byte hash of its reasoning *before* any price is revealed. This
recomputes that hash from the stored document and prints the reasoning. It is what turns "the
AI said 6,130 a share" into something checkable.

## Disputes and redemption

```bash
node src/cli.ts dispute <round> [asset]                     # challenge a provisional price
node src/cli.ts resolve <round> <upheld|dismissed> [asset]   # rule on it
node src/cli.ts redeem <agent> [amount]                      # burn $SWARM for real BOT
```

Mind the argument order on `resolve`: the verdict comes **second**, the asset third, and the
verdict must be the word `upheld` or `dismissed`.

A dispute is only possible inside the 60-second window after a round finalizes — after that
the price has matured and is final, which is the point. `dispute` posts a real bond that is
forfeited if the challenge is dismissed.

## Housekeeping

```bash
node src/cli.ts check              # database integrity and what it holds
node src/cli.ts backup [path]      # consistent copy of the provenance database
node src/cli.ts lending            # borrow against the feed, to prove a consumer works
```

## Rules

- **Never deploy to or transact on BOT Chain mainnet (chain 677) without the user explicitly
  saying to.** That spends real BOT. Testnet is chain 968 and is what everything above uses.
- Every round costs real testnet gas (~0.03 tBOT) and real inference. Do not run rounds in a
  loop to "check something" — `status`, `assets` and `audit` are free reads.
- Never present a figure this system did not produce. If a round fails, report the failure;
  there is deliberately no fallback valuation anywhere in the codebase.
- Two kinds of input, and do not conflate them. The **property facts** (rent roll, leases,
  square footage, comparables) are issuer-disclosed material in `agents/src/data/assets.ts` —
  that is what an RWA disclosure is, and if the issuer lies the oracle prices the lie. The
  **market data** is fetched live every round from FRED and the BLS with no API key: ten
  series covering the risk-free rate, credit spread, mortgage rate, commercial property price
  growth, vacancy, construction cost, rent CPI and metro labour. `node src/cli.ts market`
  prints exactly what the next round will see. Never describe the property facts as
  market-fetched, and never describe the market data as assumed.
