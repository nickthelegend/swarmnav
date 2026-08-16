// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";

contract AgentRegistryTest is Base {
    // -------------------------------------------------------------------------
    // Registration and stake
    // -------------------------------------------------------------------------

    function test_RegisterBondsStakeAndSetsBootstrapReputation() public {
        address agent = _newAgent("a", MIN_STAKE);
        IAgentRegistry.Agent memory a = registry.getAgent(agent);

        assertEq(a.stake, MIN_STAKE, "bond recorded");
        assertEq(a.reputation, registry.repBootstrap(), "starts at the bootstrap floor");
        assertTrue(a.active, "active on registration");
        assertEq(registry.totalStaked(), MIN_STAKE, "accounting updated");
        assertEq(swarm.balanceOf(address(registry)), MIN_STAKE, "contract actually holds the bond");
    }

    function test_CannotRegisterTwice() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(agent);
        vm.expectRevert(AgentRegistry.AlreadyRegistered.selector);
        registry.register("ipfs://again", MIN_STAKE);
    }

    function test_AddStakeIncreasesWeight() public {
        address agent = _newAgent("a", MIN_STAKE);
        uint256 before = registry.weightOf(agent);

        vm.prank(agent);
        registry.addStake(3 ether);

        assertEq(_stake(agent), MIN_STAKE + 3 ether, "stake grew");
        assertEq(registry.weightOf(agent), before * 4, "weight is linear in stake");
    }

    /// @dev The accounting invariant that keeps slashing honest:
    ///      balance == totalStaked + slashPool, always.
    function test_BalanceInvariantHoldsAcrossSlashAndReward() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, 5_000_000e18));

        assertEq(
            swarm.balanceOf(address(registry)),
            registry.totalStaked() + registry.slashPool(),
            "every wei is accounted for in exactly one bucket"
        );
    }

    // -------------------------------------------------------------------------
    // Unbonding
    // -------------------------------------------------------------------------

    function test_UnbondingZeroesWeightImmediately() public {
        address agent = _newAgent("a", MIN_STAKE);
        assertGt(registry.weightOf(agent), 0);

        vm.prank(agent);
        registry.requestUnbond();

        assertEq(registry.weightOf(agent), 0, "an exiting agent has no say");
        assertFalse(registry.isActive(agent), "and leaves the active set");
        assertEq(registry.activeAgentCount(), 0);
    }

    function test_CannotWithdrawBeforeTheUnbondingPeriodElapses() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(agent);
        registry.requestUnbond();

        vm.prank(agent);
        vm.expectRevert();
        registry.withdraw();
    }

    function test_WithdrawReturnsTheBondAfterUnbonding() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(agent);
        registry.requestUnbond();

        vm.warp(block.timestamp + UNBONDING + 1);
        uint256 before = swarm.balanceOf(agent);

        vm.prank(agent);
        registry.withdraw();

        assertEq(swarm.balanceOf(agent), before + MIN_STAKE, "bond returned in full");
        assertEq(registry.totalStaked(), 0, "accounting cleared");
    }

    function test_CancelUnbondRestoresTheAgent() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(agent);
        registry.requestUnbond();
        vm.prank(agent);
        registry.cancelUnbond();

        assertTrue(registry.isActive(agent), "back in the active set");
        assertGt(registry.weightOf(agent), 0, "and weighted again");
        assertEq(registry.activeAgentCount(), 1);
    }

    function test_CannotWithdrawWithoutUnbonding() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(agent);
        vm.expectRevert(AgentRegistry.NotUnbonding.selector);
        registry.withdraw();
    }

    // -------------------------------------------------------------------------
    // Reputation dynamics
    // -------------------------------------------------------------------------

    /// @dev Reputation rises asymptotically: each accurate round closes a fixed fraction of the
    ///      remaining gap, so influence is earned over many rounds rather than bought in one.
    function test_ReputationRisesSlowlyAndAsymptotically() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);

        uint64 r0 = _reputation(agents[0]);
        _matureAgents(agents, 1);
        uint64 r1 = _reputation(agents[0]);
        _matureAgents(agents, 1);
        uint64 r2 = _reputation(agents[0]);

        assertGt(r1, r0, "accuracy is rewarded");
        assertGt(r2, r1, "and keeps compounding");
        assertLt(r2 - r1, r1 - r0, "but with diminishing returns");
        assertLt(r2, registry.REP_MAX(), "never exceeds the ceiling");
    }

    /// @dev And falls fast. Down quickly, up slowly, is what makes a track record meaningful.
    function test_ReputationFallsFasterThanItRises() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        _matureAgents(agents, 10);

        uint64 peak = _reputation(agents[3]);
        uint64 gainPerRound = peak / 10;

        // One bad round.
        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, 9_000_000e18));
        uint64 afterLie = _reputation(agents[3]);

        assertApproxEqAbs(afterLie, peak / 2, 2, "an outlier round halves reputation");
        assertGt(peak - afterLie, gainPerRound, "one lie costs more than one honest round earns");
    }

    function test_ReputationNeverFallsBelowTheFloor() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);

        // Repeatedly punish the same agent.
        for (uint256 i; i < 12; ++i) {
            _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE * 4));
            // Keep it above the minimum bond so it stays eligible.
            vm.prank(agents[3]);
            registry.addStake(5 ether);
            vm.deal(agents[3], 100 ether);
        }

        assertGe(_reputation(agents[3]), registry.repFloor(), "floor is respected");
    }

    // -------------------------------------------------------------------------
    // Slashing side effects
    // -------------------------------------------------------------------------

    /// @dev An agent slashed under the minimum bond loses its seat until it tops back up,
    ///      so a repeatedly-wrong agent cannot keep voting on fumes.
    function test_SlashingBelowMinimumBondEjectsTheAgent() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);

        // A 50%+ deviation triggers the maximum 50% slash, dropping it under the bond floor.
        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE * 10));

        assertLt(_stake(agents[3]), MIN_STAKE, "bond fell below the minimum");
        assertFalse(registry.isActive(agents[3]), "so the seat is forfeited");
        assertEq(registry.weightOf(agents[3]), 0, "and it carries no weight");
        assertEq(registry.activeAgentCount(), 3, "active set shrank");
    }

    /// @dev Ejection is a suspension, not a ban: re-bonding above the minimum restores the seat.
    ///      Crucially it does NOT restore reputation, so the agent comes back with the influence
    ///      its record earned rather than buying a clean slate.
    function test_EjectedAgentCanReturnByToppingUpButKeepsItsDamagedReputation() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE * 10));

        assertFalse(registry.isActive(agents[3]), "slashed under the bond floor");
        uint64 damagedRep = _reputation(agents[3]);

        vm.prank(agents[3]);
        registry.addStake(5 ether);

        assertTrue(registry.isActive(agents[3]), "re-bonding restores the seat");
        assertGt(registry.weightOf(agents[3]), 0, "and eligibility to submit");
        assertEq(_reputation(agents[3]), damagedRep, "but buys no reputation back");
    }

    function test_SlashedFundsRewardTheAccurateAgents() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        uint256 poolBefore = registry.slashPool();

        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE * 2));

        for (uint256 i; i < 3; ++i) {
            assertGt(_stake(agents[i]), MIN_STAKE, "accurate agents were paid");
        }
        assertLt(_stake(agents[3]), MIN_STAKE, "from the outlier's bond");
        assertGe(registry.slashPool(), poolBefore, "residual dust stays in the pool");
    }

    // -------------------------------------------------------------------------
    // Active set bookkeeping
    // -------------------------------------------------------------------------

    function test_ActiveSetTracksMembershipCorrectlyUnderChurn() public {
        address[] memory agents = _newAgents(5, MIN_STAKE);
        assertEq(registry.activeAgentCount(), 5);

        // Remove one from the middle, exercising the swap-and-pop path.
        vm.prank(agents[2]);
        registry.requestUnbond();
        assertEq(registry.activeAgentCount(), 4);

        address[] memory active = registry.activeAgents();
        for (uint256 i; i < active.length; ++i) {
            assertTrue(active[i] != agents[2], "removed agent must not linger in the set");
        }

        vm.prank(agents[2]);
        registry.cancelUnbond();
        assertEq(registry.activeAgentCount(), 5, "and comes back exactly once");

        // No duplicates.
        active = registry.activeAgents();
        for (uint256 i; i < active.length; ++i) {
            for (uint256 j = i + 1; j < active.length; ++j) {
                assertTrue(active[i] != active[j], "no duplicate entries");
            }
        }
    }

    function test_AllAgentsEnumerationIncludesInactiveOnes() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        vm.prank(agents[0]);
        registry.requestUnbond();

        assertEq(registry.allAgentCount(), 3, "history keeps every agent that ever registered");
        assertEq(registry.activeAgentCount(), 2, "while the active set reflects the present");
    }

    // -------------------------------------------------------------------------
    // Access control and administration
    // -------------------------------------------------------------------------

    function test_OnlyConsensusCanMoveReputation() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(makeAddr("attacker"));
        vm.expectRevert(AgentRegistry.NotConsensus.selector);
        registry.recordRound(agent, true, true);
    }

    function test_OnlyConsensusCanCreditFromPool() public {
        address agent = _newAgent("a", MIN_STAKE);
        vm.prank(makeAddr("attacker"));
        vm.expectRevert(AgentRegistry.NotConsensus.selector);
        registry.creditFromPool(agent, 1 ether);
    }

    function test_OnlyOwnerCanChangeParameters() public {
        vm.prank(makeAddr("attacker"));
        vm.expectRevert();
        registry.setMinStake(1 wei);
    }

    function test_ReputationParamsAreValidated() public {
        vm.prank(owner);
        vm.expectRevert(AgentRegistry.InvalidReputationParams.selector);
        registry.setReputationParams(20_000, 50, 800, 5_000, 1_000); // bootstrap above ceiling
    }

    function test_OwnerCanSweepResidualSlashPool() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, BASE_PRICE * 2));

        uint256 pool = registry.slashPool();
        vm.assume(pool > 0);

        address treasury = makeAddr("treasury");
        vm.prank(owner);
        registry.sweepPool(treasury, pool);

        assertEq(swarm.balanceOf(treasury), pool, "dust recovered");
        assertEq(registry.slashPool(), 0);
        assertEq(swarm.balanceOf(address(registry)), registry.totalStaked(), "invariant still holds");
    }

    function test_ActiveSetIsCapped() public {
        uint256 cap = registry.MAX_ACTIVE_AGENTS();
        for (uint256 i; i < cap; ++i) {
            _newAgent(string.concat("cap", vm.toString(i)), MIN_STAKE);
        }
        assertEq(registry.activeAgentCount(), cap);

        address overflow = makeAddr("overflow");
        vm.deal(overflow, 10 ether);
        vm.prank(overflow);
        vm.expectRevert(AgentRegistry.ActiveSetFull.selector);
        registry.register("ipfs://overflow", MIN_STAKE);
    }
}
