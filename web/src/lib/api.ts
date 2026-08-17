/**
 * Client for the provenance API.
 *
 * This serves only what cannot live on chain: the reasoning document behind each
 * submission, plus the deployment manifest. Every consensus number in the UI is read
 * from the contracts directly (see useSwarm.ts), so a dishonest API cannot change what
 * the dashboard reports as the price.
 */
import type {Address, Hex} from "viem";

const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:8787";

export interface AssetSummary {
  key: string;
  assetId: Hex;
  description: string;
  name: string | null;
  assetClass: string | null;
  sharesOutstanding: number | null;
  aggregator?: Address;
  /** False when the chain knows the asset but the agent layer has no dossier for it. */
  priceable: boolean;
}

export interface Deployment {
  assets?: Record<string, {assetId: Hex; description: string; aggregator?: Address}>;
  chainId: number;
  deployer: Address;
  priceFeed: Address;
  agentRegistry: Address;
  consensusRound: Address;
  rwaShareToken: Address;
  usdx: Address;
  collateralVault: Address;
  aggregatorV3?: Address;
  assetId: Hex;
  assetDescription: string;
  minStake: number;
  commitWindow: number;
  revealWindow: number;
  disputeWindow: number;
  minQuorum: number;
  maxDeviationBps: number;
  outlierThresholdBps: number;
  agentAddresses: Record<string, Address>;
  explorer: string;
  symbol: string;
  /** The bond asset. Distinct from `symbol`, which is the gas asset. */
  stakeSymbol: string;
  swarmToken?: Address;
  swarmRedeemer?: Address;
}

export interface Methodology {
  id: string;
  name: string;
  discipline: string;
  metadataURI: string;
  usesLiveMarketData: boolean;
}

export interface AssetInfo {
  property: Record<string, unknown> & {
    name: string;
    assetClass: string;
    location: string;
    physical: {rentableSqft: number; yearBuilt: number; siteAcres: number};
    lease: {occupancyPct: number; tenantCount: number; weightedAvgLeaseTermYears: number};
    financials: {netOperatingIncomeUsd: number};
    market: {submarketVacancyPct: number; note: string};
  };
  comparableSales: {address: string; sqft: number; pricePerSqft: number; soldDate: string}[];
  sharesOutstanding: number;
  methodologies: Methodology[];
}

export interface Provenance {
  sourceHash: Hex;
  recomputedHash: Hex;
  /** True when the stored document really is the one the agent hashed on chain. */
  verified: boolean;
  roundId: number;
  agentId: string;
  agentAddress: Address;
  methodology: string;
  model: string;
  transport: string;
  priceWei: string;
  priceUsd: number;
  reasoning: string;
  payload: {
    output?: {keyAssumptions?: string[]; confidence?: string; reasoning?: string};
    rawPrompt?: string;
    [k: string]: unknown;
  };
  commitTx?: Hex;
  revealTx?: Hex;
  createdAt: string;
}

export interface KeeperState {
  running: boolean;
  startedAt: string | null;
  intervalSeconds: number;
  nextAsset: string | null;
  assets: string[];
  roundsCompleted: number;
  roundsFailed: number;
  consecutiveFailures: number;
  nextRunAt: number | null;
  lastError: string | null;
  lastRunId: string | null;
  stopping: boolean;
}

export interface Health {
  keeper?: KeeperState;
  symbol: string;
  rpc: string;
  canRunRounds: boolean;
  ok: boolean;
  chainId: number;
  network: string;
  explorer: string;
  deployed: boolean;
  inferenceTransports: string[];
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {error?: string};
    throw new Error(body.error ?? `${path} returned ${res.status}`);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => get<Health>("/api/health"),
  deployment: () => get<Deployment>("/api/deployment"),
  asset: (key?: string) => get<AssetInfo>(key ? `/api/asset?id=${encodeURIComponent(key)}` : "/api/asset"),
  assets: () => get<AssetSummary[]>("/api/assets"),
  provenance: (hash: string) => get<Provenance>(`/api/provenance?hash=${hash}`),
};

export const API_BASE = BASE;

/** Starts the keeper. The feed maintains itself from here until it is stopped. */
export async function startKeeper(intervalSeconds: number): Promise<KeeperState> {
  const res = await fetch(`${BASE}/api/keeper/start`, {
    method: "POST",
    headers: {"content-type": "application/json"},
    body: JSON.stringify({intervalSeconds}),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as KeeperState;
}

export async function stopKeeper(): Promise<KeeperState> {
  const res = await fetch(`${BASE}/api/keeper/stop`, {method: "POST"});
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as KeeperState;
}
