// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {IConsensusRound} from "../src/interfaces/IConsensusRound.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {PriceFeed} from "../src/PriceFeed.sol";

/// @notice One test per failure mode SwarmNAV claims to defend against.
/// @dev Section references map to the design document. If a claim in the README is not
///      demonstrated by a test in this file, the claim should be removed from the README.
contract AdversarialTest is Base {
    // =========================================================================
    // 3.1  A single agent hallucinates or is simply wrong
    // =========================================================================

    /// @dev The median is a rank statistic, so one absurd submission shifts the answer by one
    ///      rank position instead of dragging it proportionally. This test measures both, so
    ///      the size of the difference is visible rather than asserted in the abstract.
    function test_3_1_HallucinatingAgentBarelyMovesConsensus() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);

        // Three researched estimates, and one agent that invented a number an order of
        // magnitude too high.
        uint256[] memory prices = _uints(1_800_000e18, 2_100_000e18, 1_950_000e18, 20_000_000e18);

        uint256 roundId = _runRound(agents, prices);
        uint256 consensusPrice = _price(roundId);

        // Honest-only median would have been 1.95M. The hallucination moved it under 4%.
        assertEq(consensusPrice, 2_025_000e18, "median should sit between the honest estimates");
        assertLt(_absDiffBps(consensusPrice, 1_950_000e18), 500, "median moved more than 5%");

        // The same inputs under a mean would have produced 6.46M: a 231% error.
        uint256 mean = _mean(prices);
        assertGt(_absDiffBps(mean, 1_950_000e18), 20_000, "sanity: the mean really is destroyed");
        assertGt(mean, consensusPrice * 3, "median must be dramatically more robust than mean");

        // And the hallucinating agent paid for it.
        assertLt(_stake(agents[3]), MIN_STAKE, "hallucinating agent should have been slashed");
    }

    // =========================================================================
    // 3.2  An agent is malicious, not merely wrong
    // =========================================================================

    /// @dev Slashing scales with distance from consensus, so lying is priced rather than
    ///      merely forbidden. An agent 40% away from a 10% threshold loses 30% of its bond.
    function test_3_2_MaliciousAgentSlashedProportionally() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);

        // Three agents agree on 2.0M. The fourth tries to mark the asset up 40% so it can
        // borrow against inflated collateral.
        uint256[] memory prices = _uints(2_000_000e18, 2_000_000e18, 2_000_000e18, 2_800_000e18);

        uint256 stakeBefore = _stake(agents[3]);
        uint256 roundId = _runRound(agents, prices);

        assertEq(_price(roundId), 2_000_000e18, "attacker must not move the price");

        // deviation 4000bps, threshold 1000bps, slope 1:1 => 3000bps = 30% of the bond.
        uint256 expectedSlash = (stakeBefore * 3_000) / 10_000;
        assertEq(_stake(agents[3]), stakeBefore - expectedSlash, "slash should be 30% of bond");

        // The honest agents were paid out of the attacker's bond, so attacking funds defence.
        assertGt(_stake(agents[0]), MIN_STAKE, "accurate agents should be rewarded from the slash pool");
    }

    /// @dev A worse lie costs more, up to the per-round ceiling. Establishes monotonicity.
    function test_3_2_WorseLieCostsMore() public {
        address[] memory a = _newAgents(4, MIN_STAKE);
        _runRound(a, _uints(2_000_000e18, 2_000_000e18, 2_000_000e18, 2_400_000e18)); // 20% off
        uint256 mildSlash = MIN_STAKE - _stake(a[3]);

        address[] memory b = _newAgents(4, MIN_STAKE);
        // Fresh deployment state is not available, so use a second cohort on a new round.
        _runRound(b, _uints(2_000_000e18, 2_000_000e18, 2_000_000e18, 3_000_000e18)); // 50% off
        uint256 severeSlash = MIN_STAKE - _stake(b[3]);

        assertGt(severeSlash, mildSlash, "a bigger lie must cost strictly more");
    }

    // =========================================================================
    // 3.3  A coordinated attempt to move the price in a single round
    // =========================================================================

    /// @dev Even when attackers control a majority of consensus weight, the circuit breaker
    ///      bounds how far a single round can move the posted price.
    function test_3_3_CoordinatedAttackBoundedByDeviationCap() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);

        // Round 1 establishes an honest baseline of 2.0M.
        _runRound(agents, _uints(2_000_000e18, 2_000_000e18, 2_000_000e18, 2_000_000e18));

        // Round 2: three of the four agents collude to crash the price 50% so they can
        // liquidate positions cheaply.
        uint256 roundId = _runRound(agents, _uints(1_000_000e18, 1_000_000e18, 1_000_000e18, 2_000_000e18));

        IConsensusRound.Round memory r = consensus.getRound(roundId);

        // The swarm's raw answer really was hijacked...
        assertEq(r.rawMedian, 1_000_000e18, "attackers did control the raw median");
        // ...but the posted price only moved by the 10% cap.
        assertTrue(r.capped, "deviation cap must engage");
        assertEq(r.finalPrice, 1_800_000e18, "posted price limited to -10%");

        // The attack is not free: reaching the real target takes many rounds, during which
        // the dispute window and slashing have time to act.
        assertGt(r.finalPrice, 1_000_000e18 * 17 / 10, "a single round cannot reach the attack target");
    }

    /// @dev The subtle half of the deviation cap, and the reason slashing is judged against the
    ///      RAW median rather than the posted price. When every agent honestly reports a large
    ///      genuine move, the cap still limits the posted price, but nobody may be punished for
    ///      it. Judging against the capped number would slash the entire honest swarm.
    function test_3_3_CapDoesNotSlashHonestAgentsOnLegitimateMove() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        _runRound(agents, _uints(2_000_000e18, 2_000_000e18, 2_000_000e18, 2_000_000e18));

        uint256[] memory stakesBefore = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            stakesBefore[i] = _stake(agents[i]);
        }

        // The property genuinely revalues to 2.5M and every agent independently reports it.
        uint256 roundId = _runRound(agents, _uints(2_500_000e18, 2_500_000e18, 2_500_000e18, 2_500_000e18));

        IConsensusRound.Round memory r = consensus.getRound(roundId);
        assertTrue(r.capped, "cap engages on a legitimate large move too");
        assertEq(r.finalPrice, 2_200_000e18, "posted price limited to +10%");
        assertEq(r.rawMedian, 2_500_000e18, "raw median records what the swarm actually said");

        // The critical assertion: not one honest agent lost stake to the circuit breaker.
        for (uint256 i; i < 4; ++i) {
            assertGe(_stake(agents[i]), stakesBefore[i], "honest agent must not be slashed by the cap");
        }
    }

    // =========================================================================
    // 3.4  A brand new agent tries to skew results immediately
    // =========================================================================

    /// @dev Influence is stake * reputation. A newcomer can buy stake instantly but cannot buy
    ///      reputation, so a rich newcomer still carries almost no weight on day one.
    function test_3_4_NewAgentCannotSkewDespiteLargeStake() public {
        address[] memory proven = _newAgents(3, MIN_STAKE);
        _matureAgents(proven, 15);

        // Every proven agent has earned most of its influence back.
        assertGt(_reputation(proven[0]), 7_000, "15 accurate rounds should build reputation");

        // A newcomer arrives with 10x the bond of any established agent and immediately
        // submits a price 150% above consensus.
        address newcomer = _newAgent("whale-newcomer", 10 * MIN_STAKE);
        assertEq(_reputation(newcomer), 100, "newcomers start near zero influence");

        uint256 provenWeight = registry.weightOf(proven[0]);
        uint256 newcomerWeight = registry.weightOf(newcomer);
        assertLt(newcomerWeight, provenWeight, "10x the stake still buys less weight than a track record");

        address[] memory all = new address[](4);
        all[0] = proven[0];
        all[1] = proven[1];
        all[2] = proven[2];
        all[3] = newcomer;

        uint256 roundId = _runRound(all, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE, 5_000_000e18));

        assertEq(_rawMedian(roundId), BASE_PRICE, "newcomer must not move the median");
        assertLt(_stake(newcomer), 10 * MIN_STAKE, "and it gets slashed for trying");
    }

    // =========================================================================
    // 3.5  Sybil attack: many fake agents controlled by one operator
    // =========================================================================

    /// @dev Weight is LINEAR in stake, which makes splitting a bond across identities exactly
    ///      weight-neutral. Under a concave weight such as sqrt(stake), splitting would have
    ///      INCREASED total influence and actively paid for Sybil attacks.
    function test_3_5_SplittingStakeAcrossIdentitiesGainsNoWeight() public {
        address whole = _newAgent("single-large-agent", 4 * MIN_STAKE);

        address[] memory split = new address[](4);
        for (uint256 i; i < 4; ++i) {
            split[i] = _newAgent(string.concat("sybil", vm.toString(i)), MIN_STAKE);
        }

        uint256 splitWeight;
        for (uint256 i; i < 4; ++i) {
            splitWeight += registry.weightOf(split[i]);
        }

        assertEq(splitWeight, registry.weightOf(whole), "splitting a bond must be weight-neutral");
    }

    /// @dev And each identity costs a full minimum bond, so Sybil-ing is priced per identity.
    function test_3_5_EachSybilIdentityCostsAFullBond() public {
        address attacker = makeAddr("sybil-operator");
        vm.deal(attacker, 100 ether);

        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(AgentRegistry.StakeBelowMinimum.selector, MIN_STAKE - 1, MIN_STAKE)
        );
        registry.register{value: MIN_STAKE - 1}("ipfs://cheap-sybil");
    }

    /// @dev Sybils are strictly worse than one honest agent, because every identity restarts at
    ///      the bootstrap floor while an established agent keeps its earned reputation.
    function test_3_5_SybilsRestartAtBootstrapReputation() public {
        address[] memory proven = _newAgents(3, MIN_STAKE);
        _matureAgents(proven, 10);

        uint256 provenWeight = registry.weightOf(proven[0]);

        // The operator of a proven agent spins up a second identity with an identical bond.
        address sybil = _newAgent("second-identity", MIN_STAKE);

        assertLt(
            registry.weightOf(sybil),
            provenWeight / 10,
            "a fresh identity carries under a tenth of a proven agent's weight"
        );
    }

    // =========================================================================
    // 3.6  An agent goes offline or is censored mid-round
    // =========================================================================

    /// @dev A round settles on whoever showed up, as long as quorum is met.
    function test_3_6_RoundFinalizesWithQuorumWhenAnAgentIsOffline() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        address offline = agents[3];

        uint256 roundId = _openRound();

        bytes32[] memory salts = new bytes32[](3);
        for (uint256 i; i < 3; ++i) {
            salts[i] = _salt();
            _commit(agents[i], roundId, BASE_PRICE, salts[i]);
        }
        // agents[3] never shows up at all.

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);
        for (uint256 i; i < 3; ++i) {
            _reveal(agents[i], roundId, BASE_PRICE, salts[i]);
        }

        uint64 repBefore = _reputation(offline);
        consensus.finalize(roundId);

        assertEq(
            uint8(consensus.roundState(roundId)),
            uint8(IConsensusRound.RoundState.Finalized),
            "round must still settle"
        );
        assertEq(_price(roundId), BASE_PRICE, "price posted from the agents that did participate");

        // The absent agent is not slashed, but its standing decays.
        assertEq(_stake(offline), MIN_STAKE, "absence is not a slashable offence");
        assertLt(_reputation(offline), repBefore, "chronic absence must degrade reputation");
    }

    /// @dev Below quorum, the correct behaviour is to publish nothing rather than publish a
    ///      number backed by too few independent estimates.
    function test_3_6_BelowQuorumPublishesNoPrice() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);

        uint256 roundId = _openRound();
        bytes32 s0 = _salt();
        bytes32 s1 = _salt();
        _commit(agents[0], roundId, BASE_PRICE, s0);
        _commit(agents[1], roundId, BASE_PRICE, s1);

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);
        _reveal(agents[0], roundId, BASE_PRICE, s0);
        _reveal(agents[1], roundId, BASE_PRICE, s1);

        consensus.finalize(roundId);

        assertEq(
            uint8(consensus.roundState(roundId)),
            uint8(IConsensusRound.RoundState.Failed),
            "two reveals is under the quorum of three"
        );
        assertEq(feed.priceHistoryLength(ASSET), 0, "no price may be published without quorum");
    }

    /// @dev Repeated absence compounds: an agent that stops showing up loses influence
    ///      until it is effectively out of the consensus.
    function test_3_6_ChronicAbsenceCompounds() public {
        address[] memory core = _newAgents(3, MIN_STAKE);
        address absentee = _newAgent("absentee", MIN_STAKE);

        uint64 start = _reputation(absentee);
        _matureAgents(core, 8); // absentee is registered and active but never participates

        assertLt(_reputation(absentee), start, "reputation must decay");
        assertLt(
            registry.weightOf(absentee),
            registry.weightOf(core[0]) / 20,
            "an absentee ends up with negligible influence next to participants"
        );
    }

    // =========================================================================
    // 3.7  Was the agent's number ever explainable?
    // =========================================================================

    /// @dev Every reveal carries a hash of the sources and reasoning behind it, so a bad
    ///      valuation can be traced to the material that produced it after the fact.
    function test_3_7_SourceHashIsRecordedAndAuditable() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32 salt = _salt();
        _commit(agents[0], roundId, BASE_PRICE, salt);
        for (uint256 i = 1; i < 3; ++i) {
            _commit(agents[i], roundId, BASE_PRICE, _salt());
        }

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        bytes32 expected = keccak256(abi.encode("sources", agents[0], BASE_PRICE));
        _reveal(agents[0], roundId, BASE_PRICE, salt);

        IConsensusRound.Submission memory s = consensus.getSubmission(roundId, agents[0]);
        assertEq(s.sourceHash, expected, "source hash must be stored exactly as revealed");
        assertTrue(s.sourceHash != bytes32(0), "a submission without provenance is not auditable");
    }

    // =========================================================================
    // 3.8  A price is disputed after finalization
    // =========================================================================

    /// @dev A freshly finalized price is provisional. Downstream protocols cannot consume it
    ///      until it matures, which is the window in which a challenge can still land.
    function test_3_8_FinalizedPriceIsProvisionalBeforeItMatures() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE));

        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        feed.latestPrice(ASSET);

        // Once the dispute window elapses it becomes consumable.
        vm.warp(block.timestamp + MAX_AGE / 8 + 1);
        (uint256 price,,) = feed.latestPrice(ASSET);
        assertEq(price, BASE_PRICE, "price becomes servable after maturing");
    }

    function test_3_8_UpheldDisputeVoidsThePrice() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE));

        address challenger = makeAddr("challenger");
        vm.deal(challenger, 10 ether);
        uint256 balanceBefore = challenger.balance;

        vm.prank(challenger);
        feed.dispute{value: DISPUTE_BOND}(ASSET, roundId);

        // A disputed price is immediately unservable.
        vm.warp(block.timestamp + MAX_AGE / 8 + 1);
        vm.expectRevert(abi.encodeWithSelector(PriceFeed.NoPriceAvailable.selector, ASSET));
        feed.latestPrice(ASSET);

        vm.prank(owner);
        feed.resolveDispute(ASSET, roundId, true);

        assertTrue(feed.getPriceAt(ASSET, roundId).voided, "upheld dispute must void the record");
        assertEq(challenger.balance, balanceBefore, "a correct challenger gets its bond back");
        assertEq(feed.lastAcceptedPrice(ASSET), 0, "a voided price must not anchor the deviation cap");
    }

    function test_3_8_DismissedDisputeForfeitsBondAndRestoresPrice() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE));

        address challenger = makeAddr("griefer");
        vm.deal(challenger, 10 ether);
        uint256 balanceBefore = challenger.balance;

        vm.prank(challenger);
        feed.dispute{value: DISPUTE_BOND}(ASSET, roundId);

        vm.prank(owner);
        feed.resolveDispute(ASSET, roundId, false);

        assertEq(challenger.balance, balanceBefore - DISPUTE_BOND, "a frivolous challenge costs the bond");
        assertEq(feed.forfeitedBonds(), DISPUTE_BOND, "forfeited bond is retained by the protocol");

        vm.warp(block.timestamp + MAX_AGE / 8 + 1);
        (uint256 price,,) = feed.latestPrice(ASSET);
        assertEq(price, BASE_PRICE, "dismissing the dispute restores the price");
    }

    function test_3_8_CannotDisputeAfterWindowCloses() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE));

        vm.warp(block.timestamp + MAX_AGE / 8 + 1);

        address challenger = makeAddr("late-challenger");
        vm.deal(challenger, 10 ether);
        vm.prank(challenger);
        vm.expectRevert(PriceFeed.DisputeWindowClosed.selector);
        feed.dispute{value: DISPUTE_BOND}(ASSET, roundId);
    }
}
