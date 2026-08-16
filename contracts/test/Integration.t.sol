// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {RWAShareToken, USDX} from "../src/examples/DemoAssets.sol";
import {RWACollateralVault} from "../src/examples/RWACollateralVault.sol";
import {PriceFeed} from "../src/PriceFeed.sol";

/// @notice End-to-end: a real lending market whose collateral is valued only by the agent agentSet.
/// @dev This is spec example 1 made executable. The borrower never self-reports an appraisal;
///      every number the vault acts on traces back to a finalized SwarmNAV round.
contract IntegrationTest is Base {
    RWAShareToken internal shares;
    USDX internal usdx;
    RWACollateralVault internal vault;

    address internal borrower = makeAddr("borrower");
    address internal liquidator = makeAddr("liquidator");

    uint256 internal constant MAX_LTV = 5_000; // 50%
    uint256 internal constant LIQ_THRESHOLD = 7_500; // 75%
    uint256 internal constant LIQ_BONUS = 500; // 5%

    uint256 internal constant COLLATERAL_UNITS = 10e18;

    address[] internal agentSet;

    function setUp() public override {
        super.setUp();

        vm.startPrank(owner);
        shares = new RWAShareToken("Austin Office 001 Shares", "AUS001", ASSET, owner);
        usdx = new USDX(owner);
        vault = new RWACollateralVault(
            owner, address(feed), address(shares), address(usdx), ASSET, MAX_LTV, LIQ_THRESHOLD, LIQ_BONUS
        );

        shares.mint(borrower, COLLATERAL_UNITS);
        usdx.mint(owner, 50_000_000e18);
        usdx.mint(liquidator, 20_000_000e18);

        usdx.approve(address(vault), type(uint256).max);
        vault.fund(30_000_000e18);
        vm.stopPrank();

        agentSet = _newAgents(4, MIN_STAKE);
    }

    /// @dev Advances one full valuation round at `price` and lets it mature past the dispute
    ///      window so the vault is allowed to consume it.
    function _swarmValues(uint256 price) internal returns (uint256 roundId) {
        uint256[] memory prices = _uints(price, price, price, price);
        roundId = _runRound(agentSet, prices);
        vm.warp(block.timestamp + MAX_AGE / 8 + 1);
    }

    // =========================================================================

    function test_BorrowerCannotBorrowBeforeTheSwarmHasSpoken() public {
        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);

        // No round has finalized, so there is no price and therefore no credit.
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        vault.borrow(1_000e18);
        vm.stopPrank();
    }

    function test_ProvisionalPriceCannotBeBorrowedAgainst() public {
        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);
        vm.stopPrank();

        // Round finalizes, but we deliberately do NOT wait out the dispute window.
        _runRound(agentSet, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE));

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        vault.borrow(1_000e18);
    }

    function test_DisputedPriceCannotBeBorrowedAgainst() public {
        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);
        vm.stopPrank();

        uint256 roundId = _runRound(agentSet, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE));

        address challenger = makeAddr("vault-challenger");
        vm.deal(challenger, 10 ether);
        vm.prank(challenger);
        feed.dispute{value: DISPUTE_BOND}(ASSET, roundId);

        vm.warp(block.timestamp + MAX_AGE / 8 + 1);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        vault.borrow(1_000e18);
    }

    function test_FullLendingLifecycleAgainstSwarmValuation() public {
        _swarmValues(BASE_PRICE);

        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);

        uint256 collateralValue = vault.collateralValueOf(borrower);
        assertEq(collateralValue, 19_500_000e18, "10 shares at the agentSet's 1.95M consensus");

        uint256 ceiling = vault.availableToBorrow(borrower);
        assertEq(ceiling, 9_750_000e18, "50% LTV ceiling");

        vault.borrow(9_000_000e18);
        assertEq(usdx.balanceOf(borrower), 9_000_000e18, "loan actually paid out");
        assertFalse(vault.isLiquidatable(borrower), "fresh loan is healthy");

        // Borrowing past the ceiling is rejected.
        vm.expectRevert();
        vault.borrow(1_000_000e18);

        usdx.approve(address(vault), type(uint256).max);
        vault.repay(9_000_000e18);
        assertEq(vault.ltvBpsOf(borrower), 0, "debt cleared");

        vault.withdraw(COLLATERAL_UNITS);
        assertEq(shares.balanceOf(borrower), COLLATERAL_UNITS, "collateral returned");
        vm.stopPrank();
    }

    /// @dev The headline integration scenario. The property loses a third of its value, the
    ///      agentSet marks it down, and a position becomes liquidatable with no human involved.
    ///      Critically, it takes SEVERAL rounds: the deviation cap means no single round of
    ///      agent output can push a borrower into liquidation, which is exactly the property
    ///      that makes an AI-driven oracle safe to lend against.
    function test_SwarmMarkdownEventuallyTriggersLiquidation() public {
        _swarmValues(BASE_PRICE);

        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);
        vault.borrow(9_000_000e18);
        vm.stopPrank();

        assertFalse(vault.isLiquidatable(borrower), "healthy at origination");

        // The agents now consistently value the asset at 1.0M per share. The cap lets the feed
        // move only 10% per round toward that number, so the markdown arrives as a ramp:
        // 1.755M, 1.5795M, 1.42155M, 1.279395M, 1.1514555M — and it is that fifth price that
        // finally pushes LTV past 75%.
        uint256 roundsToLiquidation;
        for (uint256 i; i < 10; ++i) {
            _swarmValues(1_000_000e18);
            roundsToLiquidation++;
            if (vault.isLiquidatable(borrower)) break;
        }

        assertTrue(vault.isLiquidatable(borrower), "sustained markdown must eventually bite");
        assertGt(roundsToLiquidation, 1, "the circuit breaker must prevent a one-round liquidation");
        assertEq(roundsToLiquidation, 5, "a 10%-per-round ramp needs five rounds to cross the threshold");

        // A liquidator repays part of the debt and seizes collateral at a 5% discount.
        uint256 sharesBefore = shares.balanceOf(liquidator);

        vm.startPrank(liquidator);
        usdx.approve(address(vault), type(uint256).max);
        vault.liquidate(borrower, 1_000_000e18);
        vm.stopPrank();

        uint256 seized = shares.balanceOf(liquidator) - sharesBefore;
        assertGt(seized, 0, "liquidator receives collateral");

        (uint256 price,,) = vault.collateralPrice();
        uint256 seizedValue = (seized * price) / 1e18;
        assertGt(seizedValue, 1_000_000e18, "seized collateral carries the liquidation bonus");
        assertLt(seizedValue, 1_060_000e18, "and the bonus is bounded at 5%");
    }

    /// @dev `availableToBorrow` and `borrow` must agree exactly about the same position.
    ///
    ///      They did not. `ltvBpsOf` divides before comparing, and that division rounds down,
    ///      so a position pushed just past the ceiling still reported an LTV equal to the
    ///      limit and the check passed. The gap is one basis point of collateral value —
    ///      about $6 per $63k borrowed — money the vault would hand out beyond its own
    ///      stated ceiling. Found by borrowing `availableToBorrow() + 1` against the live
    ///      testnet deployment and watching it succeed.
    function test_CannotBorrowOneWeiBeyondTheStatedCeiling() public {
        _swarmValues(BASE_PRICE);

        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);

        uint256 ceiling = vault.availableToBorrow(borrower);
        assertEq(ceiling, 9_750_000e18, "50% of 10 shares at 1.95M");

        // Drawing exactly the stated ceiling is allowed.
        vault.borrow(ceiling);
        assertEq(vault.ltvBpsOf(borrower), MAX_LTV, "position sits exactly at the ceiling");
        assertEq(vault.availableToBorrow(borrower), 0, "and nothing remains");

        // One wei beyond it is not, even though the truncated LTV still reads 5000.
        vm.expectRevert(
            abi.encodeWithSelector(RWACollateralVault.PositionUnhealthy.selector, MAX_LTV, MAX_LTV)
        );
        vault.borrow(1);
        vm.stopPrank();
    }

    /// @dev The same truncation on the liquidation side, exercised at a debt that does NOT
    ///      divide evenly — which is the only place the two forms disagree.
    ///
    ///      Debt of 9,750,000e18 - 1 against 19,500,000e18 of collateral is 4999.99…bps.
    ///      Truncated, that reads 4999, so a 4999 threshold looks satisfied and the position
    ///      appears healthy. Exactly, the debt is strictly past 4999 bps of value and the
    ///      position is underwater. A borrower shielded by rounding is a bad debt the vault
    ///      cannot liquidate.
    function test_PositionFractionallyPastThresholdIsLiquidatable() public {
        _swarmValues(BASE_PRICE);

        uint256 justUnderHalf = 9_750_000e18 - 1;

        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);
        vault.borrow(justUnderHalf);
        vm.stopPrank();

        assertEq(vault.ltvBpsOf(borrower), 4_999, "truncated LTV reads 4999");
        assertFalse(vault.isLiquidatable(borrower), "healthy against the default 75% threshold");

        // Tighten the threshold to exactly the figure the truncated LTV reports.
        vm.prank(owner);
        vault.setRiskParams(2_500, 4_999, LIQ_BONUS);

        // Truncated comparison says 4999 > 4999 is false, so the position would look safe.
        // Exact comparison sees debt*BPS strictly above value*4999, so it is not.
        assertTrue(
            vault.isLiquidatable(borrower),
            "a position fractionally past the threshold must not be shielded by rounding"
        );

        // And it can actually be liquidated, not merely flagged.
        vm.startPrank(liquidator);
        usdx.approve(address(vault), type(uint256).max);
        vault.liquidate(borrower, 1_000e18);
        vm.stopPrank();
    }

    /// @dev The Chainlink-shaped accessor, so an existing integration can swap SwarmNAV in.
    function test_ChainlinkShapedAccessorMatchesNativeAccessor() public {
        _swarmValues(BASE_PRICE);

        (uint256 price, uint256 roundId, uint64 updatedAt) = feed.latestPrice(ASSET);
        (uint80 clRound, int256 answer, uint256 startedAt, uint256 clUpdatedAt,) = feed.latestRoundData(ASSET);

        assertEq(uint256(answer), price, "answer matches");
        assertEq(uint256(clRound), roundId, "round matches");
        assertEq(clUpdatedAt, uint256(updatedAt), "timestamp matches");
        assertEq(startedAt, uint256(updatedAt), "startedAt mirrors updatedAt");
        assertEq(feed.decimals(), 18, "18 decimals");
    }

    /// @dev A price that ages out stops being servable, so the vault freezes rather than
    ///      lending against a number nobody has refreshed.
    function test_StalePriceHaltsTheVault() public {
        _swarmValues(BASE_PRICE);

        vm.startPrank(borrower);
        shares.approve(address(vault), type(uint256).max);
        vault.deposit(COLLATERAL_UNITS);
        vault.borrow(1_000_000e18);
        vm.stopPrank();

        vm.warp(block.timestamp + MAX_AGE + 1);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        vault.borrow(1e18);
    }
}
