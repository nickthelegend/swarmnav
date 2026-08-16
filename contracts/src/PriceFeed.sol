// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPriceFeed, IPriceFeedWriter} from "./interfaces/IPriceFeed.sol";

/// @title PriceFeed
/// @author SwarmNAV
/// @notice The public read surface of SwarmNAV, and the only contract a downstream protocol
///         needs to integrate against.
///
/// @dev A consensus price is not safe the instant it is produced. Between finalization and the
///      end of its dispute window a price is PROVISIONAL: the swarm has agreed, but nobody has
///      had a chance to challenge the result yet. `latestPrice` therefore serves the newest
///      price that has matured past that window, falling back to the previous matured price
///      while the newest one is still settling. That is the optimistic-oracle shape used by
///      UMA, and it is what stops a bad round from being consumable before anyone can react.
///
///      `latestPrice` reverts rather than returning zero when it has nothing safe to serve.
///      Silently returning zero is how oracle integrations get drained: a lending market that
///      reads a zero collateral price will happily liquidate every position it has.
contract PriceFeed is IPriceFeed, IPriceFeedWriter, Ownable, ReentrancyGuard {
    /// @notice How far back `latestPrice` will walk looking for a matured record.
    /// @dev Bounds the read's gas. Ten rounds is far more than enough given a matured price
    ///      only fails to be servable if it is disputed, voided, or stale.
    uint256 public constant MAX_LOOKBACK = 10;

    struct AssetInfo {
        bool registered;
        string description;
        /// @notice Maximum age of a price before `latestPrice` treats it as stale.
        uint64 maxAge;
        /// @notice How long a newly posted price stays provisional and challengeable.
        uint64 disputeWindow;
    }

    mapping(bytes32 => AssetInfo) private _assets;
    bytes32[] private _assetIds;

    /// @notice Full price history per asset, oldest first.
    mapping(bytes32 => PriceRecord[]) private _history;
    /// @dev roundId => index+1 into `_history`, so zero means "not present".
    mapping(bytes32 => mapping(uint256 => uint256)) private _indexOfRound;

    /// @notice The ConsensusRound contract, the only address allowed to post prices.
    address public consensus;

    /// @notice Address allowed to rule on disputes.
    /// @dev Bootstrap phase: this is the deploying multisig. Documented as a known centralization
    ///      point in the progressive-decentralization roadmap, and intended to become a DAO vote.
    address public disputeResolver;

    /// @notice Bond a challenger must post to open a dispute.
    uint256 public disputeBond;

    /// @notice Forfeited bonds from dismissed disputes, sweepable by the owner.
    uint256 public forfeitedBonds;

    struct Dispute {
        address challenger;
        uint256 bond;
        bool resolved;
    }

    mapping(bytes32 => mapping(uint256 => Dispute)) public disputes;

    error NotConsensus();
    error AssetAlreadyRegistered(bytes32 assetId);
    error AssetNotRegistered(bytes32 assetId);
    error InvalidPrice();
    error InvalidConfig();
    error RoundAlreadyPosted(bytes32 assetId, uint256 roundId);
    error NoPriceAvailable(bytes32 assetId);
    error UnknownRound(bytes32 assetId, uint256 roundId);
    error DisputeWindowClosed();
    error AlreadyDisputed();
    error NoSuchDispute();
    error AlreadyResolved();
    error IncorrectBond(uint256 sent, uint256 required);
    error NotDisputeResolver();
    error TransferFailed();
    error ZeroAddress();
    error IndexOutOfRange();

    modifier onlyConsensus() {
        if (msg.sender != consensus) revert NotConsensus();
        _;
    }

    constructor(address owner_, uint256 disputeBond_) Ownable(owner_) {
        disputeBond = disputeBond_;
        disputeResolver = owner_;
    }

    // -------------------------------------------------------------------------
    // Write path (ConsensusRound only)
    // -------------------------------------------------------------------------

    /// @inheritdoc IPriceFeedWriter
    function registerAsset(bytes32 assetId, string calldata description, uint64 maxAge)
        external
        override
        onlyConsensus
    {
        AssetInfo storage a = _assets[assetId];
        if (a.registered) revert AssetAlreadyRegistered(assetId);
        if (maxAge == 0) revert InvalidConfig();

        a.registered = true;
        a.description = description;
        a.maxAge = maxAge;

        // Default the dispute window to an eighth of the staleness bound. The window must stay
        // well under maxAge, otherwise a price would go stale before it ever matured and the
        // asset would have no servable price at all.
        uint64 window = maxAge / 8;
        a.disputeWindow = window == 0 ? 1 : window;

        _assetIds.push(assetId);
        emit AssetRegistered(assetId, description, maxAge);
    }

    /// @inheritdoc IPriceFeedWriter
    function postPrice(bytes32 assetId, uint256 roundId, uint256 price) external override onlyConsensus {
        AssetInfo storage a = _assets[assetId];
        if (!a.registered) revert AssetNotRegistered(assetId);
        if (price == 0) revert InvalidPrice();
        if (_indexOfRound[assetId][roundId] != 0) revert RoundAlreadyPosted(assetId, roundId);

        uint64 maturesAt = uint64(block.timestamp) + a.disputeWindow;

        _history[assetId].push(
            PriceRecord({
                price: price,
                roundId: roundId,
                finalizedAt: uint64(block.timestamp),
                maturesAt: maturesAt,
                disputed: false,
                voided: false
            })
        );
        _indexOfRound[assetId][roundId] = _history[assetId].length;

        emit PricePosted(assetId, roundId, price, maturesAt);
    }

    /// @inheritdoc IPriceFeedWriter
    function lastAcceptedPrice(bytes32 assetId) external view override returns (uint256) {
        PriceRecord[] storage h = _history[assetId];
        uint256 len = h.length;
        if (len == 0) return 0;

        // Walk back past voided records so the deviation cap anchors on the last price the
        // swarm actually stands behind, rather than defending a number a dispute already threw out.
        uint256 lower = len > MAX_LOOKBACK ? len - MAX_LOOKBACK : 0;
        for (uint256 i = len; i > lower; --i) {
            PriceRecord storage r = h[i - 1];
            if (!r.voided) return r.price;
        }
        return 0;
    }

    // -------------------------------------------------------------------------
    // Read path
    // -------------------------------------------------------------------------

    /// @inheritdoc IPriceFeed
    function latestPrice(bytes32 assetId)
        public
        view
        override
        returns (uint256 price, uint256 roundId, uint64 updatedAt)
    {
        AssetInfo storage a = _assets[assetId];
        if (!a.registered) revert AssetNotRegistered(assetId);

        PriceRecord[] storage h = _history[assetId];
        uint256 len = h.length;
        if (len == 0) revert NoPriceAvailable(assetId);

        uint256 lower = len > MAX_LOOKBACK ? len - MAX_LOOKBACK : 0;
        for (uint256 i = len; i > lower; --i) {
            PriceRecord storage r = h[i - 1];

            if (r.voided || r.disputed) continue;
            // Still provisional: fall through to the previous matured price.
            if (block.timestamp < r.maturesAt) continue;
            // Everything older than this is older still, so stop rather than serve stale data.
            if (block.timestamp - r.finalizedAt > a.maxAge) break;

            return (r.price, r.roundId, r.finalizedAt);
        }

        revert NoPriceAvailable(assetId);
    }

    /// @inheritdoc IPriceFeed
    function latestPriceUnsafe(bytes32 assetId) external view override returns (PriceRecord memory) {
        PriceRecord[] storage h = _history[assetId];
        if (h.length == 0) return PriceRecord(0, 0, 0, 0, false, false);
        return h[h.length - 1];
    }

    /// @inheritdoc IPriceFeed
    /// @dev Returns the same tuple as Chainlink's `latestRoundData`, but multi-asset — it takes
    ///      an `assetId`, so an existing Chainlink consumer cannot call it without being edited.
    ///      For a genuine drop-in, deploy `adapters/SwarmNAVAggregatorV3`, which binds one asset
    ///      and exposes the exact no-argument interface. Applies the same safety checks as
    ///      `latestPrice`: this reverts rather than serving a stale, disputed or unmatured price.
    function latestRoundData(bytes32 assetId)
        external
        view
        override
        returns (uint80 roundId_, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        (uint256 p, uint256 rid, uint64 ts) = latestPrice(assetId);
        roundId_ = uint80(rid);
        answer = int256(p);
        startedAt = ts;
        updatedAt = ts;
        answeredInRound = uint80(rid);
    }

    /// @inheritdoc IPriceFeed
    function getPriceAt(bytes32 assetId, uint256 roundId) external view override returns (PriceRecord memory) {
        uint256 idx = _indexOfRound[assetId][roundId];
        if (idx == 0) revert UnknownRound(assetId, roundId);
        return _history[assetId][idx - 1];
    }

    function priceHistoryLength(bytes32 assetId) external view override returns (uint256) {
        return _history[assetId].length;
    }

    function priceHistoryAt(bytes32 assetId, uint256 index) external view override returns (PriceRecord memory) {
        if (index >= _history[assetId].length) revert IndexOutOfRange();
        return _history[assetId][index];
    }

    /// @notice Most recent `count` records, newest last. For dashboards and treasury reporting.
    function recentHistory(bytes32 assetId, uint256 count) external view returns (PriceRecord[] memory out) {
        PriceRecord[] storage h = _history[assetId];
        uint256 len = h.length;
        if (count > len) count = len;
        out = new PriceRecord[](count);
        for (uint256 i; i < count; ++i) {
            out[i] = h[len - count + i];
        }
    }

    function decimals() external pure override returns (uint8) {
        return 18;
    }

    function isAssetRegistered(bytes32 assetId) external view override returns (bool) {
        return _assets[assetId].registered;
    }

    function assetDescription(bytes32 assetId) external view override returns (string memory) {
        return _assets[assetId].description;
    }

    function assetInfo(bytes32 assetId) external view returns (AssetInfo memory) {
        return _assets[assetId];
    }

    function assetIds() external view returns (bytes32[] memory) {
        return _assetIds;
    }

    // -------------------------------------------------------------------------
    // Optimistic dispute window
    // -------------------------------------------------------------------------

    /// @notice Challenge a provisional price before it matures.
    /// @dev Anyone may dispute, but it costs a bond, so spurious challenges are not free.
    ///      A disputed price is immediately unservable, which is the point: the challenge
    ///      buys time for a human to look before downstream protocols consume the number.
    function dispute(bytes32 assetId, uint256 roundId) external payable nonReentrant {
        uint256 idx = _indexOfRound[assetId][roundId];
        if (idx == 0) revert UnknownRound(assetId, roundId);
        if (msg.value != disputeBond) revert IncorrectBond(msg.value, disputeBond);

        PriceRecord storage r = _history[assetId][idx - 1];
        if (block.timestamp >= r.maturesAt) revert DisputeWindowClosed();
        if (r.disputed) revert AlreadyDisputed();

        r.disputed = true;
        disputes[assetId][roundId] = Dispute({challenger: msg.sender, bond: msg.value, resolved: false});

        emit PriceDisputed(assetId, roundId, msg.sender, msg.value);
    }

    /// @notice Rule on an open dispute.
    /// @param upheld True if the challenge was correct and the price should be thrown out.
    /// @dev Upheld: the record is voided, so it can never be served and the deviation cap
    ///      re-anchors on the last good price. The challenger's bond is returned.
    ///      Dismissed: the record becomes servable again and the bond is forfeited.
    function resolveDispute(bytes32 assetId, uint256 roundId, bool upheld) external nonReentrant {
        if (msg.sender != disputeResolver) revert NotDisputeResolver();

        Dispute storage d = disputes[assetId][roundId];
        if (d.challenger == address(0)) revert NoSuchDispute();
        if (d.resolved) revert AlreadyResolved();

        uint256 idx = _indexOfRound[assetId][roundId];
        PriceRecord storage r = _history[assetId][idx - 1];

        d.resolved = true;
        r.disputed = false;

        uint256 bond = d.bond;
        d.bond = 0;

        if (upheld) {
            r.voided = true;
            (bool ok,) = payable(d.challenger).call{value: bond}("");
            if (!ok) revert TransferFailed();
        } else {
            forfeitedBonds += bond;
        }

        emit DisputeResolved(assetId, roundId, upheld, d.challenger);
    }

    // -------------------------------------------------------------------------
    // Administration
    // -------------------------------------------------------------------------

    function setConsensus(address consensus_) external onlyOwner {
        if (consensus_ == address(0)) revert ZeroAddress();
        consensus = consensus_;
    }

    function setDisputeResolver(address resolver) external onlyOwner {
        if (resolver == address(0)) revert ZeroAddress();
        disputeResolver = resolver;
    }

    function setDisputeBond(uint256 bond) external onlyOwner {
        disputeBond = bond;
    }

    /// @param window Must stay below the asset's maxAge, or prices would go stale before maturing.
    function setDisputeWindow(bytes32 assetId, uint64 window) external onlyOwner {
        AssetInfo storage a = _assets[assetId];
        if (!a.registered) revert AssetNotRegistered(assetId);
        if (window == 0 || window >= a.maxAge) revert InvalidConfig();
        a.disputeWindow = window;
    }

    function setMaxAge(bytes32 assetId, uint64 maxAge) external onlyOwner {
        AssetInfo storage a = _assets[assetId];
        if (!a.registered) revert AssetNotRegistered(assetId);
        if (maxAge <= a.disputeWindow) revert InvalidConfig();
        a.maxAge = maxAge;
    }

    function sweepForfeitedBonds(address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = forfeitedBonds;
        forfeitedBonds = 0;
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
