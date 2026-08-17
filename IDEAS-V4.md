# SwarmNAV — 100 ideas, fourth pass

Three lists precede this one: [IDEAS.md](IDEAS.md) (34 built), [IDEAS-V2.md](IDEAS-V2.md)
(27 built), [IDEAS-V3.md](IDEAS-V3.md) (14 built). Everything already built is excluded
here — this list was written after auditing all three against the code, not against their
own status columns.

**No entry below is marked BUILT until it is built and run.** Three previous lists marked
work done before doing it. The status column starts empty on purpose.

---

## What the audit actually found

Reading the repo for gaps rather than for features surfaced four things worth more than
anything on the old lists' tails:

1. **The dispute flow has never been exercised.** `PriceFeed` implements challenge, bond,
   resolve and void. THREAT-MODEL T9 rests on it. The UI describes it. Nothing has ever
   called it. An unexercised security mechanism is a claim, not a feature.
2. **The redeemer has never been exercised.** `$SWARM → BOT` is the entire token story for
   mainnet and `redeem()` has never been called by anything.
3. **Nothing re-derives the price independently.** Every check trusts either the API or a
   contract's own view function. Nobody recomputes the median from raw event logs.
4. ~~**Agents already report confidence and it is thrown away.**~~ **Wrong — checked and
   corrected.** `confidence` is stored nested under `output` in the provenance payload and
   *is* rendered in the provenance drawer. It is not used in aggregation and not visible at
   a glance, but "collected and discarded" was false. Recorded here rather than quietly
   deleted, because the whole point of an audit is that it can be audited.

---

## Tier 1 — build these

| # | Idea | Why a judge cares | Status |
|---|---|---|---|
| 1 | **Independent verifier** — recompute the posted price from raw event logs alone | The strongest possible answer to "is this real?": trusts no API, no view function, no database | **BUILT** — 23/23 reproduce |
| 2 | **Dispute flow exercised end to end on chain** | Turns T9 from a paragraph into a transaction | **BUILT** — round 27, real bond |
| 3 | ~~Confidence surfaced~~ | *withdrawn — the premise was wrong; it is already shown in the provenance drawer* | |
| 4 | **Agreement / dispersion on the price** — real spread of the four valuations | A point estimate with no spread hides how much the swarm actually disagreed | **BUILT** — 34–40% real spread |
| 5 | **$SWARM → BOT redemption exercised on chain** | The mainnet token story, demonstrated rather than described | **BUILT** — 2 SWARM burned |
| 6 | **Settlement ledger** — per-agent stake deltas from registry events | Debt from V3 #6. The record of who lost what and when | **BUILT** — 59 movements |
| 7 | **`doctor` command** — diagnose the whole stack in one call | The unglamorous thing that makes a stranger's first run succeed | **BUILT** — 9 checks |
| 8 | Aggregation counterfactual on real data — median vs mean vs trimmed | Proves the design choice with this deployment's own history | *not built — time* |
| 9 | Confidence-weighted aggregation as an opt-in comparison | Shows the knob exists without changing consensus | *not built — time* |
| 10 | Round retry that reuses completed research | A failed round currently re-pays for four inference calls | *not built — time* |

## Tier 2 — smaller, real

| # | Idea | Status |
|---|---|---|
| 11 | Dispute from the dashboard, with the bond shown | *not built — time* |
| 12 | Dispute state visible on the price (provisional / challenged / final) | *not built — time* |
| 13 | Verifier output as a shareable artifact | **BUILT** — `/api/audit` |
| 14 | `/api/settlements` endpoint | **BUILT** |
| 15 | Per-agent lifetime P&L in $SWARM | **BUILT** — in the ledger |
| 16 | Confidence column in the swarm table | *not built — time* |
| 17 | Standard deviation and range printed in the round log | **BUILT** — in `audit` |
| 18 | Backing percentage change over time | *not built — time* |
| 19 | `cli redeem` command | **BUILT** |
| 20 | Round outcome reason codes, not just state names | *not built — time* |

## Tier 3 — considered, ranked below the line

| # | Idea | Why not now |
|---|---|---|
| 21 | Merkle root of submissions posted on chain | Needs a `PriceFeed` redeploy; costs this deployment's history |
| 22 | TWAP on the feed contract | Same |
| 23 | On-chain dispersion stored with the price | Same |
| 24 | Timelock on owner functions | Same |
| 25 | Multi-sig owner | Same |
| 26 | `setMaxAge` event + getter | Same — recorded in THREAT-MODEL instead |
| 27 | Agent abstain path | Contract change |
| 28 | On-chain model attestation | Contract change |
| 29 | Automatic quorum-failure reopen | Keeper already retries the asset |
| 30 | Fifth auditor agent reviewing the other four | Inference cost per round nearly doubles |
| 31 | Sensitivity analysis per input | Needs many rounds to be meaningful |
| 32 | Evidence diffing between rounds | Dossier is static between rounds |
| 33 | Per-methodology weight tuning from history | Needs many more rounds to tune honestly |
| 34 | Reputation decay by wall clock | Same, and V3 #28 already recorded it |
| 35 | Cross-asset agent accuracy | Needs many rounds on both |
| 36 | Second network deploy | Needs a second faucet |
| 37 | Local anvil demo mode | Real value, but the testnet path already works without a faucet for read-only |
| 38 | Paymaster / gas sponsorship | Not available on this chain |
| 39 | Agent bidding for slots | Invents a market the system does not need |
| 40 | Stake delegation | Scope creep, recorded in V3 |
| 41 | Governance contract | Roadmap |
| 42 | DAO dispute resolution | Roadmap |
| 43 | Slashing insurance | Weakens the "bond is at risk" claim |
| 44 | Cross-chain relay | Dilutes the single-chain story |
| 45 | L2 deployment | Same |
| 46 | Reorg handling | Documented out of scope |
| 47 | CREATE2 addresses | No redeploy need |
| 48 | Upgradeable proxy | Weakens "read the verified source" |
| 49 | Formal verification | Time |
| 50 | Mutation testing | Time |

## Tier 4 — design and motion, considered

| # | Idea | Why not |
|---|---|---|
| 51 | Command palette (⌘K) | The surface is one page; the `?` overlay already maps every key |
| 52 | Presentation / big-screen mode | Browser zoom does this |
| 53 | Guided tour overlay | The page already explains itself inline |
| 54 | First-run onboarding flow | Same — and it would gate the demo behind a wizard |
| 55 | Swarm-convergence animation | Would imply an iterative process; the median is computed once |
| 56 | Slash animation moving tokens to the pool | The row flash already marks it; motion here would editorialise |
| 57 | Side-by-side asset comparison view | Sums or juxtaposes two unrelated assets |
| 58 | Round timeline scrubber | Recorded in V3 #53; export carries the record |
| 59 | j/k navigation between rounds | Deep links already address rounds |
| 60 | Annotated screenshot export | Print stylesheet already covers it |
| 61 | Weight-proportional bar per agent | Distribution strip already encodes weight |
| 62 | Sealed/unsealed unsealing transition | `--sealed` already marks the state statically |
| 63 | Reputation column animating on change | Sparkline already carries the trend |
| 64 | Hover previews on agent rows | Drawer is one click and carries more |
| 65 | Tooltip on every figure | Noise at this density |
| 66 | Theme customisation | Breaks the assigned-colour system |
| 67 | Density toggle | The lattice is the density decision |
| 68 | Custom cursor | Costume |
| 69 | Particle / 3D / sound | Rejected across V2 and V3 for the same reasons |
| 70 | Animated OG image | No consumer supports it |

## Tier 5 — production readiness, considered

| # | Idea | Why not |
|---|---|---|
| 71 | Retry with jitter instead of pure exponential | Single keeper; no thundering herd to avoid |
| 72 | Structured JSON logging | Recorded in V3 #71 |
| 73 | Log levels | Same |
| 74 | Log rotation | Supervisor's job |
| 75 | Prometheus metrics | No scraper in the demo |
| 76 | Distributed tracing | Single process |
| 77 | Rate limiting | Local operator tool |
| 78 | API authentication | Would break "open the dashboard" |
| 79 | Request ID correlation | Single process |
| 80 | Connection pooling | Transport batches already |
| 81 | Response caching | Chain reads are the source of truth |
| 82 | Read replica | Single-writer SQLite is correct |
| 83 | Migration rollback | Forward-only is safer here |
| 84 | Deterministic builds | Time |
| 85 | SBOM | Time |
| 86 | Container image | Two node processes and a static build |
| 87 | Terraform | No infrastructure |
| 88 | Uptime monitoring | No hosted deployment |
| 89 | Chaos testing | The flaky testnet has supplied plenty |
| 90 | Load testing | Round rate is bounded by inference, not by serving |

## Tier 6 — pitch, considered

| # | Idea | Why not |
|---|---|---|
| 91 | Video walkthrough | You record it |
| 92 | Hosted public dashboard | No hosting credential |
| 93 | Live demo URL | Same |
| 94 | Press kit | Overkill |
| 95 | Case study with a real issuer | No issuer |
| 96 | Benchmark against a real appraisal | No appraisal exists; inventing one would be dishonest |
| 97 | Economic model spreadsheet | README's measured cost section covers it |
| 98 | Roadmap document | In the README already |
| 99 | Contributor guide | No contributors |
| 100 | Mainnet deploy | **BLOCKED — spends real BOT, needs a human decision** |

---

## Build record for this pass

**Built and verified: 12.** Tier 1 #1, #2, #4, #5, #6, #7; Tier 2 #13, #14, #15, #17, #19,
plus the `dispute`/`resolve` pair that #2 required.

**Withdrawn: 1.** #3's premise was wrong and the entry says so rather than being deleted.

**Not built: 87**, each with its reason in the table above. The Tier 1 remainder (#8, #9,
#10) is time, not blockage — they are real ideas I did not reach. Tiers 3–6 are ranked
below the line on purpose: most would need a contract redeploy that costs this deployment's
price history, and the rest would clutter the pitch rather than strengthen it.

### What the new work actually surfaced

Two findings worth more than the features that produced them:

**The models disagree by 34–40%.** Four methodologies valuing the same building land
between $4,840 and $7,027 a share. That is not a defect to hide — it is the honest state of
valuing an asset with no market, and it is precisely why a median over independent
reasoners beats any single appraiser. The spread is now published beside every price.

**Slashing is not decorative.** 160.3 SWARM slashed and 145.6 redistributed across 59
movements. `income` is up 62.9 SWARM lifetime; `comps` is down 66.4. Real money has moved
between these agents based on whether they were right.
