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
          "",
          `  agents: ${AGENT_IDS.join(", ")}`,
        ].join("\n"),
      );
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
