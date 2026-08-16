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

/** Reads a contract ABI out of Foundry's artifact directory. */
export function abiOf(contract: string, file = `${contract}.sol`): Abi {
  const path = join(REPO_ROOT, "contracts", "out", file, `${contract}.json`);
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
 * Sends a transaction and waits for its receipt, surfacing reverts as readable errors.
 * Every on-chain action in this codebase goes through here, so nothing is ever "simulated".
 */
export async function send(
  privateKey: Hex,
  request: {address: Address; abi: Abi; functionName: string; args?: unknown[]; value?: bigint},
  chainId: ChainId = CHAIN_ID,
): Promise<{hash: Hex; gasUsed: bigint; blockNumber: bigint}> {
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
  const receipt = await pub.waitForTransactionReceipt({hash, timeout: 120_000});
  if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);

  return {hash, gasUsed: receipt.gasUsed, blockNumber: receipt.blockNumber};
}
