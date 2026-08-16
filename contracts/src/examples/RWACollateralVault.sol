// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IPriceFeed} from "../interfaces/IPriceFeed.sol";

/// @title RWACollateralVault
/// @author SwarmNAV
/// @notice A working lending market that accepts a tokenized real-world asset as collateral and
///         values it entirely through SwarmNAV.
///
/// @dev This is the answer to "who actually consumes this, and what breaks if the oracle lies?"
///      Instead of trusting a borrower's self-reported appraisal, the vault reads
///      `PriceFeed.latestPrice`. Three properties are inherited for free from that one call:
///
///        - a price still inside its dispute window cannot be borrowed against,
///        - a disputed or overturned price cannot be borrowed against,
///        - a stale price cannot be borrowed against.
///
///      All three surface here as a reverting `borrow`, which is the correct failure mode for a
///      lending market. A vault that reads a zero or stale collateral price does not fail safe,
///      it liquidates everybody.
contract RWACollateralVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    uint256 public constant WAD = 1e18;

    IPriceFeed public immutable priceFeed;
    IERC20 public immutable collateralToken;
    IERC20 public immutable loanToken;
    bytes32 public immutable assetId;

    /// @notice Most a borrower may draw against collateral, in basis points of its value.
    uint256 public maxLtvBps;
    /// @notice LTV above which a position may be liquidated.
    uint256 public liquidationThresholdBps;
    /// @notice Discount a liquidator receives on seized collateral.
    uint256 public liquidationBonusBps;

    struct Position {
        uint256 collateral; // collateral token units
        uint256 debt; // loan token units
    }

    mapping(address => Position) public positions;

    uint256 public totalCollateral;
    uint256 public totalDebt;

    event Deposited(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, uint256 amount);
    event Borrowed(address indexed user, uint256 amount, uint256 collateralValue);
    event Repaid(address indexed user, uint256 amount);
    event Liquidated(
        address indexed user, address indexed liquidator, uint256 repaid, uint256 collateralSeized
    );

    error ZeroAmount();
    error InsufficientCollateral();
    error PositionUnhealthy(uint256 ltvBps, uint256 maxBps);
    error PositionHealthy(uint256 ltvBps, uint256 thresholdBps);
    error NoDebt();
    error RepayExceedsDebt(uint256 requested, uint256 outstanding);
    error InsufficientLiquidity();
    error InvalidConfig();

    constructor(
        address owner_,
        address priceFeed_,
        address collateralToken_,
        address loanToken_,
        bytes32 assetId_,
        uint256 maxLtvBps_,
        uint256 liquidationThresholdBps_,
        uint256 liquidationBonusBps_
    ) Ownable(owner_) {
        if (maxLtvBps_ >= liquidationThresholdBps_ || liquidationThresholdBps_ > BPS) revert InvalidConfig();

        priceFeed = IPriceFeed(priceFeed_);
        collateralToken = IERC20(collateralToken_);
        loanToken = IERC20(loanToken_);
        assetId = assetId_;
        maxLtvBps = maxLtvBps_;
        liquidationThresholdBps = liquidationThresholdBps_;
        liquidationBonusBps = liquidationBonusBps_;
    }

    // -------------------------------------------------------------------------
    // Valuation — the entire SwarmNAV integration surface is these two functions
    // -------------------------------------------------------------------------

    /// @notice Per-share price of the collateral asset, straight from the swarm's consensus.
    /// @dev Deliberately uses the safe accessor. If SwarmNAV has nothing safe to serve, this
    ///      reverts and every state-changing path that depends on valuation reverts with it.
    function collateralPrice() public view returns (uint256 price, uint256 roundId, uint64 updatedAt) {
        return priceFeed.latestPrice(assetId);
    }

    function collateralValueOf(address user) public view returns (uint256) {
        (uint256 price,,) = collateralPrice();
        return (positions[user].collateral * price) / WAD;
    }

    /// @notice Current loan-to-value of a position, in basis points. `type(uint256).max` if the
    ///         position holds debt against no collateral value.
    function ltvBpsOf(address user) public view returns (uint256) {
        Position storage p = positions[user];
        if (p.debt == 0) return 0;

        uint256 value = collateralValueOf(user);
        if (value == 0) return type(uint256).max;
        return (p.debt * BPS) / value;
    }

    function isLiquidatable(address user) public view returns (bool) {
        if (positions[user].debt == 0) return false;
        return _exceeds(positions[user].debt, collateralValueOf(user), liquidationThresholdBps);
    }

    /// @notice True if `debt` is strictly beyond `limitBps` of `value`.
    /// @dev Cross-multiplies instead of computing an integer LTV first.
    ///
    ///      `debt * BPS / value` rounds DOWN, so a position slightly past the limit still
    ///      reports a bps figure equal to it. At $63k of collateral one basis point is
    ///      ~$6.31, which is exactly how much a borrower could draw beyond the ceiling
    ///      before the truncated comparison noticed — making `availableToBorrow` and
    ///      `borrow` disagree about the same position. Comparing the products is exact.
    function _exceeds(uint256 debt, uint256 value, uint256 limitBps) private pure returns (bool) {
        if (value == 0) return debt > 0;
        return debt * BPS > value * limitBps;
    }

    /// @notice Additional loan tokens `user` could draw right now.
    function availableToBorrow(address user) external view returns (uint256) {
        uint256 ceiling = (collateralValueOf(user) * maxLtvBps) / BPS;
        uint256 debt = positions[user].debt;
        return ceiling > debt ? ceiling - debt : 0;
    }

    // -------------------------------------------------------------------------
    // Borrower actions
    // -------------------------------------------------------------------------

    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();

        positions[msg.sender].collateral += amount;
        totalCollateral += amount;
        collateralToken.safeTransferFrom(msg.sender, address(this), amount);

        emit Deposited(msg.sender, amount);
    }

    function withdraw(uint256 amount) external nonReentrant {
        Position storage p = positions[msg.sender];
        if (amount == 0) revert ZeroAmount();
        if (amount > p.collateral) revert InsufficientCollateral();

        p.collateral -= amount;
        totalCollateral -= amount;

        // Only pay for a valuation if there is debt that needs one.
        if (p.debt != 0) {
            if (_exceeds(p.debt, collateralValueOf(msg.sender), maxLtvBps)) {
                revert PositionUnhealthy(ltvBpsOf(msg.sender), maxLtvBps);
            }
        }

        collateralToken.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    function borrow(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (loanToken.balanceOf(address(this)) < amount) revert InsufficientLiquidity();

        Position storage p = positions[msg.sender];
        p.debt += amount;
        totalDebt += amount;

        if (_exceeds(p.debt, collateralValueOf(msg.sender), maxLtvBps)) {
            revert PositionUnhealthy(ltvBpsOf(msg.sender), maxLtvBps);
        }

        loanToken.safeTransfer(msg.sender, amount);
        emit Borrowed(msg.sender, amount, collateralValueOf(msg.sender));
    }

    function repay(uint256 amount) external nonReentrant {
        Position storage p = positions[msg.sender];
        if (p.debt == 0) revert NoDebt();
        if (amount > p.debt) revert RepayExceedsDebt(amount, p.debt);

        p.debt -= amount;
        totalDebt -= amount;
        loanToken.safeTransferFrom(msg.sender, address(this), amount);

        emit Repaid(msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // Liquidation
    // -------------------------------------------------------------------------

    /// @notice Repay part of an unhealthy position's debt and seize collateral at a discount.
    /// @dev This is the moment the oracle's answer becomes money. When the swarm marks the
    ///      property down far enough that LTV crosses the threshold, this call starts working
    ///      and the borrower's collateral starts moving, with no human in the loop.
    function liquidate(address user, uint256 repayAmount) external nonReentrant {
        Position storage p = positions[user];
        if (p.debt == 0) revert NoDebt();
        if (repayAmount > p.debt) revert RepayExceedsDebt(repayAmount, p.debt);

        if (!_exceeds(p.debt, collateralValueOf(user), liquidationThresholdBps)) {
            revert PositionHealthy(ltvBpsOf(user), liquidationThresholdBps);
        }

        (uint256 price,,) = collateralPrice();

        // Collateral worth the repaid debt, plus the liquidator's bonus.
        uint256 seize = (repayAmount * WAD * (BPS + liquidationBonusBps)) / (price * BPS);
        if (seize > p.collateral) seize = p.collateral;

        p.debt -= repayAmount;
        p.collateral -= seize;
        totalDebt -= repayAmount;
        totalCollateral -= seize;

        loanToken.safeTransferFrom(msg.sender, address(this), repayAmount);
        collateralToken.safeTransfer(msg.sender, seize);

        emit Liquidated(user, msg.sender, repayAmount, seize);
    }

    // -------------------------------------------------------------------------
    // Administration
    // -------------------------------------------------------------------------

    /// @notice Seed the vault with lendable liquidity.
    function fund(uint256 amount) external {
        loanToken.safeTransferFrom(msg.sender, address(this), amount);
    }

    function setRiskParams(uint256 maxLtvBps_, uint256 liquidationThresholdBps_, uint256 liquidationBonusBps_)
        external
        onlyOwner
    {
        if (maxLtvBps_ >= liquidationThresholdBps_ || liquidationThresholdBps_ > BPS) revert InvalidConfig();
        maxLtvBps = maxLtvBps_;
        liquidationThresholdBps = liquidationThresholdBps_;
        liquidationBonusBps = liquidationBonusBps_;
    }
}
