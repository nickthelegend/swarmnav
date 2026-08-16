// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";

import {AgentRegistry} from "../src/AgentRegistry.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";
import {SwarmToken} from "../src/SwarmToken.sol";
import {WeightedMedian} from "../src/libraries/WeightedMedian.sol";

/**
 * @notice Drives the registry through random sequences of the operations a real agent can
 *         perform, so the invariants below are tested against orderings nobody thought to
 *         write a unit test for.
 *
 * @dev The handler owns every call. Bounding inputs here rather than letting the fuzzer
 *      pass absurd values is deliberate: an unbounded `amount` spends the whole run on
 *      reverts, and a test that mostly reverts is a test that mostly proves nothing.
 */
contract RegistryHandler is Test {
    AgentRegistry public registry;
    SwarmToken public swarm;
    address public owner;
    address public consensus;

    address[] public actors;
    uint256 public ghostSlashed;
    uint256 public ghostRewarded;

    constructor(AgentRegistry registry_, SwarmToken swarm_, address owner_, address consensus_) {
        registry = registry_;
        swarm = swarm_;
        owner = owner_;
        consensus = consensus_;

        for (uint256 i; i < 6; ++i) {
            address a = address(uint160(uint256(keccak256(abi.encode("actor", i)))));
            actors.push(a);
            vm.prank(owner);
            swarm.mint(a, 10_000 ether);
            vm.prank(a);
            swarm.approve(address(registry), type(uint256).max);
        }
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function register(uint256 who, uint256 amount) external {
        address a = _actor(who);
        amount = bound(amount, 1 ether, 500 ether);
        if (swarm.balanceOf(a) < amount) return;
        vm.prank(a);
        try registry.register("ipfs://fuzz", amount) {} catch {}
    }

    function addStake(uint256 who, uint256 amount) external {
        address a = _actor(who);
        amount = bound(amount, 1, 200 ether);
        if (swarm.balanceOf(a) < amount) return;
        vm.prank(a);
        try registry.addStake(amount) {} catch {}
    }

    function requestUnbond(uint256 who) external {
        vm.prank(_actor(who));
        try registry.requestUnbond() {} catch {}
    }

    function cancelUnbond(uint256 who) external {
        vm.prank(_actor(who));
        try registry.cancelUnbond() {} catch {}
    }

    function withdraw(uint256 who, uint256 warp) external {
        vm.warp(block.timestamp + bound(warp, 0, 5 days));
        vm.prank(_actor(who));
        try registry.withdraw() {} catch {}
    }

    function slash(uint256 who, uint256 amount) external {
        address a = _actor(who);
        amount = bound(amount, 0, 100 ether);
        vm.prank(consensus);
        try registry.slash(a, amount, "fuzz") returns (uint256 slashed) {
            ghostSlashed += slashed;
        } catch {}
    }

    function creditFromPool(uint256 who, uint256 amount) external {
        address a = _actor(who);
        amount = bound(amount, 0, registry.slashPool());
        vm.prank(consensus);
        try registry.creditFromPool(a, amount) {
            ghostRewarded += amount;
        } catch {}
    }

    function recordRound(uint256 who, bool accurate, bool participated) external {
        vm.prank(consensus);
        try registry.recordRound(_actor(who), accurate, participated) {} catch {}
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }
}

/**
 * @notice The properties that must hold no matter what order anything happens in.
 *
 * @dev The README claims stake is conserved. A single unit test asserting it after one
 *      scripted sequence is not that claim — this is. Each invariant below is the property
 *      a reader would want to check before trusting a bond with money.
 */
contract InvariantsTest is StdInvariant, Test {
    AgentRegistry internal registry;
    SwarmToken internal swarm;
    RegistryHandler internal handler;

    address internal owner = makeAddr("owner");
    address internal consensus = makeAddr("consensus");

    function setUp() public {
        swarm = new SwarmToken(owner, 1_000_000_000 ether);
        registry = new AgentRegistry(owner, swarm, 1 ether, 3 days);

        vm.prank(owner);
        registry.setConsensus(consensus);

        handler = new RegistryHandler(registry, swarm, owner, consensus);
        targetContract(address(handler));
        vm.warp(1_700_000_000);
    }

    /**
     * The accounting identity everything else rests on: every token the registry holds is
     * either bonded to an agent or sitting in the slash pool. If this can be broken, value
     * can be created or destroyed inside the contract.
     */
    function invariant_TokensHeldEqualStakePlusPool() public view {
        assertEq(
            swarm.balanceOf(address(registry)),
            registry.totalStaked() + registry.slashPool(),
            "registry holds exactly what it accounts for"
        );
    }

    /// @dev A pool larger than everything ever staked would mean slashing minted value.
    function invariant_SlashPoolNeverExceedsWhatWasSlashed() public view {
        assertLe(registry.slashPool(), handler.ghostSlashed(), "pool cannot exceed total slashed");
    }

    /// @dev Reputation drives weight, so an out-of-range value would corrupt consensus.
    function invariant_ReputationStaysWithinBounds() public view {
        uint64 floor_ = registry.repFloor();
        for (uint256 i; i < handler.actorCount(); ++i) {
            IAgentRegistry.Agent memory a = registry.getAgent(handler.actors(i));
            if (a.registeredAt == 0) continue;
            assertLe(a.reputation, registry.REP_MAX(), "reputation above ceiling");
            assertGe(a.reputation, floor_, "reputation below floor");
        }
    }

    /// @dev The active set is iterated during finalize; an unbounded set would make a round
    ///      un-finalizable at any gas limit.
    function invariant_ActiveSetStaysBounded() public view {
        assertLe(registry.activeAgentCount(), registry.MAX_ACTIVE_AGENTS(), "active set bounded");
    }

    /// @dev Every active agent must meet the bond floor, or weight is being granted to an
    ///      agent with nothing at risk — which is the whole thing the system prevents.
    function invariant_EveryActiveAgentMeetsMinimumStake() public view {
        address[] memory active = registry.activeAgents();
        uint256 min = registry.minStake();
        for (uint256 i; i < active.length; ++i) {
            IAgentRegistry.Agent memory a = registry.getAgent(active[i]);
            assertGe(a.stake, min, "active agent below minimum bond");
        }
    }

    /// @dev An agent on its way out must carry no consensus weight, or it could cast one
    ///      last vote it can no longer be punished for.
    function invariant_UnbondingAgentsAreNotActive() public view {
        for (uint256 i; i < handler.actorCount(); ++i) {
            address who = handler.actors(i);
            IAgentRegistry.Agent memory a = registry.getAgent(who);
            if (a.unbondingAt != 0) assertFalse(a.active, "unbonding agent still active");
        }
    }
}

/**
 * @notice The median library, fuzzed against a reference implementation written a
 *         completely different way.
 *
 * @dev A unit test proves the library agrees with the numbers the author expected. This
 *      proves it agrees with an independent definition of what a weighted median is, over
 *      inputs nobody chose.
 */
contract WeightedMedianFuzzTest is Test {
    /// @dev Deliberately naive: sort by insertion, walk the cumulative weight. Slow and
    ///      obviously correct, which is exactly what a reference is for.
    function _referenceMedian(uint256[] memory values, uint256[] memory weights)
        internal
        pure
        returns (uint256)
    {
        uint256 n = values.length;
        for (uint256 i = 1; i < n; ++i) {
            uint256 v = values[i];
            uint256 w = weights[i];
            uint256 j = i;
            while (j > 0 && values[j - 1] > v) {
                values[j] = values[j - 1];
                weights[j] = weights[j - 1];
                --j;
            }
            values[j] = v;
            weights[j] = w;
        }

        uint256 total;
        for (uint256 i; i < n; ++i) total += weights[i];

        uint256 running;
        for (uint256 i; i < n; ++i) {
            running += weights[i];
            if (running * 2 >= total) return values[i];
        }
        return values[n - 1];
    }

    function testFuzz_MatchesAnIndependentImplementation(uint256[8] memory rawV, uint256[8] memory rawW)
        public
        pure
    {
        uint256[] memory values = new uint256[](8);
        uint256[] memory weights = new uint256[](8);
        uint256[] memory refV = new uint256[](8);
        uint256[] memory refW = new uint256[](8);

        for (uint256 i; i < 8; ++i) {
            values[i] = bound(rawV[i], 1, 1_000_000 ether);
            weights[i] = bound(rawW[i], 1, 1_000_000 ether);
            refV[i] = values[i];
            refW[i] = weights[i];
        }

        assertEq(
            WeightedMedian.compute(values, weights),
            _referenceMedian(refV, refW),
            "library disagrees with the reference"
        );
    }

    /// @dev The result must be one of the submitted values — a median interpolates nothing.
    function testFuzz_ResultIsAlwaysOneOfTheInputs(uint256[5] memory rawV, uint256[5] memory rawW)
        public
        pure
    {
        uint256[] memory values = new uint256[](5);
        uint256[] memory weights = new uint256[](5);
        for (uint256 i; i < 5; ++i) {
            values[i] = bound(rawV[i], 1, 1e30);
            weights[i] = bound(rawW[i], 1, 1e30);
        }

        uint256 m = WeightedMedian.compute(values, weights);
        bool found;
        for (uint256 i; i < 5; ++i) if (values[i] == m) found = true;
        assertTrue(found, "median must be a submitted value");
    }

    /// @dev The property that makes the median the right choice: one agent, however large
    ///      its value, cannot drag the result past the majority-weight point.
    function testFuzz_AnOutlierCannotMoveTheMedianBeyondTheHonestCluster(uint256 outlier) public pure {
        outlier = bound(outlier, 1e24, 1e30);

        uint256[] memory values = new uint256[](5);
        uint256[] memory weights = new uint256[](5);
        for (uint256 i; i < 4; ++i) {
            values[i] = 6_000 ether + i * 10 ether; // an honest cluster
            weights[i] = 100 ether;
        }
        values[4] = outlier;
        weights[4] = 100 ether; // equal weight, still cannot win

        uint256 m = WeightedMedian.compute(values, weights);
        assertLe(m, values[3], "an outlier moved the median out of the cluster");
    }
}
