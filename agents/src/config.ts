/**
 * Runtime configuration: secrets from .env, contract addresses from the deployment manifest
 * that `forge script Deploy` writes. Nothing here is hardcoded per-network by hand, so the
 * agents always talk to whatever was actually deployed.
 */
import {readFileSync, existsSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(HERE, "..", "..");

/** Minimal .env reader. Avoids a dependency for something this small. */
function loadEnvFile(path: string): void {
  if (!existsSync(path)) return;
  for (const rawLine of readFileSync(path, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(join(REPO_ROOT, ".env"));

export const NETWORKS = {
  968: {
    name: "BOT Chain Testnet",
    rpc: process.env.RPC_TESTNET ?? "https://rpc.bohr.life",
    explorer: "https://scan.bohr.life",
    symbol: "tBOT",
  },
  677: {
    name: "BOT Chain Mainnet",
    rpc: process.env.RPC_MAINNET ?? "https://rpc.botchain.ai",
    explorer: "https://scan.botchain.ai",
    symbol: "BOT",
  },
  31337: {
    name: "Local Anvil",
    rpc: process.env.RPC_LOCAL ?? "http://127.0.0.1:8545",
    explorer: "",
    symbol: "ETH",
  },
} as const;

export type ChainId = keyof typeof NETWORKS;

export const CHAIN_ID = Number(process.env.CHAIN_ID ?? 968) as ChainId;

export function network(chainId: ChainId = CHAIN_ID) {
  const n = NETWORKS[chainId];
  if (!n) throw new Error(`Unsupported chain id ${chainId}. Known: ${Object.keys(NETWORKS).join(", ")}`);
  return n;
}

export interface Deployment {
  chainId: number;
  deployer: `0x${string}`;
  priceFeed: `0x${string}`;
  agentRegistry: `0x${string}`;
  consensusRound: `0x${string}`;
  rwaShareToken: `0x${string}`;
  usdx: `0x${string}`;
  collateralVault: `0x${string}`;
  swarmToken: `0x${string}`;
  swarmRedeemer: `0x${string}`;
  aggregatorV3?: `0x${string}`;
  /** Legacy single-asset field. Still written, still the default asset. */
  assetId: `0x${string}`;
  /**
   * Every asset this deployment prices, keyed by the agent-layer handle.
   *
   * Optional because a deployment made before multi-asset existed has only the field
   * above; `assetIdFor` falls back to it rather than breaking on an older manifest.
   */
  assets?: Record<string, {assetId: `0x${string}`; description: string; aggregator?: `0x${string}`}>;
  assetDescription: string;
  minStake: number;
  commitWindow: number;
  revealWindow: number;
  disputeWindow: number;
  minQuorum: number;
  maxDeviationBps: number;
  outlierThresholdBps: number;
}

/**
 * Where the deployment manifest lives.
 *
 * `SWARMNAV_DEPLOYMENTS_DIR` first, because a hosted service is usually built from one
 * subdirectory of the repo and cannot see `contracts/` at all — without an override the
 * manifest is simply absent and every address-dependent route reports "not deployed" while
 * looking healthy otherwise. Falls back to the repo layout, which is what a local checkout
 * always has.
 */
export function deploymentPath(chainId: ChainId = CHAIN_ID): string {
  const dir = process.env.SWARMNAV_DEPLOYMENTS_DIR;
  if (dir) return join(dir, `${chainId}.json`);
  return join(REPO_ROOT, "contracts", "deployments", `${chainId}.json`);
}

export function loadDeployment(chainId: ChainId = CHAIN_ID): Deployment {
  const path = deploymentPath(chainId);
  if (!existsSync(path)) {
    throw new Error(
      `No deployment manifest at ${path}.\n` +
        `Deploy first:  cd contracts && forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast`,
    );
  }
  return JSON.parse(readFileSync(path, "utf8")) as Deployment;
}

export function isDeployed(chainId: ChainId = CHAIN_ID): boolean {
  return existsSync(deploymentPath(chainId));
}

function requireEnv(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`Missing ${key} in swarmnav/.env`);
  return v;
}

export const deployerKey = () => requireEnv("DEPLOYER_PRIVATE_KEY") as `0x${string}`;

/** Stable identifiers for the four agents. Keys are read per-agent so one can run alone. */
export const AGENT_IDS = ["comps", "income", "cost", "macro"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

const ENV_KEY_BY_AGENT: Record<AgentId, string> = {
  comps: "AGENT_COMPS",
  income: "AGENT_INCOME",
  cost: "AGENT_COST",
  macro: "AGENT_MACRO",
};

export function agentKey(id: AgentId): `0x${string}` {
  return requireEnv(`${ENV_KEY_BY_AGENT[id]}_PRIVATE_KEY`) as `0x${string}`;
}

export function agentAddress(id: AgentId): `0x${string}` {
  return requireEnv(`${ENV_KEY_BY_AGENT[id]}_ADDRESS`) as `0x${string}`;
}

export const DB_PATH = process.env.SWARMNAV_DB ?? join(HERE, "..", "data", "swarmnav.db");
/**
 * Port the API listens on.
 *
 * `SWARMNAV_API_PORT` first so an operator can pin it deliberately, then `PORT` because
 * every host — Railway, Render, Fly, Heroku — assigns one that way and a service that
 * ignores it never becomes reachable, then the local default.
 */
export const API_PORT = Number(process.env.SWARMNAV_API_PORT ?? process.env.PORT ?? 8787);

/**
 * Public base URL, when this service is hosted behind one.
 *
 * Only used to describe the API in its own OpenAPI document. A spec served from a public
 * host that tells an integrator to call localhost is worse than no spec.
 */
export const PUBLIC_URL = process.env.SWARMNAV_PUBLIC_URL ?? null;


/**
 * The on-chain id for an asset handle.
 *
 * Falls back to the legacy single-asset field when the manifest predates multi-asset, so
 * an older deployment keeps working rather than failing on a missing key.
 */
export function assetIdFor(key: string): `0x${string}` {
  const d = loadDeployment();
  const entry = d.assets?.[key];
  if (entry) return entry.assetId;
  if (key === "austin" || !d.assets) return d.assetId;
  throw new Error(
    `asset "${key}" is not in the deployment manifest for chain ${CHAIN_ID}. ` +
      `Known: ${Object.keys(d.assets ?? {}).join(", ") || "(legacy single-asset manifest)"}`,
  );
}

/** Asset handles this deployment actually knows about. */
export function deployedAssetKeys(): string[] {
  const d = loadDeployment();
  return d.assets ? Object.keys(d.assets) : ["austin"];
}
