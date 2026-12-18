#!/usr/bin/env bash
# End-to-end test of the live Robinhood Chain deployment on a local fork: the real OffMiner contract and its real
# state, played by anvil's test accounts, so no real ETH is spent. The keeper (keeper/keeper.js) does the cranking.
#
#   bash tools/fork-test.sh
#
#   FORK_URL  RPC to fork from (default https://offminer.com/rpc)
#
# Anvil cannot run Arbitrum precompiles, so the same ArbSys stand-in the unit tests use is placed at 0x64 on the
# fork. Everything else is the deployed bytecode and storage.
set -euo pipefail
cd "$(dirname "$0")/.."

FORK_URL=${FORK_URL:-https://offminer.com/rpc}
PORT=${PORT:-8547}
RPC=http://127.0.0.1:$PORT
MINER=$(node -e "import('./web/assets/js/deployments.js').then(m => console.log(m.default.robinhood.miner))")
OFFM=$(node -e "import('./web/assets/js/deployments.js').then(m => console.log(m.default.robinhood.offm))")
# Fresh throwaway wallets, funded only on the fork. Not anvil's well-known test accounts: on Robinhood Chain those
# carry an EIP-7702 delegation to a sweeper contract that forwards away any ETH they receive.
newkey() { cast wallet new --json | jq -r '.[0].private_key'; }
A_KEY=$(newkey); B_KEY=$(newkey); K_KEY=$(newkey)
A=$(cast wallet address --private-key $A_KEY)
B=$(cast wallet address --private-key $B_KEY)
K=$(cast wallet address --private-key $K_KEY)

LOG=$(mktemp -d)
cleanup() { kill ${KEEPER_PID:-} ${ANVIL_PID:-} 2>/dev/null || true; }
trap cleanup EXIT

pass=0; fail=0
check() { if eval "$2"; then echo "  PASS  $1"; pass=$((pass + 1)); else echo "  FAIL  $1"; fail=$((fail + 1)); fi; }
c() { cast call --rpc-url $RPC "$@" | awk '{print $1}'; }
send() { local key=$1; shift; cast send --rpc-url $RPC --private-key "$key" "$@" >/dev/null; }
mine_until() { # mine a block a second until the command succeeds (60 s at most)
  for _ in $(seq 1 60); do "$@" && return 0; cast rpc --rpc-url $RPC evm_mine >/dev/null; sleep 1; done; return 1
}
gt() { node -e 'process.exit(BigInt(process.argv[1]) > BigInt(process.argv[2]) ? 0 : 1)' "$1" "$2"; } # token amounts overflow bash
settled_past() { [ "$(c $MINER "settleCursor()(uint256)")" -gt "$1" ]; }

echo "Forking Robinhood Chain from $FORK_URL"
anvil --fork-url "$FORK_URL" --port $PORT --silent --no-rate-limit &
ANVIL_PID=$!
until cast chain-id --rpc-url $RPC >/dev/null 2>&1; do sleep 0.5; done
FORK_BLOCK=$(cast block-number --rpc-url $RPC)
cast rpc --rpc-url $RPC anvil_setCode 0x0000000000000000000000000000000000000064 \
  "$(cd contracts && forge inspect src/mocks/MockArbSys.sol:MockArbSys deployedBytecode)" >/dev/null

for w in $A $B $K; do cast rpc --rpc-url $RPC anvil_setBalance $w 0x56BC75E2D63100000 >/dev/null; done # 100 ETH, fork only
echo "OffMiner $MINER, OFFM $OFFM, forked at block $FORK_BLOCK (chain $(cast chain-id --rpc-url $RPC))"
check "the deployed contract has code" '[ "$(cast code --rpc-url $RPC $MINER | wc -c)" -gt 1000 ]'
check "OFFM is minted only by OffMiner" '[ "$(cast call --rpc-url $RPC $OFFM "minter()(address)")" = "$MINER" ]'
MIN=$(c $MINER "minDeploy()(uint128)")
DUR=$(c $MINER "roundDuration()(uint64)")

NET=robinhood RPC_URL=$RPC MINER=$MINER KEEPER_KEY=$K_KEY IDLE_MS=1000 node keeper/keeper.js >"$LOG/keeper" 2>&1 &
KEEPER_PID=$!

play_round() { # $1: label. A covers all 30 tiles; B backs three.
  send $A_KEY $MINER "deploy(uint256,uint256)" $(((1 << 30) - 1)) $MIN --value $((MIN * 30))
  send $B_KEY $MINER "deploy(uint256,uint256)" 7 $((MIN * 2)) --value $((MIN * 6))
  ROUND=$(c $MINER "currentRoundId()(uint256)")
  echo "Round $ROUND ($1): A put $((MIN * 30)) wei on all 30 tiles, B $((MIN * 6)) wei on AAPL, MSFT, NVDA"
  cast rpc --rpc-url $RPC evm_increaseTime $((DUR + 1)) >/dev/null
  check "keeper closes and settles round $ROUND" 'mine_until settled_past $ROUND'
}

play_round "first"
check "A has ETH and OFFM to claim" 'gt "$(cast call --rpc-url $RPC $MINER "pending(address,uint256[])(uint256,uint256,uint256)" $A "[$ROUND]" | sed -n 2p | awk "{print \$1}")" 0'
PENDING=$(cast call --rpc-url $RPC $MINER "pending(address,uint256[])(uint256,uint256,uint256)" $A "[$ROUND]" | awk '{print $1}' | paste -sd' ' -)
A_ETH0=$(cast balance --rpc-url $RPC $A)
TX=$(cast send --rpc-url $RPC --private-key $A_KEY $MINER "claim(uint256[])" "[$ROUND]" --json)
FEE=$(node -e 'const r=JSON.parse(process.argv[1]); console.log((BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)).toString())' "$TX")
A_ETH1=$(cast balance --rpc-url $RPC $A)
echo "  pending eth/offm/rounds: $PENDING; claim gas cost $FEE wei; A balance $A_ETH0 -> $A_ETH1"
A_OFFM=$(c $OFFM "balanceOf(address)(uint256)" $A)
check "claim pays A its OFFM ($A_OFFM wei)" 'gt "$A_OFFM" 0'
check "claim pays A its ETH share" '[ "$(node -e "console.log((BigInt(process.argv[1]) - BigInt(process.argv[2]) + BigInt(process.argv[3])).toString())" "$A_ETH1" "$A_ETH0" "$FEE")" = "${PENDING%% *}" ]'
check "a second claim of the same round pays nothing" '[ "$(cast call --rpc-url $RPC $MINER "pending(address,uint256[])(uint256,uint256,uint256)" $A "[$ROUND]" | sed -n 3p)" = "0" ]'

send $A_KEY $OFFM "approve(address,uint256)" $MINER $A_OFFM
send $A_KEY $MINER "stake(uint256)" $A_OFFM
check "A staked its OFFM in the Vault" '! gt "$A_OFFM" "$(c $MINER "totalStaked()(uint256)")"'

play_round "with a staker"
VAULT=$(cast call --rpc-url $RPC $MINER "vaultPending(address)(uint256,uint256)" $A | awk '{print $1}' | paste -sd' ' -)
check "the Vault earned A a share of fees and emission ($VAULT)" 'gt "$(echo $VAULT | cut -d" " -f1)" 0 && gt "$(echo $VAULT | cut -d" " -f2)" 0'
send $A_KEY $MINER "claimVault()"
check "claimVault pays out" '[ "$(cast call --rpc-url $RPC $MINER "vaultPending(address)(uint256,uint256)" $A | head -1 | awk "{print \$1}")" = "0" ]'

TREASURY=$(cast call --rpc-url $RPC $MINER "treasury()(address)")
T0=$(cast balance --rpc-url $RPC $TREASURY)
send $B_KEY $MINER "withdrawTreasury()"
check "protocol fees reach the treasury" 'gt "$(cast balance --rpc-url $RPC $TREASURY)" "$T0"'

echo
echo "keeper log:"
sed 's/^/  /' "$LOG/keeper"
echo
echo "$pass passed, $fail failed"
[ $fail -eq 0 ]
