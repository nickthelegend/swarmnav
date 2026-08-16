// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {AgentRegistry} from "../src/AgentRegistry.sol";
import {ConsensusRound} from "../src/ConsensusRound.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {SwarmToken} from "../src/SwarmToken.sol";
import {SwarmRedeemer} from "../src/SwarmRedeemer.sol";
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
        uint256 swarmCap;
        uint256 redeemRateWeiPerToken;
        uint256 agentBond;
        uint256 redeemerSeed;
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
        // $SWARM is the bond. Deploying it here rather than funding four wallets with the
        // gas asset is what keeps a mainnet launch to the cost of gas.
        SwarmToken swarm = new SwarmToken(deployer, p.swarmCap);
        SwarmRedeemer redeemer = new SwarmRedeemer(deployer, swarm, p.redeemRateWeiPerToken);

        AgentRegistry registry = new AgentRegistry(deployer, swarm, p.minStake, p.unbondingPeriod);
        ConsensusRound consensus =
            new ConsensusRound(deployer, address(registry), address(feed), p.commitWindow, p.revealWindow);

        registry.setConsensus(address(consensus));
        feed.setConsensus(address(consensus));

        consensus.registerAsset(
            ASSET_ID, ASSET_DESCRIPTION, p.maxAge, p.maxDeviationBps, p.outlierThresholdBps, p.minQuorum
        );
        feed.setDisputeWindow(ASSET_ID, p.disputeWindow);

        // Seed the redemption floor and distribute bonds. Doing both at deploy time means an
        // operator never has a window where agents hold a bond nothing stands behind.
        if (p.redeemerSeed > 0) redeemer.fund{value: p.redeemerSeed}();

        address[] memory agentWallets = _agentWallets();
        if (agentWallets.length > 0) {
            swarm.fundAgents(agentWallets, p.agentBond);
            console2.log("funded agents with SWARM:", agentWallets.length);
        } else {
            console2.log("no AGENT_*_ADDRESS in env - mint SWARM to agents before running a round");
        }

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
                aggregator: address(aggregator),
                swarm: address(swarm),
                redeemer: address(redeemer)
            }),
            p
        );
    }

    /// @dev Windows are much shorter on testnet so a live demo round completes in under a
    ///      minute; mainnet uses timings appropriate to an asset class that revalues slowly.
    /**
     * @notice Agent wallets to fund with $SWARM, read from the environment.
     * @dev Optional by design: a deployment on a machine that does not hold the agent keys
     *      still succeeds and simply says so, rather than failing at the last step with a
     *      stack already deployed.
     */
    function _agentWallets() internal view returns (address[] memory out) {
        string[4] memory names = [
            "AGENT_COMPS_ADDRESS",
            "AGENT_INCOME_ADDRESS",
            "AGENT_COST_ADDRESS",
            "AGENT_MACRO_ADDRESS"
        ];

        address[] memory found = new address[](names.length);
        uint256 n;
        for (uint256 i; i < names.length; ++i) {
            address a = vm.envOr(names[i], address(0));
            if (a != address(0)) found[n++] = a;
        }

        out = new address[](n);
        for (uint256 i; i < n; ++i) out[i] = found[i];
    }

    function _params() internal view returns (Params memory p) {
        if (block.chainid == 677) {
            // BOT Chain mainnet. Bonds are $SWARM, so the size is set by what a meaningful
            // slash should cost at the redemption rate rather than by what BOT the operator
            // can afford to lock up.
            p.minStake = 50 ether; // 50 SWARM
            p.unbondingPeriod = 1 days;
            p.commitWindow = 90;
            p.revealWindow = 180;
            p.maxAge = 24 hours;
            p.disputeWindow = 30 minutes;
            p.disputeBond = 0.02 ether;

            // A bond has to be worth something for slashing to deter anything. The rate
            // fixes what one $SWARM redeems for; the seed is the BOT actually behind it on
            // day one. Both are deliberately modest — the honest claim is a partially
            // backed bond whose coverage the interface reports, not a fully backed one.
            p.swarmCap = 1_000_000 ether;
            p.redeemRateWeiPerToken = 0.0001 ether; // 1 SWARM -> 0.0001 BOT
            p.agentBond = 100 ether; // 100 SWARM per agent
            p.redeemerSeed = 0.05 ether;
        } else {
            // BOT Chain testnet (968) and local anvil.
            p.minStake = 50 ether; // 50 SWARM
            p.unbondingPeriod = 1 hours;
            // Long enough for every agent to land its commit transaction, but short
            // enough that a live demo round completes in about a minute.
            p.commitWindow = 60;
            p.revealWindow = 180;
            p.maxAge = 6 hours;
            p.disputeWindow = 60;
            p.disputeBond = 0.05 ether;

            p.swarmCap = 1_000_000 ether;
            p.redeemRateWeiPerToken = 0.0001 ether;
            p.agentBond = 100 ether;
            p.redeemerSeed = 0.1 ether;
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
        address swarm;
        address redeemer;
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
        vm.serializeAddress(key, "swarmToken", d.swarm);
        vm.serializeAddress(key, "swarmRedeemer", d.redeemer);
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
