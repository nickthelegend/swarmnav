// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {ConsensusRound} from "../src/ConsensusRound.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {IConsensusRound} from "../src/interfaces/IConsensusRound.sol";

/// @notice Round lifecycle and commit-reveal integrity.
contract ConsensusRoundTest is Base {
    // -------------------------------------------------------------------------
    // Commit-reveal integrity
    // -------------------------------------------------------------------------

    /// @dev The reason commit-reveal exists: during the commit phase there is nothing on chain
    ///      to copy. A late agent cannot read the running consensus and free-ride on it.
    function test_PricesAreInvisibleDuringTheCommitPhase() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        for (uint256 i; i < 3; ++i) {
            _commit(agents[i], roundId, BASE_PRICE + i * 1e18, _salt());
        }

        for (uint256 i; i < 3; ++i) {
            IConsensusRound.Submission memory s = consensus.getSubmission(roundId, agents[i]);
            assertTrue(s.commitment != bytes32(0), "commitment is public");
            assertEq(s.price, 0, "but the price it hides is not");
            assertFalse(s.revealed, "and it is not yet revealed");
        }
    }

    function test_RevealingADifferentPriceThanCommittedReverts() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32 salt = _salt();
        _commit(agents[0], roundId, BASE_PRICE, salt);
        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        vm.prank(agents[0]);
        vm.expectRevert(ConsensusRound.CommitmentMismatch.selector);
        consensus.reveal(roundId, BASE_PRICE + 1, salt, bytes32(0));
    }

    function test_RevealingWithTheWrongSaltReverts() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        _commit(agents[0], roundId, BASE_PRICE, _salt());
        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        vm.prank(agents[0]);
        vm.expectRevert(ConsensusRound.CommitmentMismatch.selector);
        consensus.reveal(roundId, BASE_PRICE, _salt(), bytes32(0));
    }

    /// @dev A commitment is bound to the agent, so one agent cannot replay another's commitment.
    function test_CommitmentIsBoundToTheCommittingAgent() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32 salt = _salt();
        bytes32 commitmentForA = consensus.commitmentHash(roundId, agents[0], BASE_PRICE, salt);

        // agents[1] copies agents[0]'s commitment verbatim...
        vm.prank(agents[1]);
        consensus.commit(roundId, commitmentForA);

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        // ...and cannot open it, because the hash binds the agent address.
        vm.prank(agents[1]);
        vm.expectRevert(ConsensusRound.CommitmentMismatch.selector);
        consensus.reveal(roundId, BASE_PRICE, salt, bytes32(0));
    }

    function test_CannotCommitTwice() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        _commit(agents[0], roundId, BASE_PRICE, _salt());

        bytes32 second = consensus.commitmentHash(roundId, agents[0], BASE_PRICE * 2, _salt());
        vm.prank(agents[0]);
        vm.expectRevert(ConsensusRound.AlreadyCommitted.selector);
        consensus.commit(roundId, second);
    }

    function test_CannotRevealWithoutCommitting() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();
        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        vm.prank(agents[0]);
        vm.expectRevert(ConsensusRound.NoCommitment.selector);
        consensus.reveal(roundId, BASE_PRICE, _salt(), bytes32(0));
    }

    function test_CannotRevealDuringTheCommitPhase() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32 salt = _salt();
        _commit(agents[0], roundId, BASE_PRICE, salt);

        vm.prank(agents[0]);
        vm.expectRevert(ConsensusRound.NotRevealPhase.selector);
        consensus.reveal(roundId, BASE_PRICE, salt, bytes32(0));
    }

    function test_CannotCommitAfterTheCommitWindowCloses() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();
        vm.warp(block.timestamp + COMMIT_WINDOW + 1);

        bytes32 c = consensus.commitmentHash(roundId, agents[0], BASE_PRICE, _salt());
        vm.prank(agents[0]);
        vm.expectRevert(ConsensusRound.NotCommitPhase.selector);
        consensus.commit(roundId, c);
    }

    // -------------------------------------------------------------------------
    // Weight snapshotting
    // -------------------------------------------------------------------------

    /// @dev Weight is fixed at commit time. Topping up after committing must not buy extra
    ///      influence, or an agent could size its vote once it can infer where consensus is going.
    function test_WeightIsSnapshottedAtCommitNotReveal() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        uint256 weightAtCommit = registry.weightOf(agents[0]);
        bytes32 salt = _salt();
        _commit(agents[0], roundId, BASE_PRICE, salt);

        // Agent tries to amplify itself mid-round.
        vm.prank(agents[0]);
        registry.addStake(9 ether);
        assertGt(registry.weightOf(agents[0]), weightAtCommit, "registry weight really did grow");

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);
        _reveal(agents[0], roundId, BASE_PRICE, salt);

        assertEq(
            consensus.getSubmission(roundId, agents[0]).weight,
            weightAtCommit,
            "the round must use the weight snapshotted at commit"
        );
    }

    // -------------------------------------------------------------------------
    // Withholding a reveal
    // -------------------------------------------------------------------------

    /// @dev Commit-reveal would otherwise hand agents a free option: commit, watch, and abort
    ///      silently if the round is going somewhere inconvenient. Breaking a commitment costs.
    function test_CommittingThenWithholdingTheRevealIsPenalised() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32[] memory salts = new bytes32[](4);
        for (uint256 i; i < 4; ++i) {
            salts[i] = _salt();
            _commit(agents[i], roundId, BASE_PRICE, salts[i]);
        }

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);
        for (uint256 i; i < 3; ++i) {
            _reveal(agents[i], roundId, BASE_PRICE, salts[i]);
        }
        // agents[3] committed but goes quiet.

        uint64 repBefore = _reputation(agents[3]);
        vm.warp(block.timestamp + REVEAL_WINDOW + 1);
        consensus.finalize(roundId);

        uint256 expected = MIN_STAKE - (MIN_STAKE * 200) / 10_000; // 2% no-reveal penalty
        assertEq(_stake(agents[3]), expected, "withholding a reveal costs 2% of the bond");
        assertLt(_reputation(agents[3]), repBefore, "and damages reputation");
    }

    // -------------------------------------------------------------------------
    // Exiting mid-round
    // -------------------------------------------------------------------------

    /// @dev The unbonding period must outlast a round, otherwise an agent could submit a lie,
    ///      see the round turn against it, and withdraw its bond before finalize can slash.
    function test_CannotDodgeSlashByUnbondingMidRound() public {
        address[] memory agents = _newAgents(4, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32[] memory salts = new bytes32[](4);
        for (uint256 i; i < 4; ++i) {
            salts[i] = _salt();
            _commit(agents[i], roundId, i == 3 ? 5_000_000e18 : BASE_PRICE, salts[i]);
        }

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);
        for (uint256 i; i < 3; ++i) {
            _reveal(agents[i], roundId, BASE_PRICE, salts[i]);
        }
        _reveal(agents[3], roundId, 5_000_000e18, salts[3]);

        // The liar tries to run before settlement.
        vm.prank(agents[3]);
        registry.requestUnbond();

        vm.prank(agents[3]);
        vm.expectRevert();
        registry.withdraw();

        // Settlement still reaches it.
        consensus.finalize(roundId);
        assertLt(_stake(agents[3]), MIN_STAKE, "exiting must not dodge the slash");

        // And only after the full unbonding period can it take what is left.
        uint256 remaining = _stake(agents[3]);
        vm.warp(block.timestamp + UNBONDING + 1);
        uint256 balanceBefore = swarm.balanceOf(agents[3]);
        vm.prank(agents[3]);
        registry.withdraw();
        assertEq(swarm.balanceOf(agents[3]), balanceBefore + remaining, "withdraws only the slashed remainder");
    }

    /// @dev Requesting an exit removes an agent's weight immediately, so it cannot cast one
    ///      last vote on its way out.
    function test_UnbondingAgentCannotCommit() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        vm.prank(agents[0]);
        registry.requestUnbond();

        uint256 roundId = _openRound();
        bytes32 c = consensus.commitmentHash(roundId, agents[0], BASE_PRICE, _salt());

        vm.prank(agents[0]);
        vm.expectRevert(abi.encodeWithSelector(ConsensusRound.AgentNotEligible.selector, agents[0]));
        consensus.commit(roundId, c);
    }

    function test_UnregisteredAddressCannotCommit() public {
        _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        address stranger = makeAddr("stranger");
        bytes32 c = consensus.commitmentHash(roundId, stranger, BASE_PRICE, _salt());

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ConsensusRound.AgentNotEligible.selector, stranger));
        consensus.commit(roundId, c);
    }

    // -------------------------------------------------------------------------
    // Round lifecycle
    // -------------------------------------------------------------------------

    /// @dev A cooperative round should not have to wait out the clock.
    function test_RoundFinalizesEarlyWhenEveryCommitterHasRevealed() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        bytes32[] memory salts = new bytes32[](3);
        for (uint256 i; i < 3; ++i) {
            salts[i] = _salt();
            _commit(agents[i], roundId, BASE_PRICE, salts[i]);
        }

        vm.warp(block.timestamp + COMMIT_WINDOW + 1);
        for (uint256 i; i < 3; ++i) {
            _reveal(agents[i], roundId, BASE_PRICE, salts[i]);
        }

        assertTrue(consensus.isFinalizable(roundId), "all reveals in, no need to wait");
        assertLt(block.timestamp, consensus.getRound(roundId).revealDeadline, "reveal window still open");

        consensus.finalize(roundId);
        assertEq(uint8(consensus.roundState(roundId)), uint8(IConsensusRound.RoundState.Finalized));
    }

    function test_CannotFinalizeBeforeTheWindowClosesIfRevealsAreOutstanding() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        _commit(agents[0], roundId, BASE_PRICE, _salt());
        _commit(agents[1], roundId, BASE_PRICE, _salt());

        vm.expectRevert(ConsensusRound.NotFinalizable.selector);
        consensus.finalize(roundId);
    }

    function test_CannotFinalizeTwice() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 roundId = _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE));

        vm.expectRevert(abi.encodeWithSelector(ConsensusRound.RoundAlreadySettled.selector, roundId));
        consensus.finalize(roundId);
    }

    function test_CannotOpenASecondRoundWhileOneIsLive() public {
        _newAgents(3, MIN_STAKE);
        uint256 roundId = _openRound();

        vm.expectRevert(abi.encodeWithSelector(ConsensusRound.RoundStillOpen.selector, roundId));
        consensus.openRound(ASSET);
    }

    /// @dev A round nobody bothered to finalize must not deadlock the asset forever.
    function test_OpeningANewRoundSettlesAnAbandonedPredecessor() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);
        uint256 stale = _openRound();

        for (uint256 i; i < 3; ++i) {
            _commit(agents[i], stale, BASE_PRICE, _salt());
        }

        // Nobody ever reveals or finalizes.
        vm.warp(block.timestamp + COMMIT_WINDOW + REVEAL_WINDOW + 1);

        uint256 fresh = consensus.openRound(ASSET);

        assertEq(
            uint8(consensus.roundState(stale)),
            uint8(IConsensusRound.RoundState.Failed),
            "the abandoned round is settled as failed"
        );
        assertEq(uint8(consensus.roundState(fresh)), uint8(IConsensusRound.RoundState.Committing));
    }

    function test_UnregisteredAssetCannotOpenARound() public {
        bytes32 unknown = keccak256("SWARMNAV:UNKNOWN");
        vm.expectRevert(abi.encodeWithSelector(ConsensusRound.AssetNotRegistered.selector, unknown));
        consensus.openRound(unknown);
    }

    function test_RoundIntervalRateLimitsRoundOpening() public {
        address[] memory agents = _newAgents(3, MIN_STAKE);

        vm.prank(owner);
        consensus.setWindows(COMMIT_WINDOW, REVEAL_WINDOW, 1 hours);

        _runRound(agents, _uints(BASE_PRICE, BASE_PRICE, BASE_PRICE));

        vm.expectRevert();
        consensus.openRound(ASSET);

        vm.warp(block.timestamp + 1 hours);
        consensus.openRound(ASSET); // now allowed
    }

    // -------------------------------------------------------------------------
    // Access control
    // -------------------------------------------------------------------------

    function test_OnlyOwnerCanRegisterAssets() public {
        vm.prank(makeAddr("nobody"));
        vm.expectRevert();
        consensus.registerAsset(keccak256("X"), "x", 1 days, 1000, 1000, 3);
    }

    function test_RegistryRejectsSlashFromNonConsensus() public {
        address[] memory agents = _newAgents(1, MIN_STAKE);
        vm.prank(makeAddr("attacker"));
        vm.expectRevert(AgentRegistry.NotConsensus.selector);
        registry.slash(agents[0], 1 ether, "theft");
    }

    function test_FeedRejectsPostFromNonConsensus() public {
        vm.prank(makeAddr("attacker"));
        vm.expectRevert();
        feed.postPrice(ASSET, 999, 1e18);
    }
}
