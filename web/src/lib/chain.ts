/**
 * Chain access for the dashboard.
 *
 * Every consensus number shown in the UI — price, stake, reputation, slashes — is read
 * straight from the contracts here. The provenance API is used only for the reasoning
 * text behind a submission, never for state the chain already knows.
 */
import {createPublicClient, createWalletClient, custom, defineChain, http, type Address} from "viem";

export const BOT_TESTNET = defineChain({
  id: 968,
  name: "BOT Chain Testnet",
  nativeCurrency: {name: "Test BOT", symbol: "tBOT", decimals: 18},
  rpcUrls: {default: {http: ["https://rpc.bohr.life"]}},
  blockExplorers: {default: {name: "BotScan", url: "https://scan.bohr.life"}},
});

export const BOT_MAINNET = defineChain({
  id: 677,
  name: "BOT Chain",
  nativeCurrency: {name: "BOT", symbol: "BOT", decimals: 18},
  rpcUrls: {default: {http: ["https://rpc.botchain.ai"]}},
  blockExplorers: {default: {name: "BotScan", url: "https://scan.botchain.ai"}},
});

export const ANVIL = defineChain({
  id: 31337,
  name: "Local Anvil",
  nativeCurrency: {name: "Ether", symbol: "ETH", decimals: 18},
  rpcUrls: {default: {http: ["http://127.0.0.1:8545"]}},
});

export const CHAINS = {968: BOT_TESTNET, 677: BOT_MAINNET, 31337: ANVIL} as const;
export type SupportedChainId = keyof typeof CHAINS;

export function chainFor(id: number) {
  return CHAINS[id as SupportedChainId] ?? BOT_TESTNET;
}

/**
 * Read client for a chain.
 *
 * Batching is on because a dashboard refresh issues roughly two dozen `eth_call`s
 * (per-agent state, per-submission state, history, vault). BOT Chain has no Multicall3
 * deployed, but its RPC does accept JSON-RPC batch arrays, so viem collapses concurrent
 * calls into a single HTTP request instead of two dozen.
 *
 * `batch: true` specifically, not `batch: {wait: N}`. Measured against this RPC, the
 * explicit-wait form made four sequential reads take 3612ms against 604ms unbatched,
 * because each lone call sits out the debounce window before it is flushed. `batch: true`
 * matches unbatched latency sequentially and halves it for concurrent reads
 * (158ms vs 318ms for four), which is the case that actually occurs here.
 */
export function publicClientFor(id: number) {
  const chain = chainFor(id);
  return createPublicClient({
    chain,
    transport: http(chain.rpcUrls.default.http[0], {batch: true}),
  });
}

export function explorerFor(id: number): string {
  return chainFor(id).blockExplorers?.default.url ?? "";
}

export function txLink(id: number, hash: string): string {
  const base = explorerFor(id);
  return base ? `${base}/tx/${hash}` : "";
}

export function addressLink(id: number, address: string): string {
  const base = explorerFor(id);
  return base ? `${base}/address/${address}` : "";
}

// -----------------------------------------------------------------------------
// Wallet
// -----------------------------------------------------------------------------

interface Eip1193Provider {
  request(args: {method: string; params?: unknown[]}): Promise<unknown>;
  on?(event: string, handler: (...args: never[]) => void): void;
  removeListener?(event: string, handler: (...args: never[]) => void): void;
}

export function injectedProvider(): Eip1193Provider | undefined {
  return (globalThis as {ethereum?: Eip1193Provider}).ethereum;
}

export async function connectWallet(chainId: number): Promise<Address> {
  const provider = injectedProvider();
  if (!provider) throw new Error("No injected wallet found. Install MetaMask to connect.");

  const accounts = (await provider.request({method: "eth_requestAccounts"})) as Address[];
  await ensureNetwork(chainId);
  return accounts[0];
}

/** Switches the wallet to the target chain, adding it first if it is unknown. */
export async function ensureNetwork(chainId: number): Promise<void> {
  const provider = injectedProvider();
  if (!provider) throw new Error("No injected wallet found");

  const chain = chainFor(chainId);
  const hexId = `0x${chainId.toString(16)}`;

  try {
    await provider.request({method: "wallet_switchEthereumChain", params: [{chainId: hexId}]});
  } catch (err) {
    // 4902 = chain not known to the wallet; add it, then the switch succeeds.
    if ((err as {code?: number}).code !== 4902) throw err;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: hexId,
          chainName: chain.name,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: [chain.rpcUrls.default.http[0]],
          blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : [],
        },
      ],
    });
  }
}

export function walletClientFor(chainId: number, account: Address) {
  const provider = injectedProvider();
  if (!provider) throw new Error("No injected wallet found");
  return createWalletClient({account, chain: chainFor(chainId), transport: custom(provider)});
}
