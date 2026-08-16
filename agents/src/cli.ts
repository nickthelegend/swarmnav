#!/usr/bin/env node
/**
 * SwarmNAV operator CLI.
 *
 *   node src/cli.ts status                 inspect the live deployment
 *   node src/cli.ts fund [amount]          send native BOT from the deployer to each agent
 *   node src/cli.ts register               bond every agent into the registry
 *   node src/cli.ts round                  run one full valuation round
 *   node src/cli.ts round --rogue income      one agent on a corrupted data feed
 *   node src/cli.ts round --rogue income,cost  several — demonstrates the deviation cap
 *   node src/cli.ts verify <sourceHash>    recompute an agent's provenance hash
 *   node src/cli.ts lending                exercise the lending market against the feed
 */
import {formatEther, keccak256, parseEther, toHex, type Address} from "viem";

import {ABI, explorerAddress, explorerTx, publicClient, send, walletFor} from "./chain.ts";
import {
  AGENT_IDS,
  CHAIN_ID,
  agentAddress,
  deployerKey,
  isDeployed,
  loadDeployment,
  network,
  type AgentId,
} from "./config.ts";
import {runRound} from "./orchestrator.ts";
import {ensureRegistered} from "./agent.ts";
import {METHODOLOGIES} from "./methodologies.ts";
import {availableTransports} from "./llm.ts";
import {SHARES_OUTSTANDING} from "./data/property.ts";
import {submissionByHash} from "./db.ts";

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
    case "verify":
      return verify(args[0]);
    case "lending":
      return lending();
    default:
      console.log(
        [
          "SwarmNAV CLI",
          "",
          "  status                 inspect the live deployment",
          "  fund [amount]          send native gas + bond funding to each agent",
          "  register               bond every agent into the registry",
          "  round [--rogue a,b]    run one full valuation round",
          "  verify <sourceHash>    recompute an agent's provenance hash",
          "  lending                exercise the lending market against the feed",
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
    ["RWACollateralVault", d.collateralVault],
  ] as const) {
    console.log(`  ${name.padEnd(19)} ${explorerAddress(addr as Address)}`);
  }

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
        `bond ${formatEther(agent.stake).padStart(8)} ${sym()}  ` +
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

  await runRound({rogueAgents});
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
