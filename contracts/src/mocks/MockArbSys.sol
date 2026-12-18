// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Stand-in for Arbitrum's ArbSys precompile (0x64) on chains that don't have it: Foundry tests
/// and a local anvil node. Never deployed on Robinhood Chain, which has the real one.
contract MockArbSys {
    error InvalidBlockNumber(uint256 requested, uint256 current);

    function arbBlockNumber() external view returns (uint256) {
        return block.number;
    }

    function arbBlockHash(uint256 n) external view returns (bytes32) {
        if (n >= block.number || n + 256 < block.number) revert InvalidBlockNumber(n, block.number);
        bytes32 h = blockhash(n);
        return h != bytes32(0) ? h : keccak256(abi.encode("mock-arb-block", n));
    }
}
