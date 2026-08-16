// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

import {IConsensusRound} from "./interfaces/IConsensusRound.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {IPriceFeedWriter} from "./interfaces/IPriceFeed.sol";
import {WeightedMedian} from "./libraries/WeightedMedian.sol";

/// @title ConsensusRound
/// @author SwarmNAV
/// @notice Runs a valuation round across the agent swarm: commit, reveal, aggregate, settle.
///
/// @dev Round shape and the reasoning behind it:
///
///      COMMIT-REVEAL. Agents first publish `keccak256(roundId, agent, price, salt)`, and only
///      reveal the price once the commit window closes. Under a plain one-phase submit, the last
///      agent to act can read every earlier price straight off the chain and either copy the
///      running median for a free accuracy reward, or place itself to drag the median as far as
///      the outlier threshold allows. Both break the assumption that submissions are independent
///      estimates, which is the assumption the median's robustness rests on.
///
///      WEIGHT SNAPSHOT AT COMMIT. An agent's weight is fixed when it commits, before any price
///      is public, so no one can size their influence based on where consensus is heading.
///
///      SLASHING IS MEASURED AGAINST THE RAW MEDIAN, NOT THE POSTED PRICE. When the deviation cap
///      binds, the posted price is deliberately not the swarm's estimate. Judging agents against
///      the capped number would slash honest agents for correctly reporting a large genuine move,
///      turning the circuit breaker into a weapon against the very agents it exists to protect.
contract ConsensusRound is IConsensusRound, Ownable, ReentrancyGuard, Pausable {
    using WeightedMedian for uint256[];

    uint256 public constant BPS = 10_000;

    // -------------------------------------------------------------------------
    // Wiring
    // -------------------------------------------------------------------------

    IAgentRegistry public immutable registry;
    IPriceFeedWriter public immutable priceFeed;

    // -------------------------------------------------------------------------
    // Configuration
    // -------------------------------------------------------------------------

    /// @param maxDeviationBps     Circuit breaker: how far the posted price may move from the
    ///                            previous one in a single round (edge case 3.3).
    /// @param outlierThresholdBps How far from the raw median a submission may sit before it is
    ///                            ruled an outlier and slashed.
    /// @param minQuorum           Minimum reveals for the round to produce a price (edge case 3.6).
    struct AssetConfig {
        bool registered;
        uint32 maxDeviationBps;
        uint32 outlierThresholdBps;
        uint32 minQuorum;
    }

    mapping(bytes32 => AssetConfig) public assetConfig;
    bytes32[] private _assets;

    uint64 public commitWindow;
    uint64 public revealWindow;
    /// @notice Minimum spacing between rounds for the same asset, to stop round spam.
    uint64 public minRoundInterval;

    /// @notice Slash rate applied per basis point of deviation beyond the outlier threshold.
    /// @dev slashBps = min(maxSlashBps, excessBps * slashSlopeBps / BPS). At the default slope of
    ///      1:1, an agent 40% away from a 10%-threshold consensus loses 30% of its bond.
    uint32 public slashSlopeBps;
    /// @notice Ceiling on a single round's slash, as a fraction of the agent's bond.
    uint32 public maxSlashBps;
    /// @notice Flat penalty for committing and then withholding the reveal.
    /// @dev Without this, commit-reveal would hand agents a free option: commit, watch the
    ///      round, and silently abort if the consensus is heading somewhere inconvenient.
    uint32 public noRevealSlashBps;

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    mapping(uint256 => Round) private _rounds;
    mapping(uint256 => mapping(address => Submission)) private _submissions;
    /// @notice Newest round id per asset, settled or not.
    mapping(bytes32 => uint256) public currentRoundOf;
    mapping(bytes32 => uint64) public lastRoundOpenedAt;

    uint256 public roundCount;

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error AssetNotRegistered(bytes32 assetId);
    error AssetAlreadyRegistered(bytes32 assetId);
    error RoundNotFound(uint256 roundId);
    error RoundStillOpen(uint256 roundId);
    error RoundAlreadySettled(uint256 roundId);
    error RoundTooSoon(uint64 earliestAt);
    error NotCommitPhase();
    error NotRevealPhase();
    error NotFinalizable();
    error AgentNotEligible(address agent);
    error AlreadyCommitted();
    error NoCommitment();
    error AlreadyRevealed();
    error CommitmentMismatch();
    error InvalidPrice();
    error InvalidConfig();
    error ZeroAddress();

    // -------------------------------------------------------------------------
    // Construction
    // -------------------------------------------------------------------------

    constructor(address owner_, address registry_, address priceFeed_, uint64 commitWindow_, uint64 revealWindow_)
        Ownable(owner_)
    {
        if (registry_ == address(0) || priceFeed_ == address(0)) revert ZeroAddress();
        if (commitWindow_ == 0 || revealWindow_ == 0) revert InvalidConfig();

        registry = IAgentRegistry(registry_);
        priceFeed = IPriceFeedWriter(priceFeed_);

        commitWindow = commitWindow_;
        revealWindow = revealWindow_;
        minRoundInterval = 0;

        slashSlopeBps = 10_000; // 1 bp of slash per 1 bp of excess deviation
        maxSlashBps = 5_000; // never take more than half a bond in one round
        noRevealSlashBps = 200; // 2% for breaking a commitment
    }

    // -------------------------------------------------------------------------
    // Round lifecycle
    // -------------------------------------------------------------------------

    /// @inheritdoc IConsensusRound
    /// @dev Permissionless. Anyone may drive the oracle forward; the rate limit is the only gate.
    function openRound(bytes32 assetId)
        external
        override
        nonReentrant
        whenNotPaused
        returns (uint256 roundId)
    {
        AssetConfig memory cfg = assetConfig[assetId];
        if (!cfg.registered) revert AssetNotRegistered(assetId);

        uint256 prevId = currentRoundOf[assetId];
        if (prevId != 0) {
            Round storage prev = _rounds[prevId];
            if (prev.state == RoundState.Committing || prev.state == RoundState.Revealing) {
                // Settle a stale predecessor rather than deadlocking the asset. Without this an
                // un-finalized round would block the asset forever if no keeper ever showed up.
                if (block.timestamp <= prev.revealDeadline) revert RoundStillOpen(prevId);
                _finalize(prevId);
            }
        }

        uint64 earliest = lastRoundOpenedAt[assetId] + minRoundInterval;
        if (lastRoundOpenedAt[assetId] != 0 && block.timestamp < earliest) revert RoundTooSoon(earliest);

        roundId = ++roundCount;
        Round storage r = _rounds[roundId];
        r.assetId = assetId;
        r.state = RoundState.Committing;
        r.openedAt = uint64(block.timestamp);
        r.commitDeadline = uint64(block.timestamp) + commitWindow;
        r.revealDeadline = r.commitDeadline + revealWindow;

        currentRoundOf[assetId] = roundId;
        lastRoundOpenedAt[assetId] = uint64(block.timestamp);

        emit RoundOpened(roundId, assetId, r.commitDeadline, r.revealDeadline);
    }

    /// @inheritdoc IConsensusRound
    function commit(uint256 roundId, bytes32 commitment) external override whenNotPaused {
        Round storage r = _rounds[roundId];
        if (r.state == RoundState.None) revert RoundNotFound(roundId);
        if (r.state != RoundState.Committing || block.timestamp > r.commitDeadline) revert NotCommitPhase();

        // Weight is snapshotted here, before any price in this round is public.
        uint256 weight = registry.weightOf(msg.sender);
        if (weight == 0) revert AgentNotEligible(msg.sender);

        Submission storage s = _submissions[roundId][msg.sender];
        if (s.commitment != bytes32(0)) revert AlreadyCommitted();
        if (commitment == bytes32(0)) revert CommitmentMismatch();

        s.commitment = commitment;
        s.weight = weight;
        r.committed.push(msg.sender);

        emit Committed(roundId, msg.sender, commitment);
    }

    /// @inheritdoc IConsensusRound
    function reveal(uint256 roundId, uint256 price, bytes32 salt, bytes32 sourceHash)
        external
        override
        whenNotPaused
    {
        Round storage r = _rounds[roundId];
        if (r.state == RoundState.None) revert RoundNotFound(roundId);
        if (r.state != RoundState.Committing && r.state != RoundState.Revealing) {
            revert RoundAlreadySettled(roundId);
        }
        if (block.timestamp <= r.commitDeadline || block.timestamp > r.revealDeadline) {
            revert NotRevealPhase();
        }
        if (price == 0) revert InvalidPrice();

        Submission storage s = _submissions[roundId][msg.sender];
        if (s.commitment == bytes32(0)) revert NoCommitment();
        if (s.revealed) revert AlreadyRevealed();
        if (commitmentHash(roundId, msg.sender, price, salt) != s.commitment) revert CommitmentMismatch();

        s.price = price;
        s.sourceHash = sourceHash;
        s.revealed = true;

        if (r.state == RoundState.Committing) r.state = RoundState.Revealing;
        r.revealed.push(msg.sender);

        emit Revealed(roundId, msg.sender, price, s.weight, sourceHash);
    }

    /// @inheritdoc IConsensusRound
    /// @dev Permissionless. Callable once the reveal window closes, or early once every agent
    ///      that committed has revealed, so a cooperative round settles immediately.
    function finalize(uint256 roundId) external override nonReentrant {
        Round storage r = _rounds[roundId];
        if (r.state == RoundState.None) revert RoundNotFound(roundId);
        if (r.state == RoundState.Finalized || r.state == RoundState.Failed) {
            revert RoundAlreadySettled(roundId);
        }

        bool everyoneRevealed = r.committed.length > 0 && r.revealed.length == r.committed.length;
        if (block.timestamp <= r.revealDeadline && !everyoneRevealed) revert NotFinalizable();

        _finalize(roundId);
    }

    // -------------------------------------------------------------------------
    // Settlement
    // -------------------------------------------------------------------------

    function _finalize(uint256 roundId) private {
        Round storage r = _rounds[roundId];
        AssetConfig memory cfg = assetConfig[r.assetId];

        uint256 revealCount = r.revealed.length;

        if (revealCount < cfg.minQuorum) {
            // Not enough independent estimates to trust an aggregate. Post nothing rather than
            // post a number backed by too few agents (edge case 3.6).
            r.state = RoundState.Failed;
            _penalizeNonRevealers(roundId, r);
            _recordAbsences(roundId, r);
            emit RoundFailed(roundId, r.assetId, revealCount, "quorum not met");
            return;
        }

        (uint256 rawMedian, uint256 finalPrice, bool capped) = _aggregate(roundId, r, cfg);

        r.rawMedian = rawMedian;
        r.finalPrice = finalPrice;
        r.capped = capped;
        r.state = RoundState.Finalized;

        (uint256 pool, uint256 accurateWeight, uint256 totalWeight) =
            _settleRevealed(roundId, r, rawMedian, cfg.outlierThresholdBps);

        pool += _penalizeNonRevealers(roundId, r);

        r.totalWeight = totalWeight;
        r.rewardPool = pool;

        _distributeRewards(roundId, r, pool, accurateWeight);
        _recordAbsences(roundId, r);

        priceFeed.postPrice(r.assetId, roundId, finalPrice);

        emit RoundFinalized(roundId, r.assetId, rawMedian, finalPrice, revealCount, totalWeight);
    }

    /// @dev Computes the stake-weighted median, then clamps it to the deviation cap.
    function _aggregate(uint256 roundId, Round storage r, AssetConfig memory cfg)
        private
        returns (uint256 rawMedian, uint256 finalPrice, bool capped)
    {
        uint256 n = r.revealed.length;
        uint256[] memory prices = new uint256[](n);
        uint256[] memory weights = new uint256[](n);

        for (uint256 i; i < n; ++i) {
            Submission storage s = _submissions[roundId][r.revealed[i]];
            prices[i] = s.price;
            weights[i] = s.weight;
        }

        rawMedian = WeightedMedian.compute(prices, weights);
        finalPrice = rawMedian;

        uint256 previous = priceFeed.lastAcceptedPrice(r.assetId);
        if (previous != 0 && cfg.maxDeviationBps > 0) {
            uint256 maxUp = previous + (previous * cfg.maxDeviationBps) / BPS;
            uint256 maxDown = previous - (previous * cfg.maxDeviationBps) / BPS;

            if (rawMedian > maxUp) {
                finalPrice = maxUp;
                capped = true;
            } else if (rawMedian < maxDown) {
                finalPrice = maxDown;
                capped = true;
            }

            if (capped) emit DeviationCapApplied(roundId, rawMedian, finalPrice, previous);
        }
    }

    /// @dev Classifies each reveal against the raw median, slashing outliers proportionally.
    function _settleRevealed(uint256 roundId, Round storage r, uint256 rawMedian, uint32 threshold)
        private
        returns (uint256 pool, uint256 accurateWeight, uint256 totalWeight)
    {
        address[] memory revealers = r.revealed;
        for (uint256 i; i < revealers.length; ++i) {
            (uint256 weight, uint256 slashed, bool accurate) =
                _settleOne(roundId, revealers[i], rawMedian, threshold);

            totalWeight += weight;
            if (accurate) accurateWeight += weight;
            pool += slashed;
        }
    }

    /// @dev Settles a single reveal. Split out of the loop purely to keep the stack shallow
    ///      enough for the legacy codegen; keeping it inline overflows without via-ir.
    function _settleOne(uint256 roundId, address agent, uint256 rawMedian, uint32 threshold)
        private
        returns (uint256 weight, uint256 slashed, bool accurate)
    {
        Submission storage s = _submissions[roundId][agent];
        weight = s.weight;

        uint256 dev = WeightedMedian.deviationBps(s.price, rawMedian);
        if (dev <= threshold) {
            registry.recordRound(agent, true, true);
            return (weight, 0, true);
        }

        // Slash scales with how far past the threshold the agent landed, so being a little
        // wrong costs a little and being wildly wrong costs a lot, up to the per-round ceiling.
        uint256 slashBps = ((dev - threshold) * slashSlopeBps) / BPS;
        if (slashBps > maxSlashBps) slashBps = maxSlashBps;

        uint256 amount = (registry.getAgent(agent).stake * slashBps) / BPS;
        slashed = registry.slash(agent, amount, "outlier vs consensus median");

        s.slashed = true;
        registry.recordRound(agent, false, true);

        emit OutlierSlashed(roundId, agent, s.price, dev, slashed);
    }

    /// @dev Committing and then not revealing is a fault, not a neutral act.
    function _penalizeNonRevealers(uint256 roundId, Round storage r) private returns (uint256 pool) {
        uint256 n = r.committed.length;
        for (uint256 i; i < n; ++i) {
            address agent = r.committed[i];
            Submission storage s = _submissions[roundId][agent];
            if (s.revealed) continue;

            uint256 stake = registry.getAgent(agent).stake;
            uint256 amount = (stake * noRevealSlashBps) / BPS;
            uint256 slashed = registry.slash(agent, amount, "committed without revealing");
            pool += slashed;

            registry.recordRound(agent, false, true);
            emit NoRevealPenalty(roundId, agent, slashed);
        }
    }

    /// @dev Redistributes the round's slashed BOT to agents that landed inside the threshold,
    ///      pro rata by weight. Rewards compound into stake, so being right buys future influence.
    ///      Rounding dust stays in the registry's slash pool.
    function _distributeRewards(uint256 roundId, Round storage r, uint256 pool, uint256 accurateWeight)
        private
    {
        if (pool == 0 || accurateWeight == 0) return;

        uint256 n = r.revealed.length;

        for (uint256 i; i < n; ++i) {
            address agent = r.revealed[i];
            Submission storage s = _submissions[roundId][agent];
            if (s.slashed) continue;
            if (s.weight == 0) continue;

            uint256 share = (pool * s.weight) / accurateWeight;
            if (share != 0) registry.creditFromPool(agent, share);
        }
    }

    /// @dev Agents that were eligible for this round but never even committed. No slash, but
    ///      reputation decays, so an agent that quietly stops showing up loses influence.
    function _recordAbsences(uint256 roundId, Round storage) private {
        address[] memory active = registry.activeAgents();
        for (uint256 i; i < active.length; ++i) {
            address agent = active[i];
            if (_submissions[roundId][agent].commitment != bytes32(0)) continue;
            registry.recordRound(agent, false, false);
        }
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    /// @inheritdoc IConsensusRound
    function commitmentHash(uint256 roundId, address agent, uint256 price, bytes32 salt)
        public
        pure
        override
        returns (bytes32)
    {
        return keccak256(abi.encode(roundId, agent, price, salt));
    }

    function getRound(uint256 roundId) external view override returns (Round memory) {
        return _rounds[roundId];
    }

    function getSubmission(uint256 roundId, address agent) external view override returns (Submission memory) {
        return _submissions[roundId][agent];
    }

    /// @notice Round state with time taken into account, so callers see `Revealing` the moment
    ///         the commit window lapses rather than waiting for someone to touch the round.
    function roundState(uint256 roundId) public view override returns (RoundState) {
        Round storage r = _rounds[roundId];
        if (r.state == RoundState.None) return RoundState.None;
        if (r.state == RoundState.Finalized || r.state == RoundState.Failed) return r.state;
        if (block.timestamp <= r.commitDeadline) return RoundState.Committing;
        return RoundState.Revealing;
    }

    function isFinalizable(uint256 roundId) external view returns (bool) {
        Round storage r = _rounds[roundId];
        if (r.state != RoundState.Committing && r.state != RoundState.Revealing) return false;
        if (block.timestamp > r.revealDeadline) return true;
        return r.committed.length > 0 && r.revealed.length == r.committed.length;
    }

    function assets() external view returns (bytes32[] memory) {
        return _assets;
    }

    function roundCommitters(uint256 roundId) external view returns (address[] memory) {
        return _rounds[roundId].committed;
    }

    function roundRevealers(uint256 roundId) external view returns (address[] memory) {
        return _rounds[roundId].revealed;
    }

    // -------------------------------------------------------------------------
    // Administration
    // -------------------------------------------------------------------------

    /// @notice Register an asset for valuation and mirror it into the price feed.
    /// @param maxAge Staleness bound enforced by `PriceFeed.latestPrice`.
    function registerAsset(
        bytes32 assetId,
        string calldata description,
        uint64 maxAge,
        uint32 maxDeviationBps_,
        uint32 outlierThresholdBps_,
        uint32 minQuorum_
    ) external onlyOwner {
        if (assetConfig[assetId].registered) revert AssetAlreadyRegistered(assetId);
        if (minQuorum_ == 0 || maxDeviationBps_ > BPS || outlierThresholdBps_ > BPS) revert InvalidConfig();

        assetConfig[assetId] = AssetConfig({
            registered: true,
            maxDeviationBps: maxDeviationBps_,
            outlierThresholdBps: outlierThresholdBps_,
            minQuorum: minQuorum_
        });
        _assets.push(assetId);

        priceFeed.registerAsset(assetId, description, maxAge);
    }

    function updateAssetConfig(
        bytes32 assetId,
        uint32 maxDeviationBps_,
        uint32 outlierThresholdBps_,
        uint32 minQuorum_
    ) external onlyOwner {
        AssetConfig storage cfg = assetConfig[assetId];
        if (!cfg.registered) revert AssetNotRegistered(assetId);
        if (minQuorum_ == 0 || maxDeviationBps_ > BPS || outlierThresholdBps_ > BPS) revert InvalidConfig();

        cfg.maxDeviationBps = maxDeviationBps_;
        cfg.outlierThresholdBps = outlierThresholdBps_;
        cfg.minQuorum = minQuorum_;
    }

    function setWindows(uint64 commitWindow_, uint64 revealWindow_, uint64 minRoundInterval_)
        external
        onlyOwner
    {
        if (commitWindow_ == 0 || revealWindow_ == 0) revert InvalidConfig();
        commitWindow = commitWindow_;
        revealWindow = revealWindow_;
        minRoundInterval = minRoundInterval_;
    }

    function setSlashParams(uint32 slashSlopeBps_, uint32 maxSlashBps_, uint32 noRevealSlashBps_)
        external
        onlyOwner
    {
        if (maxSlashBps_ > BPS || noRevealSlashBps_ > BPS) revert InvalidConfig();
        slashSlopeBps = slashSlopeBps_;
        maxSlashBps = maxSlashBps_;
        noRevealSlashBps = noRevealSlashBps_;
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
