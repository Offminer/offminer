#!/usr/bin/env bash
# Spins up the whole game on a local anvil node, for development and end-to-end tests.
#   1. start anvil yourself:  anvil --block-time 1
#   2. run this script:       bash tools/deploy-local.sh
#   3. preview:               npm run serve  ->  http://127.0.0.1:5173/mine?net=local
# Anvil has no ArbSys precompile, so a mock is placed at 0x64 first. Robinhood Chain has the real one.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC=${RPC:-http://127.0.0.1:8545}
# Anvil's first default account. A public test key: never use it on a real network.
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
DEPLOYER=$(cast wallet address --private-key $KEY)
DURATION=${ROUND_DURATION:-30}

(cd contracts && forge build --quiet)

ARBSYS_CODE=$(cd contracts && forge inspect src/mocks/MockArbSys.sol:MockArbSys deployedBytecode)
cast rpc --rpc-url "$RPC" anvil_setCode 0x0000000000000000000000000000000000000064 "$ARBSYS_CODE" >/dev/null

# forge create takes every word after --constructor-args as an argument, so they go last.
create() {
  local contract=$1; shift
  (cd contracts && forge create "$contract" --rpc-url "$RPC" --private-key $KEY --broadcast --json --constructor-args "$@") | jq -r .deployedTo
}

MINER=$(create src/OffMiner.sol:OffMiner "$DEPLOYER" "$DURATION")
OFFM=$(cast call --rpc-url "$RPC" "$MINER" "offm()(address)")
BLOCK=$(cast block-number --rpc-url "$RPC")

# Two mock stock tokens, funded as veins on their tiles (NVDA = tile 2, TSLA = tile 6).
NVDA=$(create src/mocks/MockStockToken.sol:MockStockToken "NVIDIA (mock)" "NVDA")
TSLA=$(create src/mocks/MockStockToken.sol:MockStockToken "Tesla (mock)" "TSLA")
for T in $NVDA $TSLA; do
  cast send --rpc-url "$RPC" --private-key $KEY "$T" "mint(address,uint256)" "$MINER" 10ether >/dev/null
done
cast send --rpc-url "$RPC" --private-key $KEY "$MINER" "setVein(uint256,address,uint96)" 2 "$NVDA" 0.05ether >/dev/null
cast send --rpc-url "$RPC" --private-key $KEY "$MINER" "setVein(uint256,address,uint96)" 6 "$TSLA" 0.05ether >/dev/null

node tools/set-deployment.js local "$MINER" "$OFFM" "$BLOCK"

echo "OffMiner  $MINER"
echo "OFFM      $OFFM"
echo "NVDA vein $NVDA"
echo "TSLA vein $TSLA"
