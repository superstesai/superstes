// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {SuperstesFactory} from "../src/SuperstesFactory.sol";

/// Deploys the SuperstesFactory. For the OWNER to run later; this build never ran it against mainnet.
///   Dry run on a local fork:  forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:5521
///   Mainnet (owner only):     forge script script/Deploy.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com \
///                               --account <keystore> --broadcast
/// Accounts are then created per user through the factory (the site/CLI build the key-tree roots and the policy).
contract Deploy is Script {
    function run() external returns (SuperstesFactory f) {
        require(block.chainid == 4663 || vm.envOr("ALLOW_OTHER_CHAIN", false), "expected Robinhood Chain (4663)");
        vm.startBroadcast();
        f = new SuperstesFactory();
        vm.stopBroadcast();
        console.log("SuperstesFactory", address(f));
    }
}
