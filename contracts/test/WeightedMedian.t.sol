// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {WeightedMedian} from "../src/libraries/WeightedMedian.sol";

/// @dev Thin external wrapper so the internal library can be fuzzed directly.
contract MedianHarness {
    function compute(uint256[] memory prices, uint256[] memory weights) external pure returns (uint256) {
        return WeightedMedian.compute(prices, weights);
    }

    function deviationBps(uint256 price, uint256 refPrice) external pure returns (uint256) {
        return WeightedMedian.deviationBps(price, refPrice);
    }
}

contract WeightedMedianTest is Test {
    MedianHarness internal h;

    function setUp() public {
        h = new MedianHarness();
    }

    function _arr(uint256[1] memory xs) internal pure returns (uint256[] memory o) {
        o = new uint256[](1);
        o[0] = xs[0];
    }

    function _arr3(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory o) {
        o = new uint256[](3);
        (o[0], o[1], o[2]) = (a, b, c);
    }

    function _arr4(uint256 a, uint256 b, uint256 c, uint256 d) internal pure returns (uint256[] memory o) {
        o = new uint256[](4);
        (o[0], o[1], o[2], o[3]) = (a, b, c, d);
    }

    function _equalWeights(uint256 n, uint256 w) internal pure returns (uint256[] memory o) {
        o = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            o[i] = w;
        }
    }

    // -------------------------------------------------------------------------

    function test_SingleSubmission() public view {
        uint256[] memory p = new uint256[](1);
        p[0] = 42e18;
        assertEq(h.compute(p, _equalWeights(1, 1e18)), 42e18);
    }

    function test_OddCountEqualWeightsIsTheMiddleValue() public view {
        assertEq(h.compute(_arr3(3e18, 1e18, 2e18), _equalWeights(3, 1e18)), 2e18);
    }

    function test_EvenCountEqualWeightsAveragesTheMiddlePair() public view {
        assertEq(h.compute(_arr4(1e18, 2e18, 3e18, 4e18), _equalWeights(4, 1e18)), 2.5e18);
    }

    function test_InputOrderDoesNotMatter() public view {
        uint256 a = h.compute(_arr4(4e18, 1e18, 3e18, 2e18), _equalWeights(4, 1e18));
        uint256 b = h.compute(_arr4(1e18, 2e18, 3e18, 4e18), _equalWeights(4, 1e18));
        assertEq(a, b, "median must be order independent");
    }

    /// @dev The property the whole design leans on: an extreme value shifts the answer by one
    ///      rank position, not proportionally to how extreme it is.
    function test_ExtremeOutlierBarelyMovesTheResult() public view {
        uint256 clean = h.compute(_arr3(100e18, 101e18, 102e18), _equalWeights(3, 1e18));
        uint256 poisoned = h.compute(_arr4(100e18, 101e18, 102e18, 10_000_000e18), _equalWeights(4, 1e18));

        assertEq(clean, 101e18);
        assertEq(poisoned, 101.5e18, "a 100,000x outlier moved the median by 0.5%");
    }

    /// @dev Weight actually decides the outcome, not just submission count.
    function test_HeavilyWeightedSubmissionCarriesTheMedian() public view {
        uint256[] memory prices = _arr3(1e18, 2e18, 100e18);
        uint256[] memory weights = _arr3(1, 1, 1_000_000);
        assertEq(h.compute(prices, weights), 100e18, "the dominant stake sets the median");
    }

    function test_ZeroWeightSubmissionsAreIgnoredInFavourOfWeightedOnes() public view {
        uint256[] memory prices = _arr3(1e18, 5e18, 9e18);
        uint256[] memory weights = _arr3(0, 1e18, 0);
        assertEq(h.compute(prices, weights), 5e18, "only the weighted submission counts");
    }

    /// @dev Degrades to an unweighted median instead of reverting, so a fully unweighted agent
    ///      set can never brick a round.
    function test_AllZeroWeightsFallsBackToUnweightedMedian() public view {
        assertEq(h.compute(_arr3(1e18, 2e18, 3e18), _equalWeights(3, 0)), 2e18);
    }

    function test_RevertsOnEmptyInput() public {
        vm.expectRevert(bytes("WeightedMedian: empty"));
        h.compute(new uint256[](0), new uint256[](0));
    }

    function test_RevertsOnLengthMismatch() public {
        vm.expectRevert(bytes("WeightedMedian: length mismatch"));
        h.compute(_arr3(1, 2, 3), _equalWeights(2, 1));
    }

    // -------------------------------------------------------------------------
    // Deviation
    // -------------------------------------------------------------------------

    function test_DeviationIsSymmetric() public view {
        assertEq(h.deviationBps(110e18, 100e18), 1_000);
        assertEq(h.deviationBps(90e18, 100e18), 1_000);
    }

    function test_DeviationFromZeroReferenceIsZero() public view {
        assertEq(h.deviationBps(5e18, 0), 0, "no reference means no judgement");
    }

    // -------------------------------------------------------------------------
    // Fuzz
    // -------------------------------------------------------------------------

    /// @dev The median must always land inside the range of what was actually submitted.
    ///      A result outside that range would mean the oracle invented a number.
    function testFuzz_ResultIsAlwaysWithinTheSubmittedRange(uint128[5] memory raw, uint96[5] memory w)
        public
        view
    {
        uint256[] memory prices = new uint256[](5);
        uint256[] memory weights = new uint256[](5);

        uint256 min = type(uint256).max;
        uint256 max;
        for (uint256 i; i < 5; ++i) {
            prices[i] = uint256(raw[i]) + 1; // prices are non-zero by contract
            weights[i] = uint256(w[i]);
            if (prices[i] < min) min = prices[i];
            if (prices[i] > max) max = prices[i];
        }

        uint256 result = h.compute(prices, weights);
        assertGe(result, min, "median below every submission");
        assertLe(result, max, "median above every submission");
    }

    /// @dev Adding weight to the highest submission can only move the median up, never down.
    function testFuzz_MedianIsMonotonicInWeight(uint96 extraWeight) public view {
        uint256[] memory prices = _arr3(10e18, 20e18, 30e18);

        uint256[] memory base = _arr3(1e18, 1e18, 1e18);
        uint256 before = h.compute(prices, base);

        uint256[] memory boosted = _arr3(1e18, 1e18, uint256(extraWeight) + 1e18);
        // `compute` sorts in place, so rebuild the price array.
        uint256 after_ = h.compute(_arr3(10e18, 20e18, 30e18), boosted);

        assertGe(after_, before, "weighting the top submission cannot lower the median");
    }

    /// @dev A majority of identical honest submissions must always win, regardless of how
    ///      extreme the minority's numbers are. This is the anti-manipulation invariant.
    function testFuzz_HonestMajorityAlwaysDeterminesTheMedian(uint128 attackerPrice) public view {
        uint256 honest = 2_000_000e18;
        uint256[] memory prices = _arr4(honest, honest, honest, uint256(attackerPrice) + 1);
        uint256[] memory weights = _equalWeights(4, 1e18);

        assertEq(h.compute(prices, weights), honest, "three identical honest votes always hold");
    }
}
