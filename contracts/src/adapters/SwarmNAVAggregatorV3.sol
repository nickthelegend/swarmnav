// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPriceFeed} from "../interfaces/IPriceFeed.sol";

/// @notice The exact Chainlink feed interface, restated here so this repository does not
///         take a dependency on Chainlink's package to expose a compatible surface.
interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function version() external view returns (uint256);

    function getRoundData(uint80 _roundId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/**
 * @title SwarmNAVAggregatorV3
 * @notice A Chainlink `AggregatorV3Interface` view of one SwarmNAV asset.
 *
 * @dev Every DeFi protocol already written stores an `AggregatorV3Interface` and calls
 *      `latestRoundData()` with no arguments. SwarmNAV's own feed is multi-asset, so its
 *      reads take an `assetId` — which means an existing integration cannot point at it
 *      without editing and redeploying the consumer. That is not an integration; it is a
 *      rewrite.
 *
 *      This binds one asset at deployment so the resulting contract satisfies the
 *      interface exactly. An existing lending market, vault or perp changes the feed
 *      address in its config and nothing else. One adapter per asset, which is also how
 *      Chainlink itself is deployed — one contract per pair.
 *
 *      Two behaviours are deliberate and worth knowing before you integrate:
 *
 *      1. `decimals()` returns 18, not the 8 that Chainlink USD pairs conventionally use.
 *         A consumer that hardcodes 1e8 rather than reading `decimals()` will be wrong by
 *         ten orders of magnitude. Read the function.
 *
 *      2. `latestRoundData()` **reverts** when no price is safe to serve — none posted
 *         yet, the newest is inside its dispute window, under active dispute, or past its
 *         staleness bound. Chainlink aggregators revert on an unknown round too, so this
 *         matches the shape consumers already handle. It is a deliberate choice over
 *         returning zero or a stale answer: a lending market that reads zero collateral
 *         value liquidates every position it holds.
 */
contract SwarmNAVAggregatorV3 is AggregatorV3Interface {
    IPriceFeed public immutable priceFeed;
    bytes32 public immutable assetId;

    string private _description;

    /// @dev Round is unusable rather than unknown: disputed, voided, or not yet matured.
    error RoundNotServable(uint256 roundId);

    constructor(IPriceFeed priceFeed_, bytes32 assetId_, string memory description_) {
        priceFeed = priceFeed_;
        assetId = assetId_;
        _description = description_;
    }

    /// @inheritdoc AggregatorV3Interface
    function decimals() external view override returns (uint8) {
        return priceFeed.decimals();
    }

    /// @inheritdoc AggregatorV3Interface
    function description() external view override returns (string memory) {
        return _description;
    }

    /// @inheritdoc AggregatorV3Interface
    function version() external pure override returns (uint256) {
        return 1;
    }

    /**
     * @inheritdoc AggregatorV3Interface
     * @dev Reverts unless a safe price exists — see the contract notice.
     */
    function latestRoundData()
        external
        view
        override
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (uint256 price, uint256 rid, uint64 ts) = priceFeed.latestPrice(assetId);
        roundId = uint80(rid);
        answer = int256(price);
        // SwarmNAV posts a single point per round rather than opening and later closing an
        // aggregation window, so the round starts and updates at the same instant.
        startedAt = ts;
        updatedAt = ts;
        answeredInRound = uint80(rid);
    }

    /**
     * @inheritdoc AggregatorV3Interface
     * @dev A historical round that was voided by an upheld dispute, is under active
     *      dispute, or has not yet matured is refused rather than returned. Serving it
     *      would let a consumer read a price the feed itself will not stand behind.
     */
    function getRoundData(uint80 _roundId)
        external
        view
        override
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        IPriceFeed.PriceRecord memory record = priceFeed.getPriceAt(assetId, uint256(_roundId));
        if (record.voided || record.disputed || block.timestamp < record.maturesAt) {
            revert RoundNotServable(uint256(_roundId));
        }

        roundId = _roundId;
        answer = int256(record.price);
        startedAt = uint256(record.finalizedAt);
        updatedAt = uint256(record.finalizedAt);
        answeredInRound = _roundId;
    }
}
