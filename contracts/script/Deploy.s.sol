// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {OffMiner} from "../src/OffMiner.sol";

/// Deploys OffMiner (which deploys OFFM itself).
///
///   TREASURY        where the protocol fee goes (defaults to the deployer)
///   ROUND_DURATION  seconds per round (defaults to 60)
///
/// forge script script/Deploy.s.sol --rpc-url $RPC_URL --broadcast --account deployer
contract Deploy is Script {
    function run() external returns (OffMiner miner) {
        uint256 chainId = block.chainid;
        address treasury = vm.envOr("TREASURY", msg.sender);
        uint64 duration = uint64(vm.envOr("ROUND_DURATION", uint256(60)));

        // OffMiner needs ArbSys (0x64). It exists on Robinhood Chain and every Arbitrum chain.
        require(address(100).code.length > 0 || chainId == 4663 || chainId == 46630, "no ArbSys on this chain");

        vm.startBroadcast();
        miner = new OffMiner(treasury, duration);
        vm.stopBroadcast();

        console2.log("chain id    ", chainId);
        console2.log("OffMiner    ", address(miner));
        console2.log("OFFM token  ", address(miner.offm()));
        console2.log("treasury    ", treasury);
        console2.log("round secs  ", duration);
    }
}
