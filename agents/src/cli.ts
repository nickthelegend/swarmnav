#!/usr/bin/env node
/**
 * SwarmNAV operator CLI.
 *
 *   node src/cli.ts status                 inspect the live deployment
 *   node src/cli.ts fund [amount]          send native gas to each agent (not the bond)
 *   node src/cli.ts register               bond every agent into the registry
 *   node src/cli.ts round                  run one full valuation round
 *   node src/cli.ts round --rogue income      one agent on a corrupted data feed
 *   node src/cli.ts round --rogue income,cost  several — demonstrates the deviation cap
 *   node src/cli.ts round --asset denver   price a different asset
 *   node src/cli.ts assets                 what is registered on chain
 *   node src/cli.ts keeper                 run rounds forever, keeping the price current
 *   node src/cli.ts keeper --every 900     interval in seconds (default 600, minimum 30)
 *   node src/cli.ts mint                   issue $SWARM bonds to every agent
 *   node src/cli.ts verify <sourceHash>    recompute an agent's provenance hash
 *   node src/cli.ts lending                exercise the lending market against the feed
 */
import {formatEther, keccak256, parseEther, toHex, type Address} from "viem";

import {privateKeyToAccount} from "viem/accounts";

import {ABI, explorerAddress, explorerTx, publicClient, send, walletFor} from "./chain.ts";
import {
  assetIdFor,
  deployedAssetKeys,
  AGENT_IDS,
  CHAIN_ID,
  agentAddress,
  agentKey,
  deployerKey,
  isDeployed,
  loadDeployment,
  network,
  type AgentId,
} from "./config.ts";
import {runRound} from "./orchestrator.ts";
import {startKeeper} from "./keeper.ts";
import {ensureRegistered} from "./agent.ts";
import {METHODOLOGIES} from "./methodologies.ts";
import {availableTransports} from "./llm.ts";
import {chainLabel, settlements, verifyAll, verifyRound} from "./verifier.ts";
import {ASSET_KEYS, DEFAULT_ASSET, asset, sharesOutstanding, type AssetKey} from "./data/assets.ts";
import {backup, integrity, submissionByHash} from "./db.ts";

const [, , command, ...args] = process.argv;
const sym = () => network().symbol;
const usd = (n: number) => `$${n.toLocaleString(undefined, {maximumFractionDigits: 2})}`;

async function main() {
  switch (command) {
    case "status":
      return status();
    case "fund":
      return fund(args[0]);
    case "register":
      return register();
    case "round":
      return round();
    case "keeper":
      return keeper();
    case "assets":
      return listAssets();
    case "mint":
      return mint(args[0]);
    case "backup":
      return runBackup(args[0]);
    case "check":
      return runIntegrity();
    case "verify":
      return verify(args[0]);
    case "lending":
      return lending();
    case "unstick":
      return unstick();
    case "market":
      return market(args[0]);
    case "audit":
      return audit(args[0]);
    case "doctor":
      return doctor();
    case "ledger":
      return ledger();
    case "redeem":
      return redeem(args[0], args[1]);
    case "dispute":
      return dispute(args[0], args[1]);
    case "resolve":
      return resolve(args[0], args[1], args[2]);
    default:
      console.log(
        [
          "SwarmNAV CLI",
          "",
          "  status                 inspect the live deployment",
          "  fund [amount]          send native gas to each agent (bonds come from `mint`)",
          "  register               bond every agent into the registry",
          "  round [--rogue a,b]    run one full valuation round",
          "  keeper [--every N]     run rounds forever (N seconds between rounds)",
          "  assets                 every asset registered on chain, with its live price",
          "  mint [amount]          issue $SWARM bonds to every agent",
          "  backup [path]          safe copy of the provenance database",
          "  check                  verify the database and report what it holds",
          "  verify <sourceHash>    recompute an agent's provenance hash",
          "  lending                exercise the lending market against the feed",
          "  unstick                clear wallets whose nonce is blocked by an unmined tx",
          "  market [asset]         the live market data the agents value against",
          "  audit [round]          recompute prices from chain logs alone (all rounds if omitted)",
          "  doctor                 diagnose the whole stack and say what to fix",
          "  ledger                 every slash and reward, from registry events",
          "  redeem <agent> [amount]        burn an agent's $SWARM for real BOT at the fixed rate",
          "  dispute <round> [asset]        challenge a provisional price, posting the bond",
          "  resolve <round> <upheld|dismissed> [asset]  rule on an open dispute",
          "",
          `  agents: ${AGENT_IDS.join(", ")}`,
        ].join("\n"),
      );
      // A mistyped command is an error a script has to be able to detect. Printing help and
      // exiting 0 tells a caller the command succeeded, which is how a typo in a deploy
      // script becomes a step that silently did nothing. No argument at all is a genuine
      // request for help, so that stays a success.
      if (command) process.exitCode = 1;
  }
}

// -----------------------------------------------------------------------------

async function status() {
  const n = network();
  console.log(`\nnetwork   ${n.name} (chain ${CHAIN_ID})`);
  console.log(`rpc       ${n.rpc}`);

  const transports = await availableTransports();
  console.log(`inference ${transports.length ? transports.join(", ") : "NONE AVAILABLE"}`);
  if (transports.length === 0) {
    console.log(`          set ANTHROPIC_API_KEY, or install and sign into the Claude CLI`);
  }

  if (!isDeployed()) {
    console.log(`\nno deployment for chain ${CHAIN_ID}.`);
    console.log(`  cd contracts && forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast`);
    return;
  }

  const d = loadDeployment();
  const pub = publicClient();

  console.log(`\ncontracts`);
  for (const [name, addr] of [
    ["ConsensusRound", d.consensusRound],
    ["AgentRegistry", d.agentRegistry],
    ["PriceFeed", d.priceFeed],
    ["SwarmToken", d.swarmToken],
    ["SwarmRedeemer", d.swarmRedeemer],
    ["AggregatorV3", d.aggregatorV3],
    ["RWACollateralVault", d.collateralVault],
  ] as [string, Address | undefined][]) {
    if (addr) console.log(`  ${name.padEnd(19)} ${explorerAddress(addr)}`);
  }

  // A bond only deters an attacker as far as $SWARM is worth something, so the coverage
  // behind it is reported next to the addresses rather than left for someone to go and
  // read off the chain themselves.
  const [supply, backing] = await Promise.all([
    pub.readContract({address: d.swarmToken, abi: ABI.swarmToken, functionName: "totalSupply"}),
    pub.readContract({address: d.swarmRedeemer, abi: ABI.swarmRedeemer, functionName: "backingBps"}),
  ]);
  const floor = await pub.getBalance({address: d.swarmRedeemer});
  console.log(
    `\nbond economy` +
      `\n  SWARM issued      ${formatEther(supply as bigint)}` +
      `\n  redeemer holds    ${formatEther(floor)} ${sym()}` +
      `\n  backing           ${(Number(backing as bigint) / 100).toFixed(1)}% of circulating supply`,
  );

  console.log(`\nagents`);
  for (const id of AGENT_IDS) {
    const addr = agentAddress(id);
    const [agent, weight, balance] = await Promise.all([
      pub.readContract({
        address: d.agentRegistry,
        abi: ABI.agentRegistry,
        functionName: "getAgent",
        args: [addr],
      }) as Promise<{stake: bigint; reputation: bigint; roundsSeen: number; roundsAccurate: number; active: boolean; registeredAt: bigint}>,
      pub.readContract({
        address: d.agentRegistry,
        abi: ABI.agentRegistry,
        functionName: "weightOf",
        args: [addr],
      }) as Promise<bigint>,
      pub.getBalance({address: addr}),
    ]);

    const state = agent.registeredAt === 0n ? "unregistered" : agent.active ? "active" : "inactive";
    console.log(
      `  ${id.padEnd(7)} ${METHODOLOGIES[id].name.padEnd(24)} ${state.padEnd(13)} ` +
        `bond ${formatEther(agent.stake).padStart(8)} SWARM  ` +
        `rep ${(Number(agent.reputation) / 100).toFixed(1).padStart(5)}%  ` +
        `weight ${formatEther(weight).padStart(8)}  ` +
        `wallet ${Number(formatEther(balance)).toFixed(3)} ${sym()}  ` +
        `${agent.roundsAccurate}/${agent.roundsSeen} accurate`,
    );
  }

  const rounds = (await pub.readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "roundCount",
  })) as bigint;
  console.log(`\nrounds run  ${rounds}`);

  try {
    const [price, roundId, updatedAt] = (await pub.readContract({
      address: d.priceFeed,
      abi: ABI.priceFeed,
      functionName: "latestPrice",
      args: [d.assetId],
    })) as [bigint, bigint, number];
    const perShare = Number(price) / 1e18;
    console.log(`consensus   ${usd(perShare)}/share  (NAV ${usd(perShare * SHARES_OUTSTANDING)})`);
    console.log(`            round #${roundId}, posted ${new Date(Number(updatedAt) * 1000).toISOString()}`);
  } catch {
    console.log(`consensus   no matured price yet (run a round, then wait out the dispute window)`);
  }
}

// -----------------------------------------------------------------------------

async function fund(amount = "0.6") {
  const d = loadDeployment();
  const {client, account} = walletFor(deployerKey());
  const pub = publicClient();

  const balance = await pub.getBalance({address: account.address});
  console.log(`deployer ${account.address}: ${formatEther(balance)} ${sym()}`);

  const per = parseEther(amount);
  const needed = per * BigInt(AGENT_IDS.length);
  if (balance < needed) {
    console.error(
      `\nInsufficient balance: need ${formatEther(needed)} ${sym()} to fund ` +
        `${AGENT_IDS.length} agents at ${amount} each.`,
    );
    if (CHAIN_ID === 968) console.error(`Claim testnet tBOT at https://faucet.botchain.ai/basic`);
    process.exit(1);
  }

  for (const id of AGENT_IDS) {
    const to = agentAddress(id);
    const hash = await client.sendTransaction({to, value: per});
    await pub.waitForTransactionReceipt({hash});
    console.log(`  ${id.padEnd(7)} ${to}  ${amount} ${sym()}  ${explorerTx(hash)}`);
  }
  void d;
}

async function register() {
  for (const id of AGENT_IDS) {
    const result = await ensureRegistered(id);
    console.log(`  ${id.padEnd(7)} ${result}`);
  }
}

async function round() {
  const assetKey = readAssetArg();
  const rogueIdx = args.indexOf("--rogue");
  const rogueAgents =
    rogueIdx !== -1
      ? ((args[rogueIdx + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean) as AgentId[])
      : [];

  for (const id of rogueAgents) {
    if (!AGENT_IDS.includes(id)) {
      console.error(`unknown agent "${id}". known: ${AGENT_IDS.join(", ")}`);
      process.exit(1);
    }
  }
  if (rogueIdx !== -1 && rogueAgents.length === 0) {
    console.error(`--rogue needs at least one agent. known: ${AGENT_IDS.join(", ")}`);
    process.exit(1);
  }

  await runRound({assetKey, rogueAgents});
}

// -----------------------------------------------------------------------------

/**
 * Recomputes an agent's provenance hash from the stored payload and checks it against
 * what the agent actually put on chain. This is edge case 3.7 made concrete: a price
 * is only auditable if the reasoning behind it can be proven after the fact.
 */
async function verify(sourceHash?: string) {
  if (!sourceHash) {
    console.error("usage: verify <sourceHash>");
    process.exit(1);
  }

  const record = submissionByHash(sourceHash);
  if (!record) {
    console.error(`no stored provenance for ${sourceHash}`);
    process.exit(1);
  }

  const recomputed = keccak256(toHex(record.payload));
  const matches = recomputed.toLowerCase() === sourceHash.toLowerCase();

  const d = loadDeployment();
  const onChain = (await publicClient().readContract({
    address: d.consensusRound,
    abi: ABI.consensusRound,
    functionName: "getSubmission",
    args: [BigInt(record.roundId), record.agentAddress as Address],
  })) as {sourceHash: string; price: bigint};

  const onChainMatches = onChain.sourceHash.toLowerCase() === sourceHash.toLowerCase();

  console.log(`\nround #${record.roundId}  agent ${record.agentId} (${record.methodology})`);
  console.log(`model      ${record.llmModel} via ${record.llmTransport}`);
  console.log(`price      ${usd(record.priceUsd)}/share`);
  console.log(`\nhash recomputed from stored payload : ${matches ? "MATCH" : "MISMATCH"}`);
  console.log(`hash recorded on chain              : ${onChainMatches ? "MATCH" : "MISMATCH"}`);
  console.log(`on-chain price matches payload      : ${onChain.price.toString() === record.priceWei ? "MATCH" : "MISMATCH"}`);
  console.log(`\nreasoning:\n${record.reasoning}`);

  if (!matches || !onChainMatches) process.exit(1);
}

// -----------------------------------------------------------------------------

/** Exercises the lending market that consumes the feed. */
async function lending() {
  const d = loadDeployment();
  const pub = publicClient();
  const {account} = walletFor(deployerKey());

  const [price, roundId] = (await pub.readContract({
    address: d.priceFeed,
    abi: ABI.priceFeed,
    functionName: "latestPrice",
    args: [d.assetId],
  }).catch(() => {
    console.error("No matured consensus price yet. Run a round and wait out the dispute window.");
    process.exit(1);
  })) as [bigint, bigint, number];

  console.log(`\ncollateral price  ${usd(Number(price) / 1e18)}/share  (round #${roundId})`);

  const shares = parseEther("10");
  await send(deployerKey(), {
    address: d.rwaShareToken,
    abi: ABI.erc20,
    functionName: "approve",
    args: [d.collateralVault, shares],
  });
  await send(deployerKey(), {
    address: d.collateralVault,
    abi: ABI.vault,
    functionName: "deposit",
    args: [shares],
  });
  console.log(`deposited         10 shares as collateral`);

  const available = (await pub.readContract({
    address: d.collateralVault,
    abi: ABI.vault,
    functionName: "availableToBorrow",
    args: [account.address],
  })) as bigint;
  console.log(`borrowing power   ${usd(Number(available) / 1e18)} USDX at 50% LTV`);

  const draw = available / 2n;
  const {hash} = await send(deployerKey(), {
    address: d.collateralVault,
    abi: ABI.vault,
    functionName: "borrow",
    args: [draw],
  });
  console.log(`borrowed          ${usd(Number(draw) / 1e18)} USDX  ${explorerTx(hash)}`);

  const ltv = (await pub.readContract({
    address: d.collateralVault,
    abi: ABI.vault,
    functionName: "ltvBpsOf",
    args: [account.address],
  })) as bigint;
  console.log(`position LTV      ${(Number(ltv) / 100).toFixed(1)}%  (liquidation at 75%)`);
}

main().catch((err) => {
  console.error(`\n${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});


// -----------------------------------------------------------------------------

/**
 * Runs rounds until interrupted.
 *
 * This is what turns SwarmNAV from a thing you demo into a feed that stays current. It is
 * deliberately a foreground process rather than a daemon: an operator watching the log is
 * the supervision, and anything longer-lived belongs to systemd or a container runtime
 * that already knows how to restart it.
 */
async function keeper() {
  if (!isDeployed()) {
    console.error(`No deployment for chain ${CHAIN_ID}. Deploy first.`);
    process.exit(1);
  }

  const transports = await availableTransports();
  if (transports.length === 0) {
    console.error(
      "No inference transport available. SwarmNAV performs real model inference and will\n" +
        "not fabricate a valuation. Set ANTHROPIC_API_KEY, or sign in to the Claude CLI.",
    );
    process.exit(1);
  }

  const everyIdx = args.indexOf("--every");
  const every = everyIdx >= 0 ? Number(args[everyIdx + 1]) : 600;
  if (!Number.isFinite(every) || every <= 0) {
    console.error("--every takes a positive number of seconds");
    process.exit(1);
  }

  const rogueIdx = args.indexOf("--rogue");
  const rogueAgents =
    rogueIdx >= 0
      ? (args[rogueIdx + 1] ?? "")
          .split(",")
          .map((a) => a.trim())
          .filter(Boolean)
      : [];
  const unknown = rogueAgents.filter((a) => !AGENT_IDS.includes(a as AgentId));
  if (unknown.length > 0) {
    console.error(`unknown agent(s): ${unknown.join(", ")}. Known: ${AGENT_IDS.join(", ")}`);
    process.exit(1);
  }

  const maxIdx = args.indexOf("--rounds");
  const maxRounds = maxIdx >= 0 ? Number(args[maxIdx + 1]) : undefined;

  console.log(`\nSwarmNAV keeper — ${network().name} (chain ${CHAIN_ID})`);
  console.log(`inference: ${transports.join(", ")}`);
  console.log(`interval : ${Math.max(every, 30)}s`);
  console.log(`press ctrl-c to stop after the current round\n`);

  const handle = startKeeper({
    intervalSeconds: every,
    maxRounds,
    rogueAgents: rogueAgents as AgentId[],
  });

  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      if (stopping) {
        console.log("\nsecond signal — exiting now");
        process.exit(130);
      }
      stopping = true;
      console.log(`\n${sig} received`);
      handle.stop();
    });
  }

  await handle.done;
}

/**
 * Issues $SWARM bonds to every configured agent.
 *
 * Separate from `fund`, which sends the gas asset. Two different assets do two different
 * jobs — gas pays for transactions, $SWARM is what an agent stands to lose — and collapsing
 * them into one command is how an operator ends up with agents that can transact but not
 * bond, or the reverse.
 */
async function mint(amountArg?: string) {
  const d = loadDeployment();
  const amount = parseEther(amountArg ?? "100");

  const wallets = AGENT_IDS.map((id) => agentAddress(id));
  console.log(`\nissuing ${formatEther(amount)} SWARM to ${wallets.length} agents`);
  console.log(`token ${d.swarmToken}\n`);

  const receipt = await send(deployerKey(), {
    address: d.swarmToken,
    abi: ABI.swarmToken,
    functionName: "fundAgents",
    args: [wallets, amount],
  });
  console.log(`  ${explorerTx(receipt.hash)}`);

  const pub = publicClient();
  for (const id of AGENT_IDS) {
    const bal = (await pub.readContract({
      address: d.swarmToken,
      abi: ABI.swarmToken,
      functionName: "balanceOf",
      args: [agentAddress(id)],
    })) as bigint;
    console.log(`  ${id.padEnd(7)} ${formatEther(bal)} SWARM`);
  }

  // A bond nothing backs is not a bond, so report the coverage rather than let the
  // operator assume it.
  const backing = (await pub.readContract({
    address: d.swarmRedeemer,
    abi: ABI.swarmRedeemer,
    functionName: "backingBps",
  })) as bigint;
  console.log(`\nredeemer backing: ${(Number(backing) / 100).toFixed(1)}% of circulating SWARM`);
  if (backing < 10_000n) {
    console.log(`  fund ${d.swarmRedeemer} with ${sym()} to deepen the floor.`);
  }
}


/**
 * A safe copy of the provenance store.
 *
 * The chain holds every price; it does not hold the reasoning behind them. That lives
 * here and nowhere else, so it is the one piece of state genuinely worth backing up.
 */
async function runBackup(path?: string) {
  const {path: written, bytes} = backup(path);
  console.log(`\nprovenance backed up`);
  console.log(`  ${written}`);
  console.log(`  ${(bytes / 1024).toFixed(0)} KB`);
}

async function runIntegrity() {
  const r = integrity();
  console.log(`\nprovenance database`);
  console.log(`  integrity     ${r.ok ? "ok" : r.message}`);
  console.log(`  schema        v${r.schemaVersion}`);
  console.log(`  submissions   ${r.submissions}`);
  console.log(`  rounds        ${r.rounds}`);
  console.log(`  deployments   ${r.deployments}`);
  console.log(`  size          ${(r.bytes / 1024).toFixed(0)} KB`);
  if (!r.ok) process.exit(1);
}


/**
 * The `--asset` flag, validated against both the catalogue and the chain.
 *
 * Checking only the catalogue would let an operator start a round for an asset the
 * contracts have never heard of, which fails several transactions later with an opaque
 * revert instead of here with a sentence.
 */
function readAssetArg(): AssetKey {
  const i = args.indexOf("--asset");
  if (i < 0) return DEFAULT_ASSET;
  const key = args[i + 1];
  if (!ASSET_KEYS.includes(key as AssetKey)) {
    console.error(`unknown asset "${key}". known: ${ASSET_KEYS.join(", ")}`);
    process.exit(1);
  }
  if (!deployedAssetKeys().includes(key)) {
    console.error(
      `asset "${key}" exists in the catalogue but is not registered on chain ${CHAIN_ID}.\n` +
        `Run: cd contracts && forge script script/RegisterAsset.s.sol --rpc-url bot_testnet --broadcast`,
    );
    process.exit(1);
  }
  return key as AssetKey;
}

/** Every asset this deployment prices, and what the feed currently says about each. */
async function listAssets() {
  const pub = publicClient();
  const d = loadDeployment();
  console.log(`\nassets registered on chain ${CHAIN_ID}\n`);

  for (const key of deployedAssetKeys()) {
    const id = assetIdFor(key);
    const cat = ASSET_KEYS.includes(key as AssetKey) ? asset(key as AssetKey) : null;
    let price = "no price yet";
    try {
      const [p, rid] = (await pub.readContract({
        address: d.priceFeed,
        abi: ABI.priceFeed,
        functionName: "latestPrice",
        args: [id],
      })) as readonly [bigint, bigint, bigint];
      price = `${usd(Number(formatEther(p)))}/share  (round #${rid})`;
    } catch {
      // latestPrice reverts by design when nothing is servable. That is a state, not an
      // error, and for a freshly registered asset it is the expected one.
    }
    console.log(`  ${key.padEnd(8)} ${cat?.property.name ?? d.assets?.[key]?.description ?? ""}`);
    console.log(`  ${" ".repeat(8)} ${id}`);
    console.log(`  ${" ".repeat(8)} ${price}`);
    if (cat) {
      console.log(
        `  ${" ".repeat(8)} ${cat.sharesOutstanding.toLocaleString()} shares · ` +
          `${cat.property.physical.rentableSqft.toLocaleString()} sqft · ${cat.property.assetClass}`,
      );
    }
    console.log("");
  }
}

/**
 * Clears wallets whose next nonce is occupied by a transaction that will never be mined.
 *
 * An RPC outage on this chain can accept a transaction, never mine it, and then fail to
 * find it by hash. The nonce stays consumed and everything behind it queues forever — the
 * one failure the keeper's exponential backoff cannot recover from, because retrying just
 * queues another transaction behind the same wall.
 *
 * The fix is the standard one: broadcast a no-op to the same nonce at a gas price high
 * enough to displace whatever is there. It is a separate command rather than something a
 * round does automatically, because replacing a transaction that may still be in flight is
 * an operator's call.
 */
async function unstick() {
  const pub = publicClient();
  const gasPrice = (await pub.getGasPrice()) * 3n;

  const wallets: {label: string; key: `0x${string}`}[] = [
    {label: "deployer", key: deployerKey()},
    ...AGENT_IDS.map((id) => ({label: id as string, key: agentKey(id)})),
  ];

  console.log(`\nchecking ${wallets.length} wallets on chain ${CHAIN_ID}\n`);
  let cleared = 0;
  let failed = 0;

  for (const w of wallets) {
    const {account, client} = walletFor(w.key);
    const [latest, pending] = await Promise.all([
      pub.getTransactionCount({address: account.address}),
      pub.getTransactionCount({address: account.address, blockTag: "pending"}),
    ]);

    if (pending <= latest) {
      console.log(`  ${w.label.padEnd(9)} clear (nonce ${latest})`);
      continue;
    }

    console.log(`  ${w.label.padEnd(9)} ${pending - latest} queued, replacing nonces ${latest}..${pending - 1}`);
    for (let nonce = latest; nonce < pending; nonce++) {
      // Re-read before each send. This chain serves reads from several out-of-sync
      // backends, so the range computed above can already be stale by the time the
      // previous replacement lands — and sending to a spent nonce is a guaranteed reject
      // that would otherwise be reported as a failure to clear.
      const current = await pub.getTransactionCount({address: account.address});
      if (nonce < current) {
        console.log(`    nonce ${nonce} already advanced past — skipping`);
        continue;
      }

      try {
        const hash = await client.sendTransaction({
          to: account.address,
          value: 0n,
          nonce,
          gasPrice,
          gas: 21_000n,
        });
        const receipt = await pub.waitForTransactionReceipt({hash, timeout: 120_000});
        console.log(`    nonce ${nonce} cleared in block ${receipt.blockNumber}`);
        cleared += 1;
      } catch (err) {
        failed += 1;
        console.log(`    nonce ${nonce} FAILED: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
      }
    }
  }

  // Reported separately: "nothing was stuck" after a failed replacement would be the
  // opposite of the truth, and this command exists precisely for the case where an
  // operator needs to trust what it says.
  if (cleared === 0 && failed === 0) console.log("\nnothing was stuck\n");
  else console.log(`\ncleared ${cleared} nonce(s), ${failed} could not be cleared\n`);
  if (failed > 0) process.exitCode = 1;
}

/**
 * Recomputes posted prices from raw chain logs and reports whether they hold up.
 *
 * Deliberately independent: no database, no API, and no aggregating view function. It
 * reads `Revealed` events, runs its own weighted median, and checks the answer against
 * `RoundFinalized` and `PricePosted`. A reader who trusts none of this project's own
 * software can run it and get the same numbers.
 */
async function audit(arg?: string) {
  const one = arg != null && arg !== "" ? Number(arg) : null;
  if (one != null && !Number.isFinite(one)) throw new Error(`not a round number: ${arg}`);

  const results = one != null ? [await verifyRound(one)] : await verifyAll();
  if (results.length === 0) {
    console.log("\nno finalized rounds on this deployment yet\n");
    return;
  }

  console.log(`\nrecomputing ${results.length} round(s) from event logs on ${chainLabel()}\n`);

  for (const r of results) {
    const mark = r.ok ? "OK  " : "FAIL";
    console.log(
      `  ${mark} round ${String(r.roundId).padStart(3)}  ` +
        `${r.reveals.length} reveals  median ${usd(Number(formatEther(r.recomputedMedian)))}` +
        `${r.capped ? `  -> capped to ${usd(Number(formatEther(r.finalPrice)))}` : ""}`,
    );
    if (r.agreement) {
      console.log(
        `       spread ${usd(Number(formatEther(r.agreement.low)))}–${usd(Number(formatEther(r.agreement.high)))}` +
          `  ${(r.agreement.spreadBps / 100).toFixed(1)}% of median` +
          `  sigma ${(r.agreement.coefficientBps / 100).toFixed(1)}%`,
      );
    }
    for (const p of r.problems) console.log(`       ${p}`);
  }

  const failed = results.filter((r) => !r.ok);
  const capped = results.filter((r) => r.capped).length;

  console.log(
    `\n  ${results.length - failed.length}/${results.length} rounds reproduce exactly` +
      `${capped > 0 ? `, ${capped} clamped by the deviation cap` : ""}`,
  );
  console.log(
    failed.length === 0
      ? "  every posted price is reproducible from public logs alone\n"
      : `  ${failed.length} round(s) did NOT reproduce — see above\n`,
  );

  if (failed.length > 0) process.exitCode = 1;
}

/**
 * Challenges a provisional price before it matures.
 *
 * The optimistic dispute window is the mechanism THREAT-MODEL T9 rests on: a price is
 * provisional for `disputeWindow` seconds, anyone may challenge it by posting a bond, and
 * a challenged price is immediately unservable. Until this command existed the mechanism
 * was implemented and tested in Solidity but had never been exercised against the live
 * deployment, which makes it a claim rather than a demonstrated property.
 *
 * Anyone may dispute — it is permissionless by design — but it costs a bond, so a spurious
 * challenge is not free.
 */
async function dispute(roundArg?: string, assetArg?: string) {
  const roundId = Number(roundArg);
  if (!Number.isFinite(roundId)) throw new Error("usage: dispute <round> [asset]");

  const key = (assetArg ?? DEFAULT_ASSET) as AssetKey;
  if (!ASSET_KEYS.includes(key)) throw new Error(`unknown asset "${key}"`);

  const pub = publicClient();
  const d = loadDeployment();
  const assetId = assetIdFor(key);

  const bond = (await pub.readContract({
    address: d.priceFeed,
    abi: ABI.priceFeed,
    functionName: "disputeBond",
  })) as bigint;

  // A round id belongs to an asset, and `getPriceAt` reverts with a raw custom error when
  // the pair does not exist. That is a normal typo — asking for Denver's round while naming
  // Austin — and answering it with an undecoded selector helps nobody, so the mismatch is
  // caught here and the round is located on whichever asset actually holds it.
  let record: {price: bigint; roundId: bigint; finalizedAt: bigint; maturesAt: bigint; disputed: boolean; voided: boolean};
  try {
    record = (await pub.readContract({
      address: d.priceFeed,
      abi: ABI.priceFeed,
      functionName: "getPriceAt",
      args: [assetId, BigInt(roundId)],
    })) as typeof record;
  } catch {
    const elsewhere: string[] = [];
    for (const other of deployedAssetKeys()) {
      if (other === key) continue;
      try {
        await pub.readContract({
          address: d.priceFeed,
          abi: ABI.priceFeed,
          functionName: "getPriceAt",
          args: [assetIdFor(other), BigInt(roundId)],
        });
        elsewhere.push(other);
      } catch {
        // Not on this asset either.
      }
    }
    throw new Error(
      `Round ${roundId} has no posted price on ${key}.` +
        (elsewhere.length > 0
          ? ` It belongs to ${elsewhere.join(", ")} — try: node src/cli.ts dispute ${roundId} ${elsewhere[0]}`
          : ` No asset on this deployment has a price for round ${roundId}; it may have failed to reach quorum.`),
    );
  }

  const secondsLeft = Number(record.maturesAt) - Math.floor(Date.now() / 1000);
  console.log(`\nround ${roundId} on ${key}: ${usd(Number(formatEther(record.price)))}/share`);
  console.log(`  disputed  ${record.disputed}`);
  console.log(`  voided    ${record.voided}`);
  console.log(`  window    ${secondsLeft > 0 ? `${secondsLeft}s remaining` : `closed ${-secondsLeft}s ago`}`);

  // Checked here rather than left to the revert, because "the window closed" is an
  // expected outcome an operator needs to understand, not a failure to debug.
  if (secondsLeft <= 0) {
    throw new Error(
      `The dispute window for round ${roundId} closed ${-secondsLeft}s ago. A matured price ` +
        `can no longer be challenged — that is what makes it final. Dispute a round within ` +
        `${Number(record.maturesAt) - Number(record.finalizedAt)}s of it finalizing.`,
    );
  }
  if (record.disputed) throw new Error(`Round ${roundId} is already disputed.`);

  console.log(`\nposting ${formatEther(bond)} ${sym()} bond…`);
  const receipt = await send(deployerKey(), {
    address: d.priceFeed,
    abi: ABI.priceFeed,
    functionName: "dispute",
    args: [assetId, BigInt(roundId)],
    value: bond,
  });
  console.log(`  disputed  ${explorerTx(receipt.hash)}`);

  // The point of the mechanism: a challenged price stops being servable immediately.
  try {
    const [price] = (await pub.readContract({
      address: d.priceFeed,
      abi: ABI.priceFeed,
      functionName: "latestPrice",
      args: [assetId],
    })) as readonly [bigint, bigint, bigint];
    console.log(`\n  feed now serves ${usd(Number(formatEther(price)))}/share — the previous good price`);
  } catch {
    console.log(`\n  feed now reverts: no matured, undisputed price is available for ${key}`);
  }
  console.log(`\n  resolve with: node src/cli.ts resolve ${roundId} <upheld|dismissed> ${key}\n`);
}

/**
 * Rules on an open dispute.
 *
 * Upheld means the challenge was right: the price is voided permanently and the bond comes
 * back. Dismissed means it was wrong: the price becomes servable again and the bond is
 * forfeited. Only the `disputeResolver` may call this — a single address in this build,
 * which THREAT-MODEL lists among what is genuinely not defended.
 */
async function resolve(roundArg?: string, verdictArg?: string, assetArg?: string) {
  const roundId = Number(roundArg);
  if (!Number.isFinite(roundId)) throw new Error("usage: resolve <round> <upheld|dismissed> [asset]");

  const verdict = (verdictArg ?? "").toLowerCase();
  if (verdict !== "upheld" && verdict !== "dismissed") {
    throw new Error(`verdict must be "upheld" or "dismissed", not "${verdictArg}"`);
  }
  const upheld = verdict === "upheld";

  const key = (assetArg ?? DEFAULT_ASSET) as AssetKey;
  if (!ASSET_KEYS.includes(key)) throw new Error(`unknown asset "${key}"`);

  const pub = publicClient();
  const d = loadDeployment();
  const assetId = assetIdFor(key);

  console.log(`\nresolving round ${roundId} on ${key} as ${verdict}…`);
  const receipt = await send(deployerKey(), {
    address: d.priceFeed,
    abi: ABI.priceFeed,
    functionName: "resolveDispute",
    args: [assetId, BigInt(roundId), upheld],
  });
  console.log(`  resolved  ${explorerTx(receipt.hash)}`);

  const record = (await pub.readContract({
    address: d.priceFeed,
    abi: ABI.priceFeed,
    functionName: "getPriceAt",
    args: [assetId, BigInt(roundId)],
  })) as {price: bigint; disputed: boolean; voided: boolean};

  console.log(`\n  round ${roundId}: disputed=${record.disputed} voided=${record.voided}`);
  console.log(
    upheld
      ? "  the price is struck permanently; the bond went back to the challenger"
      : "  the price is servable again; the bond was forfeited to the feed",
  );

  try {
    const [price, rid] = (await pub.readContract({
      address: d.priceFeed,
      abi: ABI.priceFeed,
      functionName: "latestPrice",
      args: [assetId],
    })) as readonly [bigint, bigint, bigint];
    console.log(`  feed now serves ${usd(Number(formatEther(price)))}/share from round ${rid}\n`);
  } catch {
    console.log(`  feed reverts: nothing servable for ${key}\n`);
  }
}

/**
 * Burns an agent's unbonded $SWARM and pays out the BOT behind it.
 *
 * This is the half of the token design that had never been run. `$SWARM` is what an agent
 * stakes and stands to lose, and the argument that losing it *matters* rests entirely on it
 * being convertible to something real. `SwarmRedeemer` holds native BOT at an immutable
 * rate and `redeem` burns before it pays, so the same tokens cannot be redeemed twice.
 *
 * Only unbonded balance can be redeemed — a posted bond lives in the registry, not in the
 * agent's wallet, which is the whole point of posting it.
 */
async function redeem(agentArg?: string, amountArg?: string) {
  const id = agentArg as AgentId;
  if (!AGENT_IDS.includes(id)) {
    throw new Error(`usage: redeem <${AGENT_IDS.join("|")}> [amount]`);
  }

  const pub = publicClient();
  const d = loadDeployment();
  const address = agentAddress(id);

  const [held, rate, backing] = await Promise.all([
    pub.readContract({address: d.swarmToken, abi: ABI.swarmToken, functionName: "balanceOf", args: [address]}) as Promise<bigint>,
    pub.readContract({address: d.swarmRedeemer, abi: ABI.swarmRedeemer, functionName: "rateWeiPerToken"}) as Promise<bigint>,
    pub.getBalance({address: d.swarmRedeemer}),
  ]);

  const amount = amountArg ? parseEther(amountArg) : held;
  if (amount === 0n) throw new Error(`${id} holds no unbonded SWARM to redeem`);
  if (amount > held) {
    throw new Error(
      `${id} holds ${formatEther(held)} unbonded SWARM, cannot redeem ${formatEther(amount)}. ` +
        `A posted bond sits in the registry, not the wallet — unbond it first if that is what you meant.`,
    );
  }

  const owed = (await pub.readContract({
    address: d.swarmRedeemer,
    abi: ABI.swarmRedeemer,
    functionName: "quote",
    args: [amount],
  })) as bigint;

  console.log(`\nredeeming ${formatEther(amount)} SWARM for ${id}`);
  console.log(`  rate       ${formatEther(rate)} ${sym()} per SWARM`);
  console.log(`  owed       ${formatEther(owed)} ${sym()}`);
  console.log(`  backing    ${formatEther(backing)} ${sym()} held by the redeemer`);

  if (owed > backing) {
    throw new Error(
      `The redeemer holds ${formatEther(backing)} ${sym()} and this would owe ${formatEther(owed)}. ` +
        `It refuses rather than partially filling — fund it first.`,
    );
  }

  const before = await pub.getBalance({address});

  // burnFrom needs an allowance, so this is genuinely two transactions.
  console.log(`\n  approving…`);
  const approve = await send(agentKey(id), {
    address: d.swarmToken,
    abi: ABI.swarmToken,
    functionName: "approve",
    args: [d.swarmRedeemer, amount],
  });
  console.log(`  approved   ${explorerTx(approve.hash)}`);

  console.log(`  redeeming…`);
  const receipt = await send(agentKey(id), {
    address: d.swarmRedeemer,
    abi: ABI.swarmRedeemer,
    functionName: "redeem",
    args: [amount],
  });
  console.log(`  redeemed   ${explorerTx(receipt.hash)}`);

  const [after, heldAfter, supply] = await Promise.all([
    pub.getBalance({address}),
    pub.readContract({address: d.swarmToken, abi: ABI.swarmToken, functionName: "balanceOf", args: [address]}) as Promise<bigint>,
    pub.readContract({address: d.swarmToken, abi: ABI.swarmToken, functionName: "totalSupply"}) as Promise<bigint>,
  ]);

  // Gas comes out of the same balance, so the delta is not exactly `owed` — reporting both
  // rather than the difference, which would look like the rate was wrong.
  console.log(`\n  ${id} SWARM   ${formatEther(held)} -> ${formatEther(heldAfter)} (burned)`);
  console.log(`  ${id} ${sym().padEnd(6)} ${formatEther(before)} -> ${formatEther(after)} (payout minus gas)`);
  console.log(`  SWARM supply now ${formatEther(supply)}\n`);
}

/** Every stake movement the registry has made, read from its own events. */
async function ledger() {
  const {movements, byAgent} = await settlements();
  if (movements.length === 0) {
    console.log("\nno slashes or rewards recorded on this deployment yet\n");
    return;
  }

  const label = new Map(AGENT_IDS.map((id) => [agentAddress(id).toLowerCase(), id as string]));
  const name = (a: string) => label.get(a.toLowerCase()) ?? `${a.slice(0, 10)}…`;

  console.log(`\nsettlement ledger — ${movements.length} movements on ${chainLabel()}\n`);
  for (const m of movements.slice(-20)) {
    const sign = m.kind === "slash" ? "-" : "+";
    console.log(
      `  block ${String(m.blockNumber).padStart(9)}  ${name(m.agent).padEnd(7)} ` +
        `${sign}${formatEther(m.amount).padStart(22)} SWARM  -> ${formatEther(m.stakeAfter).padStart(8)} bonded` +
        `${m.reason ? `  (${m.reason})` : ""}`,
    );
  }
  if (movements.length > 20) console.log(`  … ${movements.length - 20} earlier movements omitted`);

  console.log(`\nlifetime, per agent\n`);
  for (const a of byAgent) {
    const net = Number(formatEther(a.net));
    console.log(
      `  ${name(a.agent).padEnd(7)} ${String(a.slashes).padStart(3)} slashes ` +
        `${String(a.rewards).padStart(3)} rewards  ` +
        `slashed ${formatEther(a.slashed).slice(0, 10).padStart(11)}  ` +
        `rewarded ${formatEther(a.rewarded).slice(0, 10).padStart(11)}  ` +
        `net ${net >= 0 ? "+" : ""}${net.toFixed(6)} SWARM`,
    );
  }

  const slashed = byAgent.reduce((s2, a) => s2 + a.slashed, 0n);
  const rewarded = byAgent.reduce((s2, a) => s2 + a.rewarded, 0n);
  console.log(
    `\n  ${formatEther(slashed)} SWARM slashed, ${formatEther(rewarded)} redistributed as rewards\n`,
  );
}

/**
 * Diagnoses everything a round needs, and says what to do about whatever is missing.
 *
 * Every other command assumes the setup is sound and fails at the first thing that is not.
 * That is fine for an operator who built the deployment and miserable for anyone else: the
 * failure arrives four minutes into a round, as a revert, from whichever check happened to
 * run first. This runs the checks in dependency order and reports all of them, so one pass
 * produces the whole list of what to fix rather than the first item on it.
 *
 * Exits non-zero if anything would block a round, so it also works as a gate in a script.
 */
async function doctor() {
  type Check = {label: string; ok: boolean; detail: string; fix?: string; fatal: boolean};
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  const n = network();
  console.log(`\nSwarmNAV doctor — ${n.name} (chain ${CHAIN_ID})\n`);

  // 1. RPC. Everything else depends on it, so a failure here short-circuits the rest.
  let blockNumber: bigint | null = null;
  try {
    blockNumber = await publicClient().getBlockNumber();
    add({label: "RPC", ok: true, detail: `${n.rpc} at block ${blockNumber}`, fatal: true});
  } catch (err) {
    add({
      label: "RPC",
      ok: false,
      detail: err instanceof Error ? err.message.split("\n")[0] : String(err),
      fix: `Check ${n.rpc} is reachable.`,
      fatal: true,
    });
    report(checks);
    return;
  }

  // 2. Inference. A round without it produces nothing, and this is the check most likely
  //    to fail on someone else's machine.
  const transports = await availableTransports();
  add({
    label: "Inference",
    ok: transports.length > 0,
    detail: transports.length > 0 ? transports.join(", ") : "no transport available",
    fix: "Set ANTHROPIC_API_KEY, or install the Claude CLI and sign in.",
    fatal: true,
  });

  // 3. Deployment manifest.
  if (!isDeployed()) {
    add({
      label: "Deployment",
      ok: false,
      detail: `no manifest for chain ${CHAIN_ID}`,
      fix: "cd contracts && forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast",
      fatal: true,
    });
    report(checks);
    return;
  }
  const d = loadDeployment();
  add({label: "Deployment", ok: true, detail: `${Object.keys(d.assets ?? {}).length || 1} asset(s) registered`, fatal: true});

  const pub = publicClient();

  // 4. Contracts actually have code. A manifest pointing at an empty address is the
  //    failure mode after redeploying to a fresh chain with a stale file.
  const named: [string, Address | undefined][] = [
    ["ConsensusRound", d.consensusRound],
    ["AgentRegistry", d.agentRegistry],
    ["PriceFeed", d.priceFeed],
    ["SwarmToken", d.swarmToken],
    ["SwarmRedeemer", d.swarmRedeemer],
  ];
  const missing: string[] = [];
  for (const [label, addr] of named) {
    if (!addr) {
      missing.push(`${label} (absent from manifest)`);
      continue;
    }
    const code = await pub.getCode({address: addr});
    if (!code || code === "0x") missing.push(`${label} at ${addr}`);
  }
  add({
    label: "Contracts",
    ok: missing.length === 0,
    detail: missing.length === 0 ? `${named.length} contracts have code` : `no code at: ${missing.join(", ")}`,
    fix: "The manifest points at addresses with no code. Redeploy, or fix contracts/deployments/.",
    fatal: true,
  });

  // 5. Wallets: gas, bond, and a clear nonce. These are the three ways a round dies late.
  const minStake = (await pub.readContract({
    address: d.agentRegistry,
    abi: ABI.agentRegistry,
    functionName: "minStake",
  })) as bigint;
  const gasPrice = await pub.getGasPrice();
  const floor = gasPrice * 400_000n;

  const shortGas: string[] = [];
  const shortBond: string[] = [];
  const blocked: string[] = [];

  for (const id of AGENT_IDS) {
    const addr = agentAddress(id);
    const [bal, agent, latest, pending] = await Promise.all([
      pub.getBalance({address: addr}),
      pub.readContract({address: d.agentRegistry, abi: ABI.agentRegistry, functionName: "getAgent", args: [addr]}) as Promise<{stake: bigint}>,
      pub.getTransactionCount({address: addr}),
      pub.getTransactionCount({address: addr, blockTag: "pending"}),
    ]);
    if (bal < floor) shortGas.push(`${id} (${Number(formatEther(bal)).toFixed(4)})`);
    if (agent.stake < minStake) shortBond.push(`${id} (${formatEther(agent.stake)})`);
    if (pending > latest) blocked.push(`${id} (${pending - latest} queued)`);
  }

  const deployerAddress = privateKeyToAccount(deployerKey()).address;
  const depBal = await pub.getBalance({address: deployerAddress});

  add({
    label: "Gas",
    ok: shortGas.length === 0 && depBal >= gasPrice * 600_000n,
    detail:
      shortGas.length === 0
        ? `all agents above ${formatEther(floor)} ${sym()}, deployer holds ${Number(formatEther(depBal)).toFixed(4)}`
        : `short: ${shortGas.join(", ")}`,
    fix: "node src/cli.ts fund",
    fatal: true,
  });

  add({
    label: "Bonds",
    ok: shortBond.length === 0,
    detail: shortBond.length === 0 ? `all agents bonded at or above ${formatEther(minStake)} SWARM` : `short: ${shortBond.join(", ")}`,
    fix: "node src/cli.ts mint && node src/cli.ts register",
    fatal: true,
  });

  add({
    label: "Nonces",
    ok: blocked.length === 0,
    detail: blocked.length === 0 ? "no wallet has an unmined transaction" : `blocked: ${blocked.join(", ")}`,
    fix: "node src/cli.ts unstick",
    fatal: true,
  });

  // 6. Provenance database.
  const db = integrity();
  add({
    label: "Database",
    ok: db.ok,
    detail: `${db.message}, schema v${db.schemaVersion}, ${db.submissions} submissions across ${db.rounds} rounds`,
    fix: "Restore from a backup; the file is corrupt.",
    fatal: false,
  });

  // 7. Whether the feed is currently serving anything. Not fatal — a fresh deployment
  //    legitimately has no price yet, and saying so beats implying breakage.
  const servable: string[] = [];
  const silent: string[] = [];
  for (const key of deployedAssetKeys()) {
    try {
      await pub.readContract({address: d.priceFeed, abi: ABI.priceFeed, functionName: "latestPrice", args: [assetIdFor(key)]});
      servable.push(key);
    } catch {
      silent.push(key);
    }
  }
  add({
    label: "Feed",
    ok: true,
    detail:
      servable.length > 0
        ? `serving ${servable.join(", ")}${silent.length ? `; nothing yet for ${silent.join(", ")}` : ""}`
        : "no asset has a servable price yet — run a round",
    fatal: false,
  });

  report(checks);

  function report(list: Check[]) {
    for (const c of list) {
      console.log(`  ${c.ok ? "ok  " : "FAIL"}  ${c.label.padEnd(12)} ${c.detail}`);
      if (!c.ok && c.fix) console.log(`        ${" ".repeat(12)} fix: ${c.fix}`);
    }
    const blocking = list.filter((c) => !c.ok && c.fatal);
    console.log(
      blocking.length === 0
        ? `\n  ready to run a round\n`
        : `\n  ${blocking.length} problem(s) would stop a round\n`,
    );
    if (blocking.length > 0) process.exitCode = 1;
  }
}

/**
 * The live market inputs the agents value against, for the asset given.
 *
 * Separate from `status`, which reports the oracle's own state. This reports the world the
 * oracle is reading — fetched from the same source, at the same moment, by the same code the
 * round uses, so what is printed here is what the next round will actually see.
 */
async function market(assetArg?: string) {
  const key = (assetArg ?? DEFAULT_ASSET) as AssetKey;
  if (!ASSET_KEYS.includes(key)) {
    throw new Error(`unknown asset "${key}". known: ${ASSET_KEYS.join(", ")}`);
  }

  const {fetchMarketSnapshot, formatSnapshot} = await import("rwa-feeds");
  const a = asset(key);
  const snapshot = await fetchMarketSnapshot({metro: a.metro});

  console.log(`\nlive market conditions for ${a.property.name}`);
  console.log(`${a.property.location}\n`);
  console.log(formatSnapshot(snapshot));
  console.log(`\nfetched ${snapshot.fetchedAt}`);
  console.log("every figure above is committed into each agent's provenance hash.\n");
}
