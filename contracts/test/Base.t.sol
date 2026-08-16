// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {AgentRegistry} from "../src/AgentRegistry.sol";
import {ConsensusRound} from "../src/ConsensusRound.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {SwarmToken} from "../src/SwarmToken.sol";
import {IConsensusRound} from "../src/interfaces/IConsensusRound.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";

/// @notice Shared fixture: a wired SwarmNAV deployment plus helpers for driving rounds.
abstract contract Base is Test {
    AgentRegistry internal registry;
    ConsensusRound internal consensus;
    PriceFeed internal feed;
    SwarmToken internal swarm;

    address internal owner = makeAddr("owner");

    // The demo asset: a tokenized commercial property with no continuous market.
    bytes32 internal constant ASSET = keccak256("SWARMNAV:RE:US-TX-AUSTIN-OFFICE-001");

    uint256 internal constant MIN_STAKE = 1 ether;
    uint64 internal constant UNBONDING = 3 days;
    uint64 internal constant COMMIT_WINDOW = 300;
    uint64 internal constant REVEAL_WINDOW = 300;
    uint64 internal constant MAX_AGE = 1 days;

    uint32 internal constant MAX_DEVIATION_BPS = 1_000; // 10% per round circuit breaker
    uint32 internal constant OUTLIER_BPS = 1_000; // 10% from median before slashing
    uint32 internal constant MIN_QUORUM = 3;

    uint256 internal constant DISPUTE_BOND = 0.5 ether;

    // A plausible valuation for the demo asset, 18 decimals, USD.
    uint256 internal constant BASE_PRICE = 1_950_000e18;

    /// @dev Generous enough that no test bumps the cap by accident; the cap's own behaviour
    ///      is tested directly in SwarmToken.t.sol rather than incidentally everywhere.
    uint256 internal constant SWARM_CAP = 1_000_000_000 ether;

    uint256 private saltNonce;
    uint256 private agentSeq;

    function setUp() public virtual {
        feed = new PriceFeed(owner, DISPUTE_BOND);
        swarm = new SwarmToken(owner, SWARM_CAP);
        registry = new AgentRegistry(owner, swarm, MIN_STAKE, UNBONDING);
        consensus = new ConsensusRound(owner, address(registry), address(feed), COMMIT_WINDOW, REVEAL_WINDOW);

        vm.startPrank(owner);
        registry.setConsensus(address(consensus));
        feed.setConsensus(address(consensus));
        consensus.registerAsset(
            ASSET, "Austin TX Class-B office, 42,000 sqft", MAX_AGE, MAX_DEVIATION_BPS, OUTLIER_BPS, MIN_QUORUM
        );
        vm.stopPrank();

        // Start well past zero so timestamp arithmetic in the feed never underflows.
        vm.warp(1_700_000_000);
    }

    // -------------------------------------------------------------------------
    // Agent helpers
    // -------------------------------------------------------------------------

    function _newAgent(string memory name, uint256 stake) internal returns (address agent) {
        agent = makeAddr(name);
        _giveSwarm(agent, stake + 100 ether);
        vm.prank(agent);
        registry.register(string.concat("ipfs://agent/", name), stake);
    }

    /// @dev Mints $SWARM and pre-approves the registry, which is the two-step an agent
    ///      operator does once before bonding. Tests care about what happens after that.
    function _giveSwarm(address who, uint256 amount) internal {
        vm.prank(owner);
        swarm.mint(who, amount);
        vm.prank(who);
        swarm.approve(address(registry), type(uint256).max);
    }

    /// @dev Names are drawn from a monotonic counter so two cohorts in the same test never
    ///      collide on an address.
    function _newAgents(uint256 count, uint256 stake) internal returns (address[] memory agents) {
        agents = new address[](count);
        for (uint256 i; i < count; ++i) {
            agents[i] = _newAgent(string.concat("agent", vm.toString(agentSeq++)), stake);
        }
    }

    function _salt() internal returns (bytes32) {
        return keccak256(abi.encode("salt", saltNonce++));
    }

    // -------------------------------------------------------------------------
    // Round helpers
    // -------------------------------------------------------------------------

    function _openRound() internal returns (uint256 roundId) {
        roundId = consensus.openRound(ASSET);
    }

    function _commit(address agent, uint256 roundId, uint256 price, bytes32 salt) internal {
        // Resolve the hash before pranking: `commitmentHash` is itself an external call and
        // would otherwise consume the prank, sending `commit` from the test contract.
        bytes32 commitment = consensus.commitmentHash(roundId, agent, price, salt);
        vm.prank(agent);
        consensus.commit(roundId, commitment);
    }

    function _reveal(address agent, uint256 roundId, uint256 price, bytes32 salt) internal {
        vm.prank(agent);
        consensus.reveal(roundId, price, salt, keccak256(abi.encode("sources", agent, price)));
    }

    /// @notice Drives a complete round: open, everyone commits, everyone reveals, finalize.
    function _runRound(address[] memory agents, uint256[] memory prices) internal returns (uint256 roundId) {
        require(agents.length == prices.length, "length mismatch");

        roundId = _openRound();

        bytes32[] memory salts = new bytes32[](agents.length);
        for (uint256 i; i < agents.length; ++i) {
            salts[i] = _salt();
            _commit(agents[i], roundId, prices[i], salts[i]);
        }

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        for (uint256 i; i < agents.length; ++i) {
            _reveal(agents[i], roundId, prices[i], salts[i]);
        }

        consensus.finalize(roundId);
    }

    /// @notice Runs `count` rounds where every agent submits the same price, so all of them
    ///         are scored accurate and their reputation climbs. Used to build a "proven"
    ///         agent set before testing how a newcomer interacts with it.
    function _matureAgents(address[] memory agents, uint256 count) internal {
        for (uint256 r; r < count; ++r) {
            uint256[] memory prices = new uint256[](agents.length);
            for (uint256 i; i < agents.length; ++i) {
                prices[i] = BASE_PRICE;
            }
            _runRound(agents, prices);
        }
    }

    // -------------------------------------------------------------------------
    // Assertions / utilities
    // -------------------------------------------------------------------------

    function _price(uint256 roundId) internal view returns (uint256) {
        return consensus.getRound(roundId).finalPrice;
    }

    function _rawMedian(uint256 roundId) internal view returns (uint256) {
        return consensus.getRound(roundId).rawMedian;
    }

    function _stake(address agent) internal view returns (uint256) {
        return registry.getAgent(agent).stake;
    }

    function _reputation(address agent) internal view returns (uint64) {
        return registry.getAgent(agent).reputation;
    }

    function _uints(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory out) {
        out = new uint256[](3);
        out[0] = a;
        out[1] = b;
        out[2] = c;
    }

    function _uints(uint256 a, uint256 b, uint256 c, uint256 d) internal pure returns (uint256[] memory out) {
        out = new uint256[](4);
        out[0] = a;
        out[1] = b;
        out[2] = c;
        out[3] = d;
    }

    /// @dev Arithmetic mean, used only to demonstrate what the median is protecting against.
    function _mean(uint256[] memory xs) internal pure returns (uint256 sum) {
        for (uint256 i; i < xs.length; ++i) {
            sum += xs[i];
        }
        sum /= xs.length;
    }

    function _absDiffBps(uint256 a, uint256 b) internal pure returns (uint256) {
        uint256 diff = a > b ? a - b : b - a;
        return (diff * 10_000) / b;
    }
}
