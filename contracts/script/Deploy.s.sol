// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {AgentRegistry} from "../src/AgentRegistry.sol";
import {ConsensusRound} from "../src/ConsensusRound.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {RWAShareToken, USDX} from "../src/examples/DemoAssets.sol";
import {RWACollateralVault} from "../src/examples/RWACollateralVault.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {SwarmNAVAggregatorV3} from "../src/adapters/SwarmNAVAggregatorV3.sol";

/// @title Deploy
/// @notice Deploys and wires a complete SwarmNAV instance, then writes an address manifest
///         to `deployments/<chainid>.json` for the agent runner and frontend to consume.
///
/// @dev Usage:
///        forge script script/Deploy.s.sol --rpc-url bot_testnet --broadcast
///      Requires PRIVATE_KEY in the environment.
contract Deploy is Script {
    // The demo asset: a single tokenized commercial property.
    bytes32 public constant ASSET_ID = keccak256("SWARMNAV:RE:US-TX-AUSTIN-OFFICE-001");
    string public constant ASSET_DESCRIPTION = "Austin TX Class-B office, 42,000 sqft, 1998 build";

    struct Params {
        uint256 minStake;
        uint64 unbondingPeriod;
        uint64 commitWindow;
        uint64 revealWindow;
        uint64 maxAge;
        uint64 disputeWindow;
        uint256 disputeBond;
        uint32 maxDeviationBps;
        uint32 outlierThresholdBps;
        uint32 minQuorum;
    }

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        Params memory p = _params();

        console2.log("== SwarmNAV deployment ==");
        console2.log("chain id :", block.chainid);
        console2.log("deployer :", deployer);
        console2.log("balance  :", deployer.balance);

        // The unbonding period must outlast a full round, otherwise an agent could submit a
        // lie and withdraw its bond before finalize slashes it.
        require(p.unbondingPeriod > p.commitWindow + p.revealWindow, "unbonding must outlast a round");
        // A price must mature before it goes stale, or nothing is ever servable.
        require(p.disputeWindow < p.maxAge, "dispute window must fit inside maxAge");

        vm.startBroadcast(pk);

        PriceFeed feed = new PriceFeed(deployer, p.disputeBond);
        AgentRegistry registry = new AgentRegistry(deployer, p.minStake, p.unbondingPeriod);
        ConsensusRound consensus =
            new ConsensusRound(deployer, address(registry), address(feed), p.commitWindow, p.revealWindow);

        registry.setConsensus(address(consensus));
        feed.setConsensus(address(consensus));

        consensus.registerAsset(
            ASSET_ID, ASSET_DESCRIPTION, p.maxAge, p.maxDeviationBps, p.outlierThresholdBps, p.minQuorum
        );
        feed.setDisputeWindow(ASSET_ID, p.disputeWindow);

        // The demo consumer: a real lending market collateralised by the asset above.
        RWAShareToken shares = new RWAShareToken("Austin Office 001 Shares", "AUS001", ASSET_ID, deployer);
        USDX usdx = new USDX(deployer);
        RWACollateralVault vault = new RWACollateralVault(
            deployer,
            address(feed),
            address(shares),
            address(usdx),
            ASSET_ID,
            5_000, // 50% max LTV
            7_500, // 75% liquidation threshold
            500 // 5% liquidator bonus
        );

        // A Chainlink-shaped view of this asset, so a protocol already holding an
        // AggregatorV3Interface can point at SwarmNAV without touching its own code.
        SwarmNAVAggregatorV3 aggregator =
            new SwarmNAVAggregatorV3(IPriceFeed(address(feed)), ASSET_ID, string.concat("SwarmNAV ", ASSET_DESCRIPTION, " / USD"));

        // Seed the market so the lending flow is actually exercisable on-chain.
        usdx.mint(deployer, 50_000_000e18);
        shares.mint(deployer, 1_000e18);
        usdx.approve(address(vault), type(uint256).max);
        vault.fund(30_000_000e18);

        vm.stopBroadcast();

        _report(feed, registry, consensus, shares, usdx, vault);
        _writeManifest(
            Deployed({
                deployer: deployer,
                feed: address(feed),
                registry: address(registry),
                consensus: address(consensus),
                shares: address(shares),
                usdx: address(usdx),
                vault: address(vault),
                aggregator: address(aggregator)
            }),
            p
        );
    }

    /// @dev Windows are much shorter on testnet so a live demo round completes in under a
    ///      minute; mainnet uses timings appropriate to an asset class that revalues slowly.
    function _params() internal view returns (Params memory p) {
        if (block.chainid == 677) {
            // BOT Chain mainnet. Real BOT at stake, so bonds stay small but non-trivial.
            p.minStake = 0.05 ether;
            p.unbondingPeriod = 1 days;
            p.commitWindow = 90;
            p.revealWindow = 180;
            p.maxAge = 24 hours;
            p.disputeWindow = 30 minutes;
            p.disputeBond = 0.02 ether;
        } else {
            // BOT Chain testnet (968) and local anvil.
            p.minStake = 0.25 ether;
            p.unbondingPeriod = 1 hours;
            // Long enough for every agent to land its commit transaction, but short
            // enough that a live demo round completes in about a minute.
            p.commitWindow = 60;
            p.revealWindow = 180;
            p.maxAge = 6 hours;
            p.disputeWindow = 60;
            p.disputeBond = 0.05 ether;
        }

        // How far the POSTED price may move in one round. 10% is the circuit breaker
        // against a coordinated push, and is independent of the outlier band below.
        p.maxDeviationBps = 1_000;

        // How far a SUBMISSION may sit from the median before it is slashed.
        //
        // Deliberately wider than the move cap. The three recognised appraisal
        // approaches disagree by 15-25% on real illiquid assets as a matter of course —
        // that spread is the signal, not noise, and it is why aggregating several
        // methodologies is worth doing at all. A 10% band would slash agents for being
        // correctly different, punishing exactly the diversity the median relies on.
        // 20% still catches a genuinely broken input, which lands hundreds of percent out.
        p.outlierThresholdBps = 2_000;

        p.minQuorum = 3;

        // Allow overrides without editing the script.
        p.minStake = vm.envOr("SWARMNAV_MIN_STAKE", p.minStake);
        p.commitWindow = uint64(vm.envOr("SWARMNAV_COMMIT_WINDOW", uint256(p.commitWindow)));
        p.revealWindow = uint64(vm.envOr("SWARMNAV_REVEAL_WINDOW", uint256(p.revealWindow)));
    }

    function _report(
        PriceFeed feed,
        AgentRegistry registry,
        ConsensusRound consensus,
        RWAShareToken shares,
        USDX usdx,
        RWACollateralVault vault
    ) internal view {
        console2.log("");
        console2.log("PriceFeed          :", address(feed));
        console2.log("AgentRegistry      :", address(registry));
        console2.log("ConsensusRound     :", address(consensus));
        console2.log("RWAShareToken      :", address(shares));
        console2.log("USDX               :", address(usdx));
        console2.log("RWACollateralVault :", address(vault));
        console2.log("");
        console2.log("assetId            :");
        console2.logBytes32(ASSET_ID);
    }

    /// @dev Bundled into a struct because nine separate contract handles plus the
    ///      parameter block overflows the stack in this function.
    struct Deployed {
        address deployer;
        address feed;
        address registry;
        address consensus;
        address shares;
        address usdx;
        address vault;
        address aggregator;
    }

    function _writeManifest(Deployed memory d, Params memory p) internal {
        string memory key = "swarmnav";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeAddress(key, "deployer", d.deployer);
        vm.serializeAddress(key, "priceFeed", d.feed);
        vm.serializeAddress(key, "agentRegistry", d.registry);
        vm.serializeAddress(key, "consensusRound", d.consensus);
        vm.serializeAddress(key, "rwaShareToken", d.shares);
        vm.serializeAddress(key, "usdx", d.usdx);
        vm.serializeAddress(key, "collateralVault", d.vault);
        vm.serializeAddress(key, "aggregatorV3", d.aggregator);
        vm.serializeBytes32(key, "assetId", ASSET_ID);
        vm.serializeString(key, "assetDescription", ASSET_DESCRIPTION);
        vm.serializeUint(key, "minStake", p.minStake);
        vm.serializeUint(key, "commitWindow", p.commitWindow);
        vm.serializeUint(key, "revealWindow", p.revealWindow);
        vm.serializeUint(key, "disputeWindow", p.disputeWindow);
        vm.serializeUint(key, "minQuorum", p.minQuorum);
        vm.serializeUint(key, "maxDeviationBps", p.maxDeviationBps);
        string memory out = vm.serializeUint(key, "outlierThresholdBps", p.outlierThresholdBps);

        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(out, path);
        console2.log("manifest written to", path);
    }
}
