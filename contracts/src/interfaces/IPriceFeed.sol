// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IPriceFeed
/// @notice The public read surface of SwarmNAV. This is the only interface a
///         downstream protocol (lending market, RWA attestation bridge, treasury
///         dashboard) needs to integrate against.
/// @dev Prices carry 18 decimals and are quoted in USD.
interface IPriceFeed {
    /// @param price       Consensus price, 18 decimals, USD.
    /// @param roundId     ConsensusRound id that produced this price.
    /// @param finalizedAt Timestamp the round was finalized.
    /// @param maturesAt   Timestamp the price leaves the dispute window and becomes safe to consume.
    /// @param disputed    True while an unresolved dispute is open against this price.
    /// @param voided      True if a dispute was upheld. A voided price is never returned to a
    ///                    consumer and is skipped when anchoring the deviation cap.
    struct PriceRecord {
        uint256 price;
        uint256 roundId;
        uint64 finalizedAt;
        uint64 maturesAt;
        bool disputed;
        bool voided;
    }

    event PricePosted(
        bytes32 indexed assetId, uint256 indexed roundId, uint256 price, uint64 maturesAt
    );
    event PriceDisputed(bytes32 indexed assetId, uint256 indexed roundId, address challenger, uint256 bond);
    event DisputeResolved(bytes32 indexed assetId, uint256 indexed roundId, bool upheld, address challenger);
    event AssetRegistered(bytes32 indexed assetId, string description, uint256 maxAge);

    /// @notice Newest price that is matured past its dispute window, undisputed, unvoided
    ///         and within the asset's staleness bound.
    /// @dev This is the safe accessor and the one downstream protocols should use. If the newest
    ///      price is still inside its dispute window, this returns the previous matured price
    ///      rather than reverting, so a consumer keeps a usable value at all times. Reverts only
    ///      when no such price exists (unknown asset, or every recent price is stale/void/disputed),
    ///      because returning zero or a stale number is how oracle integrations get drained.
    function latestPrice(bytes32 assetId)
        external
        view
        returns (uint256 price, uint256 roundId, uint64 updatedAt);

    /// @notice Same data with no safety checks. For dashboards and observability, not for money.
    function latestPriceUnsafe(bytes32 assetId) external view returns (PriceRecord memory);

    /// @notice Chainlink-shaped accessor so existing integrations can drop SwarmNAV in.
    function latestRoundData(bytes32 assetId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);

    function getPriceAt(bytes32 assetId, uint256 roundId) external view returns (PriceRecord memory);
    function priceHistoryLength(bytes32 assetId) external view returns (uint256);
    function priceHistoryAt(bytes32 assetId, uint256 index) external view returns (PriceRecord memory);

    function decimals() external pure returns (uint8);
    function isAssetRegistered(bytes32 assetId) external view returns (bool);
    function assetDescription(bytes32 assetId) external view returns (string memory);
}

/// @title IPriceFeedWriter
/// @notice The write surface, callable only by the ConsensusRound contract.
interface IPriceFeedWriter {
    function registerAsset(bytes32 assetId, string calldata description, uint64 maxAge) external;

    function postPrice(bytes32 assetId, uint256 roundId, uint256 price) external;

    /// @notice Last price posted for an asset, ignoring maturity and staleness.
    /// @dev Used by ConsensusRound as the reference point for the deviation cap. Returns 0 when
    ///      the asset has no accepted price yet, including when its only price was overturned
    ///      by a dispute, so the cap correctly re-anchors instead of defending a voided number.
    function lastAcceptedPrice(bytes32 assetId) external view returns (uint256);
}
