/**
 * The slice of the SwarmNAV ABI the dashboard uses.
 *
 * Written as human-readable signatures rather than pasted JSON so the shapes stay
 * legible next to the UI that consumes them. Anything that touches money is a read;
 * the only writes the dashboard can make are opening a round, finalizing one, and
 * bonding a dispute — all of which are permissionless by design.
 */
import {parseAbi} from "viem";

export const priceFeedAbi = parseAbi([
  "function latestPrice(bytes32 assetId) view returns (uint256 price, uint256 roundId, uint64 updatedAt)",
  "function latestPriceUnsafe(bytes32 assetId) view returns ((uint256 price, uint256 roundId, uint64 finalizedAt, uint64 maturesAt, bool disputed, bool voided))",
  "function recentHistory(bytes32 assetId, uint256 count) view returns ((uint256 price, uint256 roundId, uint64 finalizedAt, uint64 maturesAt, bool disputed, bool voided)[])",
  "function assetInfo(bytes32 assetId) view returns ((bool registered, string description, uint64 maxAge, uint64 disputeWindow))",
  "function priceHistoryLength(bytes32 assetId) view returns (uint256)",
  "function disputeBond() view returns (uint256)",
  "function decimals() pure returns (uint8)",
  "function dispute(bytes32 assetId, uint256 roundId) payable",
]);

export const consensusRoundAbi = parseAbi([
  "function roundCount() view returns (uint256)",
  "function currentRoundOf(bytes32 assetId) view returns (uint256)",
  "function roundState(uint256 roundId) view returns (uint8)",
  "function isFinalizable(uint256 roundId) view returns (bool)",
  "function getRound(uint256 roundId) view returns ((bytes32 assetId, uint8 state, uint64 openedAt, uint64 commitDeadline, uint64 revealDeadline, uint256 rawMedian, uint256 finalPrice, bool capped, uint256 totalWeight, uint256 rewardPool, address[] committed, address[] revealed))",
  "function getSubmission(uint256 roundId, address agent) view returns ((uint256 price, uint256 weight, bytes32 commitment, bytes32 sourceHash, bool revealed, bool slashed))",
  "function assetConfig(bytes32 assetId) view returns (bool registered, uint32 maxDeviationBps, uint32 outlierThresholdBps, uint32 minQuorum)",
  "function commitWindow() view returns (uint64)",
  "function revealWindow() view returns (uint64)",
  "function openRound(bytes32 assetId) returns (uint256)",
  "function finalize(uint256 roundId)",
]);

export const agentRegistryAbi = parseAbi([
  "function activeAgents() view returns (address[])",
  "function allAgents() view returns (address[])",
  "function getAgent(address agent) view returns ((address operator, uint256 stake, uint64 reputation, uint64 registeredAt, uint64 unbondingAt, uint32 roundsSeen, uint32 roundsAccurate, uint32 roundsSlashed, bool active, string metadataURI))",
  "function weightOf(address agent) view returns (uint256)",
  "function minStake() view returns (uint256)",
  "function totalStaked() view returns (uint256)",
  "function slashPool() view returns (uint256)",
  "function REP_MAX() view returns (uint64)",
]);

export const vaultAbi = parseAbi([
  "function positions(address user) view returns (uint256 collateral, uint256 debt)",
  "function ltvBpsOf(address user) view returns (uint256)",
  "function isLiquidatable(address user) view returns (bool)",
  "function collateralValueOf(address user) view returns (uint256)",
  "function availableToBorrow(address user) view returns (uint256)",
  "function collateralPrice() view returns (uint256 price, uint256 roundId, uint64 updatedAt)",
  "function maxLtvBps() view returns (uint256)",
  "function liquidationThresholdBps() view returns (uint256)",
  "function totalCollateral() view returns (uint256)",
  "function totalDebt() view returns (uint256)",
]);

/** Mirrors IConsensusRound.RoundState. */
export const ROUND_STATE = ["None", "Committing", "Revealing", "Finalized", "Failed"] as const;
export type RoundStateName = (typeof ROUND_STATE)[number];

/**
 * The bond economy: what $SWARM exists and what stands behind it.
 *
 * `backingBps` is the number that decides whether slashing deters anything, so the
 * dashboard reads it from the chain rather than repeating a claim about it.
 */
export const swarmTokenAbi = [
  {type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "cap", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
] as const;

export const swarmRedeemerAbi = [
  {type: "function", name: "backingBps", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "rateWeiPerToken", stateMutability: "view", inputs: [], outputs: [{type: "uint256"}]},
  {type: "function", name: "backingLocked", stateMutability: "view", inputs: [], outputs: [{type: "bool"}]},
] as const;
