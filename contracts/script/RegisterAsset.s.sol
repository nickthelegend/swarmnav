// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {ConsensusRound} from "../src/ConsensusRound.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {SwarmNAVAggregatorV3} from "../src/adapters/SwarmNAVAggregatorV3.sol";

/**
 * @title RegisterAsset
 * @notice Adds a second asset to a live deployment, without touching anything else.
 *
 * @dev Additive on purpose. The oracle stack already holds twenty rounds of real price
 *      history for the first asset; redeploying to add a second would throw that away to
 *      prove a point the contracts were built for from the start — every function has
 *      taken a `bytes32 assetId` since the first commit.
 *
 *      This is also how an operator would actually onboard an asset in production: register
 *      it, set its dispute window, deploy its Chainlink-shaped adapter, and record it in the
 *      manifest the agents and dashboard both read.
 *
 *      forge script script/RegisterAsset.s.sol --rpc-url bot_testnet --broadcast
 */
contract RegisterAsset is Script {
    using stdJson for string;

    // Must match `assetSlug` in agents/src/data/assets.ts — the agent layer derives the
    // same id from the same string, so a mismatch means agents price an asset the chain
    // has never heard of.
    string public constant SLUG = "SWARMNAV:RE:US-CO-DENVER-FLEX-002";
    string public constant DESCRIPTION = "Aurora CO flex/industrial, 61,500 sqft, single-tenant NNN";

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");

        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        string memory manifest = vm.readFile(path);

        address consensusAddr = manifest.readAddress(".consensusRound");
        address feedAddr = manifest.readAddress(".priceFeed");
        bytes32 assetId = keccak256(bytes(SLUG));

        // Same safety parameters as the first asset. They are properties of how this
        // oracle operates, not of the building.
        uint64 maxAge = uint64(manifest.readUint(".disputeWindow")) * 360; // 6h when the window is 60s
        uint32 maxDeviationBps = uint32(manifest.readUint(".maxDeviationBps"));
        uint32 outlierBps = uint32(manifest.readUint(".outlierThresholdBps"));
        uint32 minQuorum = uint32(manifest.readUint(".minQuorum"));
        uint64 disputeWindow = uint64(manifest.readUint(".disputeWindow"));

        console2.log("registering asset on the live deployment");
        console2.log("  consensus ", consensusAddr);
        console2.log("  slug      ", SLUG);
        console2.logBytes32(assetId);

        vm.startBroadcast(pk);

        ConsensusRound consensus = ConsensusRound(consensusAddr);
        PriceFeed feed = PriceFeed(feedAddr);

        // Idempotent: re-running must not revert on an asset that is already registered.
        if (!feed.isAssetRegistered(assetId)) {
            consensus.registerAsset(assetId, DESCRIPTION, maxAge, maxDeviationBps, outlierBps, minQuorum);
            feed.setDisputeWindow(assetId, disputeWindow);
            console2.log("  registered");
        } else {
            console2.log("  already registered, skipping registration");
        }

        // One adapter per asset — that is what lets each expose the exact no-argument
        // Chainlink interface without being able to serve another asset's price.
        SwarmNAVAggregatorV3 aggregator =
            new SwarmNAVAggregatorV3(IPriceFeed(feedAddr), assetId, string.concat("SwarmNAV ", DESCRIPTION, " / USD"));

        vm.stopBroadcast();

        console2.log("  aggregator", address(aggregator));

        vm.writeJson(vm.toString(assetId), path, ".assets.denver.assetId");
        vm.writeJson(DESCRIPTION, path, ".assets.denver.description");
        vm.writeJson(vm.toString(address(aggregator)), path, ".assets.denver.aggregator");
        console2.log("  manifest updated");
    }
}
