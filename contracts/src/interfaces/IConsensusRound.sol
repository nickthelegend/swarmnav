// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IConsensusRound
/// @notice Round lifecycle for the SwarmNAV agent swarm: commit, reveal, aggregate, settle.
/// @dev Submissions are commit-reveal rather than plain writes. With plain writes the last
///      agent in a round can read everyone else's price on-chain and copy or snipe the median,
///      which destroys the independence the whole median argument rests on.
interface IConsensusRound {
    enum RoundState {
        None,       // never opened
        Committing, // accepting commitments
        Revealing,  // accepting reveals
        Finalized,  // aggregated, price posted
        Failed      // closed without quorum, no price posted
    }

    /// @param price      Revealed valuation, 18 decimals USD. Zero until revealed.
    /// @param weight     Consensus weight snapshotted at reveal time.
    /// @param commitment keccak256(price, salt, agent, roundId).
    /// @param sourceHash Hash of the agent's source data + reasoning (edge case 3.7).
    /// @param revealed   True once the commitment was opened.
    /// @param slashed    True if this submission was ruled an outlier.
    struct Submission {
        uint256 price;
        uint256 weight;
        bytes32 commitment;
        bytes32 sourceHash;
        bool revealed;
        bool slashed;
    }

    /// @param assetId       Asset being valued.
    /// @param commitDeadline End of the commit phase.
    /// @param revealDeadline End of the reveal phase.
    /// @param rawMedian     Stake-weighted median of revealed prices, before the deviation cap.
    /// @param finalPrice    Price actually posted, after the deviation cap.
    /// @param capped        True if the deviation cap bound and moved the price.
    /// @param totalWeight   Sum of revealed weights.
    /// @param rewardPool    Slashed BOT redistributed to accurate agents this round.
    struct Round {
        bytes32 assetId;
        RoundState state;
        uint64 openedAt;
        uint64 commitDeadline;
        uint64 revealDeadline;
        uint256 rawMedian;
        uint256 finalPrice;
        bool capped;
        uint256 totalWeight;
        uint256 rewardPool;
        address[] committed;
        address[] revealed;
    }

    event RoundOpened(
        uint256 indexed roundId, bytes32 indexed assetId, uint64 commitDeadline, uint64 revealDeadline
    );
    event Committed(uint256 indexed roundId, address indexed agent, bytes32 commitment);
    event Revealed(
        uint256 indexed roundId, address indexed agent, uint256 price, uint256 weight, bytes32 sourceHash
    );
    event RoundFinalized(
        uint256 indexed roundId,
        bytes32 indexed assetId,
        uint256 rawMedian,
        uint256 finalPrice,
        uint256 revealCount,
        uint256 totalWeight
    );
    event RoundFailed(uint256 indexed roundId, bytes32 indexed assetId, uint256 revealCount, string reason);
    event DeviationCapApplied(uint256 indexed roundId, uint256 rawMedian, uint256 cappedTo, uint256 previous);
    event OutlierSlashed(
        uint256 indexed roundId, address indexed agent, uint256 price, uint256 deviationBps, uint256 slashed
    );
    event NoRevealPenalty(uint256 indexed roundId, address indexed agent, uint256 slashed);

    function openRound(bytes32 assetId) external returns (uint256 roundId);
    function commit(uint256 roundId, bytes32 commitment) external;
    function reveal(uint256 roundId, uint256 price, bytes32 salt, bytes32 sourceHash) external;
    function finalize(uint256 roundId) external;

    /// @notice Helper so agents and the frontend derive commitments identically.
    function commitmentHash(uint256 roundId, address agent, uint256 price, bytes32 salt)
        external
        pure
        returns (bytes32);

    function getRound(uint256 roundId) external view returns (Round memory);
    function getSubmission(uint256 roundId, address agent) external view returns (Submission memory);
    function roundState(uint256 roundId) external view returns (RoundState);
    function currentRoundOf(bytes32 assetId) external view returns (uint256);
    function roundCount() external view returns (uint256);
}
