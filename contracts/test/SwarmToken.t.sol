// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {SwarmToken} from "../src/SwarmToken.sol";
import {SwarmRedeemer} from "../src/SwarmRedeemer.sol";

/**
 * @notice The bond economy.
 *
 * @dev These tests exist to check one claim, because everything else in SwarmNAV depends on
 *      it: **is a $SWARM bond actually worth losing?** A token the issuer can print without
 *      limit, or redeem at a rate it can change, is not a bond — it is a number, and slashing
 *      it deters nothing. The properties below are what make the difference, so each one is
 *      tested as an adversary would probe it.
 */
contract SwarmTokenTest is Test {
    SwarmToken internal swarm;
    SwarmRedeemer internal redeemer;

    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal outsider = makeAddr("outsider");

    uint256 internal constant CAP = 1_000_000 ether;
    uint256 internal constant RATE = 0.0001 ether; // 1 SWARM -> 0.0001 BOT

    function setUp() public {
        swarm = new SwarmToken(owner, CAP);
        redeemer = new SwarmRedeemer(owner, swarm, RATE);
        vm.warp(1_700_000_000);
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(owner);
        swarm.mint(to, amount);
    }

    // -------------------------------------------------------------------------
    // The cap: an issuer must not be able to dilute a bond after it is posted
    // -------------------------------------------------------------------------

    function test_SupplyCannotExceedTheCap() public {
        _mint(agent, CAP);
        assertEq(swarm.totalSupply(), CAP);

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(SwarmToken.CapExceeded.selector, 1, 0));
        swarm.mint(agent, 1);
    }

    /// @dev The cap is immutable. If an owner could raise it, every posted bond could be
    ///      diluted to nothing the moment an agent stood to be slashed.
    function test_TheCapIsImmutable() public view {
        assertEq(swarm.cap(), CAP);
        // No setter exists; this asserts the surface rather than a behaviour. The absence is
        // the property, and a future signature change here fails the compile.
    }

    function test_OnlyTheOwnerCanIssue() public {
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, outsider));
        swarm.mint(outsider, 1 ether);
    }

    function test_BurningLowersSupplyAndFreesCapHeadroom() public {
        _mint(agent, CAP);

        vm.prank(agent);
        swarm.burn(10 ether);

        assertEq(swarm.totalSupply(), CAP - 10 ether);

        // Headroom returns, which is correct: the cap bounds supply in circulation, not the
        // total ever issued.
        vm.prank(owner);
        swarm.mint(agent, 10 ether);
        assertEq(swarm.totalSupply(), CAP);
    }

    // -------------------------------------------------------------------------
    // Cohort funding
    // -------------------------------------------------------------------------

    /// @dev Every agent in a cohort must start from the same bond, or the operator's funding
    ///      order silently biases weight before a single round has run.
    function test_FundAgentsGivesEveryAgentTheSameBond() public {
        address[] memory agents = new address[](4);
        for (uint256 i; i < 4; ++i) agents[i] = makeAddr(string.concat("a", vm.toString(i)));

        vm.prank(owner);
        swarm.fundAgents(agents, 100 ether);

        for (uint256 i; i < 4; ++i) {
            assertEq(swarm.balanceOf(agents[i]), 100 ether, "equal bonds");
        }
        assertEq(swarm.totalSupply(), 400 ether);
    }

    function test_FundAgentsRespectsTheCap() public {
        _mint(agent, CAP - 150 ether);

        address[] memory agents = new address[](2);
        agents[0] = makeAddr("x");
        agents[1] = makeAddr("y");

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(SwarmToken.CapExceeded.selector, 100 ether, 50 ether));
        swarm.fundAgents(agents, 100 ether);
    }

    // -------------------------------------------------------------------------
    // Redemption: what makes the bond real
    // -------------------------------------------------------------------------

    function test_RedeemPaysTheQuotedBotAndBurnsTheStake() public {
        _mint(agent, 1_000 ether);
        vm.deal(address(this), 1 ether);
        redeemer.fund{value: 1 ether}();

        uint256 owed = redeemer.quote(1_000 ether);
        assertEq(owed, 0.1 ether, "1000 SWARM at 0.0001 BOT each");

        vm.startPrank(agent);
        swarm.approve(address(redeemer), type(uint256).max);
        redeemer.redeem(1_000 ether);
        vm.stopPrank();

        assertEq(agent.balance, owed, "BOT received");
        assertEq(swarm.balanceOf(agent), 0, "stake burned");
        assertEq(swarm.totalSupply(), 0, "supply fell, so backing per token did not");
    }

    /// @dev The floor is only as deep as the balance, and the contract says so rather than
    ///      partially filling. A silent partial fill would let a holder believe a bond is
    ///      backed when it is not.
    function test_RedeemRevertsRatherThanPartiallyFilling() public {
        _mint(agent, 1_000 ether);
        vm.deal(address(this), 0.05 ether);
        redeemer.fund{value: 0.05 ether}();

        vm.startPrank(agent);
        swarm.approve(address(redeemer), type(uint256).max);
        vm.expectRevert(
            abi.encodeWithSelector(SwarmRedeemer.InsufficientBacking.selector, 0.1 ether, 0.05 ether)
        );
        redeemer.redeem(1_000 ether);
        vm.stopPrank();

        assertEq(swarm.balanceOf(agent), 1_000 ether, "nothing burned on a refused redemption");
    }

    /// @dev The rate is immutable, so an operator cannot devalue a posted bond retroactively.
    function test_TheRateIsImmutable() public view {
        assertEq(redeemer.rateWeiPerToken(), RATE);
    }

    // -------------------------------------------------------------------------
    // backingBps: the number the interface must show instead of a claim
    // -------------------------------------------------------------------------

    function test_BackingIsFullWhenNothingIsIssued() public view {
        assertEq(redeemer.backingBps(), 10_000, "no supply is trivially covered");
    }

    function test_BackingReportsPartialCoverageHonestly() public {
        _mint(agent, 1_000 ether); // needs 0.1 BOT to fully cover
        vm.deal(address(this), 0.025 ether);
        redeemer.fund{value: 0.025 ether}();

        assertEq(redeemer.backingBps(), 2_500, "quarter backed, and says so");
    }

    function test_BackingCapsAtFullyCovered() public {
        _mint(agent, 100 ether);
        vm.deal(address(this), 5 ether);
        redeemer.fund{value: 5 ether}();

        assertEq(redeemer.backingBps(), 10_000, "over-funded still reads as fully backed");
    }

    /// @dev Issuing more $SWARM against the same BOT dilutes coverage, and the number moves.
    ///      This is the failure an integrator should be able to see coming.
    function test_IssuingMoreStakeDilutesReportedBacking() public {
        _mint(agent, 1_000 ether);
        vm.deal(address(this), 0.1 ether);
        redeemer.fund{value: 0.1 ether}();
        assertEq(redeemer.backingBps(), 10_000);

        _mint(agent, 3_000 ether);
        assertEq(redeemer.backingBps(), 2_500, "coverage fell as supply grew");
    }

    // -------------------------------------------------------------------------
    // Operator power, and giving it up
    // -------------------------------------------------------------------------

    /// @dev Until backing is locked, the operator can pull the floor out from under every
    ///      posted bond. That is a real trust assumption and the test states it plainly.
    function test_OwnerCanWithdrawBackingUntilItIsLocked() public {
        vm.deal(address(this), 1 ether);
        redeemer.fund{value: 1 ether}();

        vm.prank(owner);
        redeemer.withdraw(owner, 1 ether);
        assertEq(owner.balance, 1 ether);
        assertEq(address(redeemer).balance, 0, "the floor can be removed before locking");
    }

    function test_LockingBackingIsOneWayAndPermanent() public {
        vm.deal(address(this), 1 ether);
        redeemer.fund{value: 1 ether}();

        vm.prank(owner);
        redeemer.lockBacking();
        assertTrue(redeemer.backingLocked());

        vm.prank(owner);
        vm.expectRevert(SwarmRedeemer.BackingIsLocked.selector);
        redeemer.withdraw(owner, 1 ether);

        // Locked backing must still be redeemable by holders — locking protects the floor,
        // it does not freeze it.
        _mint(agent, 1_000 ether);
        vm.startPrank(agent);
        swarm.approve(address(redeemer), type(uint256).max);
        redeemer.redeem(1_000 ether);
        vm.stopPrank();
        assertEq(agent.balance, 0.1 ether, "holders can still exit after a lock");
    }

    function test_AnyoneCanDeepenTheFloorWithoutPermission() public {
        vm.deal(outsider, 1 ether);
        vm.prank(outsider);
        redeemer.fund{value: 1 ether}();
        assertEq(address(redeemer).balance, 1 ether);

        // A plain transfer works too, so a funding script cannot miss by using the wrong call.
        vm.deal(outsider, 1 ether);
        vm.prank(outsider);
        (bool ok,) = payable(address(redeemer)).call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(address(redeemer).balance, 2 ether);
    }
}
