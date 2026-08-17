/**
 * Chain plumbing. ABIs are read straight from Foundry's build output, so they can never drift
 * from the deployed contracts.
 */
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Address,
  type Hex,
  type Log,
} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {CHAIN_ID, REPO_ROOT, network, type ChainId} from "./config.ts";

export const botTestnet = defineChain({
  id: 968,
  name: "BOT Chain Testnet",
  nativeCurrency: {name: "Test BOT", symbol: "tBOT", decimals: 18},
  rpcUrls: {default: {http: [network(968).rpc]}},
  blockExplorers: {default: {name: "BotScan", url: "https://scan.bohr.life"}},
});

export const botMainnet = defineChain({
  id: 677,
  name: "BOT Chain",
  nativeCurrency: {name: "BOT", symbol: "BOT", decimals: 18},
  rpcUrls: {default: {http: [network(677).rpc]}},
  blockExplorers: {default: {name: "BotScan", url: "https://scan.botchain.ai"}},
});

export const anvil = defineChain({
  id: 31337,
  name: "Anvil",
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: {default: {http: [network(31337).rpc]}},
});

export function chainFor(chainId: ChainId = CHAIN_ID) {
  if (chainId === 968) return botTestnet;
  if (chainId === 677) return botMainnet;
  return anvil;
}

/**
 * Reads a contract ABI out of Foundry's artifact directory.
 *
 * `SWARMNAV_ABI_DIR` points at a copy of that directory, for a host built from one
 * subdirectory of the repo that cannot see `contracts/out` at all. It must stay a *copy of
 * the build output* rather than hand-maintained ABIs — reading Foundry's own artifacts is
 * what makes drift between this code and the deployed bytecode impossible, and hand-writing
 * them would trade that guarantee for convenience.
 */
export function abiOf(contract: string, file = `${contract}.sol`): Abi {
  const root = process.env.SWARMNAV_ABI_DIR ?? join(REPO_ROOT, "contracts", "out");
  const path = join(root, file, `${contract}.json`);
  try {
    return JSON.parse(readFileSync(path, "utf8")).abi as Abi;
  } catch {
    throw new Error(`Missing artifact for ${contract} at ${path}. Run: cd contracts && forge build`);
  }
}

export const ABI = {
  get consensusRound() {
    return abiOf("ConsensusRound");
  },
  get agentRegistry() {
    return abiOf("AgentRegistry");
  },
  get priceFeed() {
    return abiOf("PriceFeed");
  },
  get vault() {
    return abiOf("RWACollateralVault");
  },
  get erc20() {
    return abiOf("RWAShareToken", "DemoAssets.sol");
  },
  get usdx() {
    return abiOf("USDX", "DemoAssets.sol");
  },
  get swarmToken() {
    return abiOf("SwarmToken");
  },
  get swarmRedeemer() {
    return abiOf("SwarmRedeemer");
  },
};

/**
 * Read client. Batching collapses concurrent `eth_call`s into one HTTP request —
 * BOT Chain has no Multicall3, but its RPC does accept JSON-RPC batch arrays.
 *
 * `batch: true`, not `batch: {wait: N}`: the explicit-wait form makes every lone
 * sequential call sit out the debounce window, measured at ~6x slower on this RPC.
 */
export function publicClient(chainId: ChainId = CHAIN_ID) {
  return createPublicClient({
    chain: chainFor(chainId),
    transport: http(network(chainId).rpc, {batch: true}),
  });
}

export function walletFor(privateKey: Hex, chainId: ChainId = CHAIN_ID) {
  const account = privateKeyToAccount(privateKey);
  return {
    account,
    client: createWalletClient({account, chain: chainFor(chainId), transport: http(network(chainId).rpc)}),
  };
}

export function explorerTx(hash: string, chainId: ChainId = CHAIN_ID): string {
  const base = network(chainId).explorer;
  return base ? `${base}/tx/${hash}` : hash;
}

export function explorerAddress(address: Address, chainId: ChainId = CHAIN_ID): string {
  const base = network(chainId).explorer;
  return base ? `${base}/address/${address}` : address;
}

/**
 * What a stretch of work actually cost, accumulated from receipts as they land.
 *
 * A round sends ten transactions from five wallets, so no single call site can total it,
 * and threading an accumulator through each one would guarantee that the next transaction
 * added is the one left out. Metering inside `send` — which every on-chain action in this
 * codebase already goes through — makes the count structurally complete instead.
 *
 * `effectiveGasPrice` comes off the receipt rather than from `getGasPrice`, so this is the
 * price the transaction was actually charged, not the price quoted around the time it ran.
 */
export interface GasMeter {
  transactions: number;
  gasUsed: bigint;
  costWei: bigint;
}

let meter: GasMeter | null = null;

/** Begins metering, discarding any previous total. Returns the live meter. */
export function startGasMeter(): GasMeter {
  meter = {transactions: 0, gasUsed: 0n, costWei: 0n};
  return meter;
}

/** The running total, or null when nothing is being metered. */
export function gasMeter(): GasMeter | null {
  return meter ? {...meter} : null;
}

/**
 * Sends a transaction and waits for its receipt, surfacing reverts as readable errors.
 * Every on-chain action in this codebase goes through here, so nothing is ever "simulated".
 */
export async function send(
  privateKey: Hex,
  request: {address: Address; abi: Abi; functionName: string; args?: unknown[]; value?: bigint},
  chainId: ChainId = CHAIN_ID,
): Promise<{hash: Hex; gasUsed: bigint; blockNumber: bigint; logs: readonly Log[]}> {
  const pub = publicClient(chainId);
  const {account, client} = walletFor(privateKey, chainId);

  // Simulate first so a revert surfaces with its decoded custom error rather than as
  // an opaque out-of-gas at broadcast time.
  const {request: sim} = await pub.simulateContract({
    account,
    address: request.address,
    abi: request.abi,
    functionName: request.functionName,
    args: request.args ?? [],
    value: request.value,
  });

  const hash = await client.writeContract(sim);
  const receipt = await waitForReceipt(pub, hash, chainId);

  // Metered before the revert check: a reverted transaction still burns gas, and a cost
  // report that quietly omitted failures would understate what running this really costs.
  if (meter) {
    meter.transactions += 1;
    meter.gasUsed += receipt.gasUsed;
    meter.costWei += receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
  }

  if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);

  return {hash, gasUsed: receipt.gasUsed, blockNumber: receipt.blockNumber, logs: receipt.logs ?? []};
}

/**
 * Waits for a receipt, and does not mistake a slow transaction for a failed one.
 *
 * This chain occasionally takes several minutes to include a transaction. The previous
 * 120-second wait turned that into a thrown error, which aborted the round — while the
 * transaction went on to succeed. A round was abandoned mid-reveal because of it, leaving
 * the round open on chain with work that had actually landed.
 *
 * A submitted transaction is either pending or mined; neither state is a failure. So the
 * timeout is raised to something realistic for this chain, and when it does elapse the
 * receipt is polled for directly before giving up — the transaction may simply have been
 * confirmed a moment after the wait expired. Only a genuine absence is an error, and it
 * says so with the hash, so an operator can look it up rather than guess.
 */
async function waitForReceipt(
  pub: ReturnType<typeof publicClient>,
  hash: Hex,
  chainId: ChainId,
): Promise<{
  status: string;
  gasUsed: bigint;
  blockNumber: bigint;
  effectiveGasPrice?: bigint;
  logs?: readonly Log[];
}> {
  try {
    return (await pub.waitForTransactionReceipt({
      hash,
      timeout: 300_000,
      pollingInterval: 2_000,
      retryCount: 10,
    })) as never;
  } catch (err) {
    // The wait gave up. Ask the chain directly a few more times before calling it lost.
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise((r) => setTimeout(r, 4_000));
      try {
        const receipt = await pub.getTransactionReceipt({hash});
        if (receipt) return receipt as never;
      } catch {
        // Not mined yet; getTransactionReceipt throws rather than returning null.
      }
    }
    throw new Error(
      `Transaction ${hash} was submitted but is still not confirmed after 6 minutes. ` +
        `It may yet land — check ${explorerTx(hash, chainId)} before re-running, so the ` +
        `same action is not submitted twice.`,
    );
  }
}
