// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {SwarmNAVAggregatorV3} from "../src/adapters/SwarmNAVAggregatorV3.sol";

/// @title DeployAggregator
/// @notice Deploys the Chainlink-compatible view of the demo asset and records it in the manifest.
///
/// @dev One adapter per asset, bound at construction, which is what lets it expose the exact
///      no-argument `AggregatorV3Interface` an existing integration already calls. Additive:
///      nothing in the oracle stack changes, so no round history is disturbed.
///
///      forge script script/DeployAggregator.s.sol --rpc-url bot_testnet --broadcast
contract DeployAggregator is Script {
    using stdJson for string;

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");

        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        string memory manifest = vm.readFile(path);

        address priceFeed = manifest.readAddress(".priceFeed");
        bytes32 assetId = manifest.readBytes32(".assetId");
        string memory assetDescription = manifest.readString(".assetDescription");

        vm.startBroadcast(pk);
        SwarmNAVAggregatorV3 adapter = new SwarmNAVAggregatorV3(
            IPriceFeed(priceFeed), assetId, string.concat("SwarmNAV ", assetDescription, " / USD")
        );
        vm.stopBroadcast();

        console2.log("aggregator adapter", address(adapter));
        console2.log("  points at feed  ", priceFeed);
        console2.log("  decimals        ", adapter.decimals());

        vm.writeJson(vm.toString(address(adapter)), path, ".aggregatorV3");
        console2.log("manifest updated");
    }
}
