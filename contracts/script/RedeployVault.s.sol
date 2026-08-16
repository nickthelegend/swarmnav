// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {RWAShareToken, USDX} from "../src/examples/DemoAssets.sol";
import {RWACollateralVault} from "../src/examples/RWACollateralVault.sol";

/// @title RedeployVault
/// @notice Replaces only the demo lending market, leaving the oracle stack untouched.
///
/// @dev The oracle contracts hold the round history and the price series; there is no reason
///      to throw those away to ship a fix that is confined to the consumer. This deploys a new
///      vault against the existing `PriceFeed` and tokens, re-seeds its liquidity, and patches
///      the address manifest in place.
///
///      forge script script/RedeployVault.s.sol --rpc-url bot_testnet --broadcast
contract RedeployVault is Script {
    using stdJson for string;

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);

        string memory path = string.concat("deployments/", vm.toString(block.chainid), ".json");
        string memory manifest = vm.readFile(path);

        address priceFeed = manifest.readAddress(".priceFeed");
        address shares = manifest.readAddress(".rwaShareToken");
        address usdx = manifest.readAddress(".usdx");
        bytes32 assetId = manifest.readBytes32(".assetId");
        address oldVault = manifest.readAddress(".collateralVault");

        console2.log("replacing vault", oldVault);

        vm.startBroadcast(pk);

        RWACollateralVault vault = new RWACollateralVault(
            deployer, priceFeed, shares, usdx, assetId,
            5_000, // 50% max LTV
            7_500, // 75% liquidation threshold
            500 // 5% liquidator bonus
        );

        // Seed the new market so the lending flow is exercisable immediately.
        USDX(usdx).mint(deployer, 50_000_000e18);
        USDX(usdx).approve(address(vault), type(uint256).max);
        vault.fund(30_000_000e18);
        RWAShareToken(shares).mint(deployer, 1_000e18);

        vm.stopBroadcast();

        console2.log("new vault      ", address(vault));

        // Patch only the vault address; every other entry is still valid.
        vm.writeJson(vm.toString(address(vault)), path, ".collateralVault");
        console2.log("manifest updated");
    }
}
