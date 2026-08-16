// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";

/// @title AgentRegistry
/// @author SwarmNAV
/// @notice Identity, bonded stake and reputation for the SwarmNAV valuation agent set.
///
/// @dev Three design decisions carry most of the security weight here:
///
///      1. Stake is $SWARM, an ERC-20 this system issues, capped at construction and
///         redeemable for native BOT at a fixed rate. Bonding in a token rather than the gas
///         asset means launching costs gas rather than four funded bonds; the redeemer's BOT
///         balance is what stops that being a bond in name only. SwarmToken and SwarmRedeemer
///         carry the full argument, including where it stops holding.
///
///      2. Consensus weight is LINEAR in stake (`stake * reputation / REP_MAX`). This is
///         deliberate. Under a concave weight such as sqrt(stake), splitting one bond across
///         N identities would *increase* total weight, which pays for Sybil attacks. Linear
///         weighting makes splitting weight-neutral, and because every new identity restarts
///         at `repBootstrap` (~1% influence) and must earn its way back up over many rounds,
///         Sybil splitting is strictly worse than staking once. See edge cases 3.4 and 3.5.
///
///      3. Slashed $SWARM never leaves this contract. `slash` moves value from an agent's
///         stake into `slashPool`; `creditFromPool` moves it back out to accurate agents.
///         There are no token transfers on the settlement path, so there is no reentrancy
///         surface and no way for settlement to fail on a hostile receiver.
contract AgentRegistry is IAgentRegistry, Ownable, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------

    uint256 public constant BPS = 10_000;

    /// @notice Reputation ceiling, in basis points. An agent at REP_MAX has full weight.
    uint64 public constant REP_MAX = 10_000;

    /// @notice Hard cap on the active set, so finalize() iteration stays bounded.
    uint256 public constant MAX_ACTIVE_AGENTS = 64;

    // -------------------------------------------------------------------------
    // Configuration
    // -------------------------------------------------------------------------

    /// @notice The asset an agent bonds. Immutable: a registry that could switch its own
    ///         stake token mid-life could strand every posted bond in an asset nobody wants.
    IERC20 public immutable stakeToken;

    /// @notice Minimum $SWARM bond required to register.
    uint256 public minStake;

    /// @notice Delay between requesting an exit and being able to withdraw.
    /// @dev INVARIANT: must exceed the maximum round duration on ConsensusRound, otherwise an
    ///      agent could commit, see the round turning against it, and withdraw before finalize
    ///      slashes it. Enforced at deploy time and covered by
    ///      `test_CannotDodgeSlashByUnbondingMidRound`.
    uint64 public unbondingPeriod;

    /// @notice Reputation an agent starts at. Deliberately near zero: a brand new agent has
    ///         almost no influence until it has been right repeatedly (edge case 3.4).
    uint64 public repBootstrap;

    /// @notice Reputation can never decay below this, so a recovering agent is not dead forever.
    uint64 public repFloor;

    /// @notice Fraction of the remaining gap to REP_MAX closed on an accurate round.
    uint64 public repAlphaUp;

    /// @notice Fraction of reputation destroyed on an outlier round. Down fast, up slow.
    uint64 public repAlphaDown;

    /// @notice Fraction of reputation decayed when an agent was eligible but never submitted.
    uint64 public repAbsenceDecay;

    /// @notice The ConsensusRound contract, the only caller allowed to slash or move reputation.
    address public consensus;

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    mapping(address => Agent) private _agents;

    /// @notice Every address that has ever registered, for enumeration by the frontend.
    address[] private _allAgents;
    mapping(address => bool) private _everRegistered;

    /// @notice The currently active set. Iterated by ConsensusRound for absence accounting.
    address[] private _activeAgents;
    /// @dev Stored as index+1 so that zero means "not in the active set".
    mapping(address => uint256) private _activeIndex;

    /// @notice Sum of all agent stakes.
    ///         INVARIANT: `stakeToken.balanceOf(address(this)) == totalStaked + slashPool`.
    uint256 public totalStaked;

    /// @notice Slashed BOT awaiting redistribution to accurate agents.
    uint256 public slashPool;

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error NotConsensus();
    error AlreadyRegistered();
    error NotRegistered();
    error StakeBelowMinimum(uint256 provided, uint256 required);
    error ActiveSetFull();
    error NotUnbonding();
    error AlreadyUnbonding();
    error UnbondingNotComplete(uint64 claimableAt);
    error NothingToWithdraw();
    error TransferFailed();
    error InvalidReputationParams();
    error InsufficientPool(uint256 requested, uint256 available);
    error ZeroAddress();

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------

    modifier onlyConsensus() {
        if (msg.sender != consensus) revert NotConsensus();
        _;
    }

    modifier registered(address agent) {
        if (_agents[agent].registeredAt == 0) revert NotRegistered();
        _;
    }

    // -------------------------------------------------------------------------
    // Construction
    // -------------------------------------------------------------------------

    constructor(address owner_, IERC20 stakeToken_, uint256 minStake_, uint64 unbondingPeriod_)
        Ownable(owner_)
    {
        if (address(stakeToken_) == address(0)) revert ZeroAddress();
        stakeToken = stakeToken_;

        minStake = minStake_;
        unbondingPeriod = unbondingPeriod_;

        // Defaults: an agent reaches ~50% weight after ~8 accurate rounds and ~90% after ~28,
        // but loses half its weight in a single outlier round.
        repBootstrap = 100; // 1%
        repFloor = 50; // 0.5%
        repAlphaUp = 800; // close 8% of the gap to REP_MAX per accurate round
        repAlphaDown = 5_000; // halve on an outlier
        repAbsenceDecay = 1_000; // 10% decay for missing a round entirely
    }

    // -------------------------------------------------------------------------
    // Registration and stake lifecycle
    // -------------------------------------------------------------------------

    /// @inheritdoc IAgentRegistry
    function register(string calldata metadataURI, uint256 amount)
        external
        override
        nonReentrant
        whenNotPaused
    {
        Agent storage a = _agents[msg.sender];
        if (a.registeredAt != 0) revert AlreadyRegistered();
        if (amount < minStake) revert StakeBelowMinimum(amount, minStake);
        if (_activeAgents.length >= MAX_ACTIVE_AGENTS) revert ActiveSetFull();

        a.operator = msg.sender;
        a.stake = amount;
        a.reputation = repBootstrap;
        a.registeredAt = uint64(block.timestamp);
        a.active = true;
        a.metadataURI = metadataURI;

        totalStaked += amount;

        if (!_everRegistered[msg.sender]) {
            _everRegistered[msg.sender] = true;
            _allAgents.push(msg.sender);
        }
        _addActive(msg.sender);

        // State first, then the pull. A token with a transfer hook re-entering here finds the
        // registration already complete rather than half-written.
        stakeToken.safeTransferFrom(msg.sender, address(this), amount);

        emit AgentRegistered(msg.sender, amount, repBootstrap, metadataURI);
    }

    /// @inheritdoc IAgentRegistry
    /// @dev Topping up also reinstates an agent that a slash pushed below the minimum bond.
    ///      Ejection is meant to be a suspension until the agent re-bonds, not a permanent ban;
    ///      without this an agent slashed once could never participate again despite still
    ///      being registered. Reputation is deliberately NOT restored, so the agent returns
    ///      with the influence its record has earned it and nothing more.
    function addStake(uint256 amount)
        external
        override
        nonReentrant
        registered(msg.sender)
        whenNotPaused
    {
        if (amount == 0) revert NothingToWithdraw();

        Agent storage a = _agents[msg.sender];
        a.stake += amount;
        totalStaked += amount;

        if (!a.active && a.unbondingAt == 0 && a.stake >= minStake) {
            if (_activeAgents.length >= MAX_ACTIVE_AGENTS) revert ActiveSetFull();
            a.active = true;
            _addActive(msg.sender);
            emit AgentReactivated(msg.sender, a.stake, a.reputation);
        }

        stakeToken.safeTransferFrom(msg.sender, address(this), amount);

        emit StakeAdded(msg.sender, amount, a.stake);
    }

    /// @inheritdoc IAgentRegistry
    /// @dev Requesting an exit drops the agent's weight to zero immediately, so an exiting
    ///      agent cannot cast one last malicious vote on its way out.
    function requestUnbond() external override registered(msg.sender) {
        Agent storage a = _agents[msg.sender];
        if (a.unbondingAt != 0) revert AlreadyUnbonding();

        a.unbondingAt = uint64(block.timestamp) + unbondingPeriod;
        _removeActive(msg.sender);
        a.active = false;

        emit UnbondRequested(msg.sender, a.unbondingAt);
    }

    /// @inheritdoc IAgentRegistry
    function cancelUnbond() external override registered(msg.sender) whenNotPaused {
        Agent storage a = _agents[msg.sender];
        if (a.unbondingAt == 0) revert NotUnbonding();
        if (a.stake < minStake) revert StakeBelowMinimum(a.stake, minStake);
        if (_activeAgents.length >= MAX_ACTIVE_AGENTS) revert ActiveSetFull();

        a.unbondingAt = 0;
        a.active = true;
        _addActive(msg.sender);

        emit UnbondCancelled(msg.sender);
    }

    /// @inheritdoc IAgentRegistry
    /// @dev Note that `slash` still reaches an agent during unbonding. Because the unbonding
    ///      period is longer than a round, any round the agent committed to will have finalized
    ///      (and slashed it) before the stake becomes claimable.
    function withdraw() external override nonReentrant registered(msg.sender) {
        Agent storage a = _agents[msg.sender];
        if (a.unbondingAt == 0) revert NotUnbonding();
        if (block.timestamp < a.unbondingAt) revert UnbondingNotComplete(a.unbondingAt);

        uint256 amount = a.stake;
        if (amount == 0) revert NothingToWithdraw();

        a.stake = 0;
        a.unbondingAt = 0;
        a.active = false;
        totalStaked -= amount;

        stakeToken.safeTransfer(msg.sender, amount);

        emit Withdrawn(msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // Consensus hooks
    // -------------------------------------------------------------------------

    /// @inheritdoc IAgentRegistry
    function slash(address agent, uint256 amount, string calldata reason)
        external
        override
        onlyConsensus
        returns (uint256 slashed)
    {
        Agent storage a = _agents[agent];
        slashed = amount > a.stake ? a.stake : amount;
        if (slashed == 0) return 0;

        unchecked {
            a.stake -= slashed;
        }
        totalStaked -= slashed;
        slashPool += slashed;
        a.roundsSlashed += 1;

        // An agent slashed below the minimum bond loses its seat until it tops back up.
        if (a.stake < minStake && a.active) {
            _removeActive(agent);
            a.active = false;
            emit AgentDeactivated(agent);
        }

        emit AgentSlashed(agent, slashed, a.stake, reason);
    }

    /// @inheritdoc IAgentRegistry
    function creditFromPool(address agent, uint256 amount) external override onlyConsensus {
        if (amount == 0) return;
        if (amount > slashPool) revert InsufficientPool(amount, slashPool);

        Agent storage a = _agents[agent];
        unchecked {
            slashPool -= amount;
        }
        a.stake += amount;
        totalStaked += amount;

        emit AgentRewarded(agent, amount, a.stake);
    }

    /// @inheritdoc IAgentRegistry
    function recordRound(address agent, bool accurate, bool participated) external override onlyConsensus {
        Agent storage a = _agents[agent];
        if (a.registeredAt == 0) return;

        uint64 old = a.reputation;
        uint64 next;

        if (!participated) {
            // Eligible but silent. Chronic absence degrades standing the same way a bad
            // price does, just more gently (edge case 3.6).
            next = uint64((uint256(old) * (BPS - repAbsenceDecay)) / BPS);
        } else if (accurate) {
            // Close a fixed fraction of the remaining gap to REP_MAX. Asymptotic, so weight
            // is earned over many rounds rather than in one.
            next = old + uint64(((uint256(REP_MAX) - old) * repAlphaUp) / BPS);
            a.roundsAccurate += 1;
        } else {
            next = uint64((uint256(old) * (BPS - repAlphaDown)) / BPS);
        }

        if (next < repFloor) next = repFloor;
        if (next > REP_MAX) next = REP_MAX;

        a.reputation = next;
        a.roundsSeen += 1;

        if (next != old) emit ReputationUpdated(agent, old, next);
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    /// @inheritdoc IAgentRegistry
    function weightOf(address agent) public view override returns (uint256) {
        Agent storage a = _agents[agent];
        if (!a.active || a.unbondingAt != 0 || a.stake < minStake) return 0;
        return (a.stake * a.reputation) / REP_MAX;
    }

    function getAgent(address agent) external view override returns (Agent memory) {
        return _agents[agent];
    }

    function isActive(address agent) external view override returns (bool) {
        return _agents[agent].active;
    }

    function activeAgents() external view override returns (address[] memory) {
        return _activeAgents;
    }

    function activeAgentCount() external view override returns (uint256) {
        return _activeAgents.length;
    }

    function allAgents() external view returns (address[] memory) {
        return _allAgents;
    }

    function allAgentCount() external view returns (uint256) {
        return _allAgents.length;
    }

    // -------------------------------------------------------------------------
    // Administration
    // -------------------------------------------------------------------------

    function setConsensus(address consensus_) external onlyOwner {
        if (consensus_ == address(0)) revert ZeroAddress();
        emit ConsensusUpdated(consensus, consensus_);
        consensus = consensus_;
    }

    function setMinStake(uint256 minStake_) external onlyOwner {
        minStake = minStake_;
    }

    function setUnbondingPeriod(uint64 period) external onlyOwner {
        unbondingPeriod = period;
    }

    function setReputationParams(
        uint64 bootstrap_,
        uint64 floor_,
        uint64 alphaUp_,
        uint64 alphaDown_,
        uint64 absenceDecay_
    ) external onlyOwner {
        if (
            bootstrap_ > REP_MAX || floor_ > bootstrap_ || alphaUp_ > BPS || alphaDown_ >= BPS
                || absenceDecay_ >= BPS
        ) revert InvalidReputationParams();

        repBootstrap = bootstrap_;
        repFloor = floor_;
        repAlphaUp = alphaUp_;
        repAlphaDown = alphaDown_;
        repAbsenceDecay = absenceDecay_;
    }

    /// @notice Sweep residual slash pool (rounding dust, or rounds with no accurate agent).
    function sweepPool(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount > slashPool) revert InsufficientPool(amount, slashPool);
        slashPool -= amount;
        stakeToken.safeTransfer(to, amount);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // -------------------------------------------------------------------------
    // Internal
    // -------------------------------------------------------------------------

    function _addActive(address agent) private {
        if (_activeIndex[agent] != 0) return;
        _activeAgents.push(agent);
        _activeIndex[agent] = _activeAgents.length; // index + 1
    }

    function _removeActive(address agent) private {
        uint256 idxPlusOne = _activeIndex[agent];
        if (idxPlusOne == 0) return;

        uint256 idx = idxPlusOne - 1;
        uint256 last = _activeAgents.length - 1;

        if (idx != last) {
            address moved = _activeAgents[last];
            _activeAgents[idx] = moved;
            _activeIndex[moved] = idx + 1;
        }

        _activeAgents.pop();
        _activeIndex[agent] = 0;
    }
}
