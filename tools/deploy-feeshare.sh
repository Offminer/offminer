#!/usr/bin/env bash
# Deploys OffmFeeShare (stake $OFFM, earn ETH from OffMiner's rounds) on Robinhood Chain mainnet and makes it
# OffMiner's treasury, from the same Foundry keystore as the game's deploy. The key and its password never leave this
# machine: Foundry asks for the password.
#
#   bash tools/deploy-feeshare.sh
#
#   ACCOUNT       keystore name                          (default offminer-deployer)
#   SENDER        OffMiner owner                         (default 0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63)
#   RPC_URL       Robinhood Chain RPC                    (default https://offminer.com/rpc)
#   KEEP_ACCRUED  1: first send the treasury ETH accrued so far to the current treasury, so only fees from now on
#                 go to $OFFM stakers. 0: what has accrued goes to stakers too.   (required, no default)
set -euo pipefail
cd "$(dirname "$0")/.."

ACCOUNT=${ACCOUNT:-offminer-deployer}
SENDER=${SENDER:-0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63}
RPC_URL=${RPC_URL:-https://offminer.com/rpc}
MINER=0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB
TOKEN=0x75657904269c52228bd99941fb00d159aac241e7 # $OFFM (PonsFamily launchpad)
: "${KEEP_ACCRUED:?set KEEP_ACCRUED=1 or KEEP_ACCRUED=0}"

[ "$(cast chain-id --rpc-url "$RPC_URL")" = 4663 ] || { echo "RPC is not Robinhood Chain (4663)."; exit 1; }
[ "$(cast call $MINER 'owner()(address)' --rpc-url "$RPC_URL")" = "$SENDER" ] || { echo "$SENDER is not OffMiner's owner."; exit 1; }

echo "Deploying OffmFeeShare(token $TOKEN, miner $MINER). Foundry will ask for the keystore password."
OUT=$(cd contracts && forge create src/OffmFeeShare.sol:OffmFeeShare --rpc-url "$RPC_URL" --account "$ACCOUNT" \
  --broadcast --constructor-args "$TOKEN" "$MINER")
echo "$OUT"
SHARE=$(echo "$OUT" | awk '/Deployed to:/ {print $3}')
[ -n "$SHARE" ] || { echo "No address in forge output."; exit 1; }

accrued=$(cast call $MINER 'treasuryEth()(uint256)' --rpc-url "$RPC_URL" | cut -d' ' -f1)
if [ "$KEEP_ACCRUED" = 1 ] && [ "$accrued" != 0 ]; then
  echo "Sending the $accrued wei accrued so far to the current treasury first."
  cast send $MINER 'withdrawTreasury()' --rpc-url "$RPC_URL" --account "$ACCOUNT"
fi

echo "Setting OffMiner's treasury to $SHARE."
cast send $MINER 'setTreasury(address)' "$SHARE" --rpc-url "$RPC_URL" --account "$ACCOUNT"
[ "$(cast call $MINER 'treasury()(address)' --rpc-url "$RPC_URL")" = "$(cast to-check-sum-address "$SHARE")" ] || { echo "treasury did not change"; exit 1; }

echo "Verifying the source on Sourcify."
(cd contracts && forge verify-contract "$SHARE" src/OffmFeeShare.sol:OffmFeeShare --chain 4663 --verifier sourcify \
  --constructor-args "$(cast abi-encode 'c(address,address)' "$TOKEN" "$MINER")" --watch) || echo "Verify by hand later."

echo
echo "OffmFeeShare  $SHARE"
echo "OffMiner treasury is now $SHARE. Fees from every round now stream to \$OFFM stakers."
