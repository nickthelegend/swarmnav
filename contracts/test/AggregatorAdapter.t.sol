// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {AggregatorV3Interface, SwarmNAVAggregatorV3} from "../src/adapters/SwarmNAVAggregatorV3.sol";

/// @notice A consumer written against Chainlink and never modified.
/// @dev The point of the adapter is that this contract compiles and works unchanged. It
///      knows nothing about SwarmNAV, assets, rounds, disputes, or agents.
contract UnmodifiedChainlinkConsumer {
    AggregatorV3Interface public immutable feed;

    constructor(AggregatorV3Interface feed_) {
        feed = feed_;
    }

    /// @dev Deliberately reads `decimals()` rather than assuming 8, which is the correct
    ///      way to consume any aggregator and the thing most integrations get wrong.
    function collateralValue(uint256 units) external view returns (uint256) {
        (, int256 answer,,,) = feed.latestRoundData();
        require(answer > 0, "bad price");
        return (units * uint256(answer)) / (10 ** feed.decimals());
    }
}

contract AggregatorAdapterTest is Base {
    SwarmNAVAggregatorV3 internal adapter;
    UnmodifiedChainlinkConsumer internal consumer;

    function setUp() public override {
        super.setUp();
        adapter = new SwarmNAVAggregatorV3(IPriceFeed(address(feed)), ASSET, "SwarmNAV Austin Office / USD");
        consumer = new UnmodifiedChainlinkConsumer(AggregatorV3Interface(address(adapter)));
    }

    function _postOnePrice(uint256 price) internal returns (uint256 roundId) {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256[] memory prices = new uint256[](3);
        for (uint256 i; i < 3; ++i) prices[i] = price;
        roundId = _runRound(agents, prices);
        // Past the dispute window (maxAge/8) but well inside the staleness bound, which is
        // the only interval in which a price is actually servable.
        vm.warp(block.timestamp + MAX_AGE / 8 + 1);
    }

    // -------------------------------------------------------------------------
    // Interface conformance
    // -------------------------------------------------------------------------

    function test_ExposesTheChainlinkSurfaceExactly() public view {
        assertEq(adapter.description(), "SwarmNAV Austin Office / USD");
        assertEq(adapter.version(), 1);
        assertEq(adapter.decimals(), 18, "SwarmNAV is 18dp, not Chainlink's usual 8");
    }

    function test_LatestRoundDataMatchesTheFeed() public {
        uint256 roundId = _postOnePrice(BASE_PRICE);

        (uint80 rid, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound) =
            adapter.latestRoundData();

        (uint256 feedPrice, uint256 feedRound, uint64 feedTs) = feed.latestPrice(ASSET);

        assertEq(uint256(rid), roundId, "round id");
        assertEq(uint256(answer), feedPrice, "answer");
        assertEq(uint256(rid), feedRound, "round matches feed");
        assertEq(startedAt, uint256(feedTs), "startedAt");
        assertEq(updatedAt, uint256(feedTs), "updatedAt");
        assertEq(uint256(answeredInRound), uint256(rid), "answeredInRound");
    }

    /// @dev The whole justification for the adapter: an integration that was written for
    ///      Chainlink, and is not recompiled, reads a SwarmNAV price correctly.
    function test_AnUnmodifiedChainlinkConsumerReadsTheCorrectValue() public {
        _postOnePrice(BASE_PRICE);

        uint256 value = consumer.collateralValue(10);
        assertEq(value, (10 * BASE_PRICE) / 1e18, "consumer priced the position");
    }

    // -------------------------------------------------------------------------
    // Refusals — the adapter must never soften the feed's safety behaviour
    // -------------------------------------------------------------------------

    function test_RevertsWhenNoPriceHasEverBeenPosted() public {
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        adapter.latestRoundData();
    }

    /// @dev A price inside its dispute window is not yet consumable. Serving it would let a
    ///      lending market act on a number that can still be struck from the feed.
    function test_RevertsWhileTheNewestPriceIsStillProvisional() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256[] memory prices = new uint256[](3);
        for (uint256 i; i < 3; ++i) prices[i] = BASE_PRICE;
        _runRound(agents, prices);

        // No warp: still inside the dispute window.
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        adapter.latestRoundData();
    }

    function test_RevertsWhileThePriceIsUnderDispute() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256[] memory prices = new uint256[](3);
        for (uint256 i; i < 3; ++i) prices[i] = BASE_PRICE;
        uint256 roundId = _runRound(agents, prices);

        address challenger = makeAddr("challenger");
        vm.deal(challenger, DISPUTE_BOND);
        vm.prank(challenger);
        feed.dispute{value: DISPUTE_BOND}(ASSET, roundId);

        vm.warp(block.timestamp + MAX_AGE / 8 + 1);

        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        adapter.latestRoundData();
    }

    /// @dev Zero would be catastrophic here: a lending market that reads a collateral value
    ///      of zero liquidates every position it holds. Reverting makes the consumer's own
    ///      error path run instead.
    function test_ARevertNeverDegradesIntoAZeroAnswer() public {
        vm.expectRevert();
        consumer.collateralValue(10);
    }

    // -------------------------------------------------------------------------
    // Historical rounds
    // -------------------------------------------------------------------------

    function test_GetRoundDataReturnsAMaturedHistoricalRound() public {
        uint256 first = _postOnePrice(BASE_PRICE);
        _postOnePrice((BASE_PRICE * 105) / 100);

        (uint80 rid, int256 answer,, uint256 updatedAt,) = adapter.getRoundData(uint80(first));
        assertEq(uint256(rid), first, "asked for the first round, got it");
        assertEq(uint256(answer), BASE_PRICE, "historical answer");
        assertGt(updatedAt, 0, "timestamped");
    }

    function test_GetRoundDataRefusesAVoidedRound() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256[] memory prices = new uint256[](3);
        for (uint256 i; i < 3; ++i) prices[i] = BASE_PRICE;
        uint256 roundId = _runRound(agents, prices);

        address challenger = makeAddr("challenger");
        vm.deal(challenger, DISPUTE_BOND);
        vm.prank(challenger);
        feed.dispute{value: DISPUTE_BOND}(ASSET, roundId);

        vm.prank(owner);
        feed.resolveDispute(ASSET, roundId, true); // upheld — the price is struck

        vm.warp(block.timestamp + MAX_AGE / 8 + 1);

        vm.expectRevert(abi.encodeWithSelector(SwarmNAVAggregatorV3.RoundNotServable.selector, roundId));
        adapter.getRoundData(uint80(roundId));
    }

    function test_GetRoundDataRefusesARoundStillInsideItsDisputeWindow() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256[] memory prices = new uint256[](3);
        for (uint256 i; i < 3; ++i) prices[i] = BASE_PRICE;
        uint256 roundId = _runRound(agents, prices);

        vm.expectRevert(abi.encodeWithSelector(SwarmNAVAggregatorV3.RoundNotServable.selector, roundId));
        adapter.getRoundData(uint80(roundId));
    }

    function test_GetRoundDataRevertsOnAnUnknownRound() public {
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.UnknownRound.selector, ASSET, uint256(9999)));
        adapter.getRoundData(9999);
    }

    // -------------------------------------------------------------------------
    // Isolation
    // -------------------------------------------------------------------------

    /// @dev One adapter per asset is the whole design; an adapter must never leak another
    ///      asset's price, which is what makes the no-argument interface safe.
    function test_AnAdapterOnlyEverServesItsOwnAsset() public {
        bytes32 other = keccak256("SWARMNAV:RE:OTHER-ASSET");
        vm.prank(owner);
        consensus.registerAsset(other, "Some other building", MAX_AGE, MAX_DEVIATION_BPS, OUTLIER_BPS, MIN_QUORUM);

        SwarmNAVAggregatorV3 otherAdapter =
            new SwarmNAVAggregatorV3(IPriceFeed(address(feed)), other, "Other / USD");

        _postOnePrice(BASE_PRICE);

        // This asset has a price; the other one does not, and its adapter says so.
        (, int256 answer,,,) = adapter.latestRoundData();
        assertEq(uint256(answer), BASE_PRICE);

        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, other));
        otherAdapter.latestRoundData();
    }
}
