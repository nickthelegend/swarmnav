// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title WeightedMedian
/// @notice Stake-weighted median over agent submissions.
/// @dev The median is the single most important choice in SwarmNAV's aggregation.
///      A mean is a linear function of its inputs, so one agent reporting an absurd number
///      drags the result in proportion to how absurd it is: three honest agents at $2.0M and
///      one hallucinating agent at $20M average to $6.5M. A median is a rank statistic, so
///      the same bad submission only shifts the answer by one rank position, to $2.0M.
///      That is what makes a single hallucinating or malicious agent a non-event
///      (edge cases 3.1 and 3.2) rather than an incident.
library WeightedMedian {
    /// @notice Weighted median of `prices`, where `weights[i]` is the consensus weight of `prices[i]`.
    /// @dev Both arrays are sorted in place, so the caller must not rely on their prior order.
    ///      Returns the smallest price whose cumulative weight reaches half the total. When the
    ///      split lands exactly on half, the two straddling prices are averaged so the result is
    ///      symmetric rather than biased toward the low side.
    ///      If every weight is zero the function degrades to an unweighted median rather than
    ///      reverting, so a round can never be bricked by a fully unweighted agent set.
    /// @param prices Submitted valuations. Must be non-empty and the same length as `weights`.
    /// @param weights Consensus weight per submission.
    function compute(uint256[] memory prices, uint256[] memory weights) internal pure returns (uint256) {
        uint256 n = prices.length;
        require(n > 0, "WeightedMedian: empty");
        require(n == weights.length, "WeightedMedian: length mismatch");

        if (n == 1) return prices[0];

        _sortByPrice(prices, weights);

        uint256 total;
        for (uint256 i; i < n; ++i) {
            total += weights[i];
        }

        if (total == 0) return _unweightedMedian(prices);

        uint256 cumulative;
        for (uint256 i; i < n; ++i) {
            cumulative += weights[i];

            // Strictly past the halfway mark: this price is the median.
            if (cumulative * 2 > total) return prices[i];

            // Exactly on the halfway mark: average with the next distinct price.
            // `i + 1` is always in bounds here, because cumulative == total only when
            // i == n - 1, which would require total == 0 and is excluded above.
            if (cumulative * 2 == total) return (prices[i] + prices[i + 1]) / 2;
        }

        // Unreachable: cumulative reaches `total` by the final iteration.
        return prices[n - 1];
    }

    /// @notice Absolute deviation of `price` from `refPrice`, in basis points.
    /// @dev Used to decide whether a submission is an outlier worth slashing.
    function deviationBps(uint256 price, uint256 refPrice) internal pure returns (uint256) {
        if (refPrice == 0) return 0;
        uint256 diff = price > refPrice ? price - refPrice : refPrice - price;
        return (diff * 10_000) / refPrice;
    }

    /// @dev Insertion sort. O(n^2), but the active agent set is capped at 64, and insertion
    ///      sort beats quicksort on small, mostly-clustered inputs with far less code to audit.
    function _sortByPrice(uint256[] memory prices, uint256[] memory weights) private pure {
        uint256 n = prices.length;
        for (uint256 i = 1; i < n; ++i) {
            uint256 price = prices[i];
            uint256 weight = weights[i];
            uint256 j = i;
            while (j > 0 && prices[j - 1] > price) {
                prices[j] = prices[j - 1];
                weights[j] = weights[j - 1];
                unchecked {
                    --j;
                }
            }
            prices[j] = price;
            weights[j] = weight;
        }
    }

    /// @dev Assumes `prices` is already sorted ascending.
    function _unweightedMedian(uint256[] memory prices) private pure returns (uint256) {
        uint256 n = prices.length;
        uint256 mid = n / 2;
        if (n % 2 == 1) return prices[mid];
        return (prices[mid - 1] + prices[mid]) / 2;
    }
}
