// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IAgentRegistry
/// @notice Identity, stake and reputation for the SwarmNAV valuation agent set.
/// @dev Stake is denominated in $SWARM, an ERC-20 issued by this system and redeemable for
///      native BOT at a fixed rate. Bonding in a token rather than the gas asset means a
///      mainnet launch needs gas and nothing else, instead of four real bonds up front. What
///      makes the bond real rather than theatrical is the redeemer's BOT balance — see
///      SwarmToken and SwarmRedeemer, which state that argument and its limits in full.
interface IAgentRegistry {
    /// @param operator      Address that signs submissions for this agent.
    /// @param stake         $SWARM currently bonded (slashable).
    /// @param reputation    Accuracy score in basis points, [repFloor, REP_MAX].
    /// @param registeredAt  Registration timestamp.
    /// @param unbondingAt   Timestamp at which a withdrawal becomes claimable; 0 if not unbonding.
    /// @param roundsSeen    Rounds this agent was eligible for.
    /// @param roundsAccurate Rounds this agent revealed within the outlier threshold.
    /// @param roundsSlashed Rounds this agent was slashed in.
    /// @param active        False once deactivated or fully unbonded.
    /// @param metadataURI   Off-chain pointer describing the agent's methodology.
    struct Agent {
        address operator;
        uint256 stake;
        uint64 reputation;
        uint64 registeredAt;
        uint64 unbondingAt;
        uint32 roundsSeen;
        uint32 roundsAccurate;
        uint32 roundsSlashed;
        bool active;
        string metadataURI;
    }

    event AgentRegistered(address indexed agent, uint256 stake, uint64 reputation, string metadataURI);
    event StakeAdded(address indexed agent, uint256 amount, uint256 newStake);
    event UnbondRequested(address indexed agent, uint64 claimableAt);
    event UnbondCancelled(address indexed agent);
    event Withdrawn(address indexed agent, uint256 amount);
    event AgentSlashed(address indexed agent, uint256 amount, uint256 remainingStake, string reason);
    event AgentRewarded(address indexed agent, uint256 amount, uint256 newStake);
    event ReputationUpdated(address indexed agent, uint64 oldReputation, uint64 newReputation);
    event AgentDeactivated(address indexed agent);
    /// @dev Emitted when an agent ejected by a slash re-bonds above the minimum and rejoins
    ///      the active set. Reputation is carried over unchanged, not reset.
    event AgentReactivated(address indexed agent, uint256 stake, uint64 reputation);
    event ConsensusUpdated(address indexed previous, address indexed current);

    // --- lifecycle -----------------------------------------------------------

    /// @dev Requires an ERC-20 allowance to the registry for `amount`.
    function register(string calldata metadataURI, uint256 amount) external;

    /// @dev Requires an ERC-20 allowance to the registry for `amount`.
    function addStake(uint256 amount) external;
    function requestUnbond() external;
    function cancelUnbond() external;
    function withdraw() external;

    // --- consensus hooks (restricted to the ConsensusRound contract) ---------

    /// @notice Move `amount` out of an agent's stake into the internal slash pool.
    /// @dev No token transfer occurs; slashed $SWARM stays in this contract and changes bucket.
    /// @return slashed Amount actually removed (capped at the agent's remaining stake).
    function slash(address agent, uint256 amount, string calldata reason)
        external
        returns (uint256 slashed);

    /// @notice Move `amount` from the slash pool into an agent's stake, as a round reward.
    /// @dev Rewards compound into stake, so accurate agents gain weight over time.
    function creditFromPool(address agent, uint256 amount) external;

    /// @notice Record round outcome and move the agent's reputation accordingly.
    /// @param accurate True if the agent revealed inside the outlier threshold.
    /// @param participated False if the agent was eligible but never submitted.
    function recordRound(address agent, bool accurate, bool participated) external;

    // --- views ---------------------------------------------------------------

    /// @notice Consensus weight = stake * reputation / REP_MAX.
    /// @dev Linear in stake, so splitting one stake across N identities yields the same
    ///      total weight (Sybil-neutral), while each new identity must re-earn reputation
    ///      from the bootstrap floor (Sybil-negative in practice).
    function weightOf(address agent) external view returns (uint256);

    function getAgent(address agent) external view returns (Agent memory);
    function isActive(address agent) external view returns (bool);
    function activeAgents() external view returns (address[] memory);
    function activeAgentCount() external view returns (uint256);
    function minStake() external view returns (uint256);
    function totalStaked() external view returns (uint256);
    function slashPool() external view returns (uint256);
}
