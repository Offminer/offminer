#!/usr/bin/env bash
# Deploys OffMiner to Robinhood Chain mainnet from a Foundry keystore, then records the addresses for the site
# (web/assets/js/deployments.js). The private key and its password never leave this machine: Foundry asks for them.
#
#   bash tools/deploy-mainnet.sh
#
#   ACCOUNT   keystore name                  (default offminer-deployer; imported first if missing)
#   SENDER    deployer address               (default 0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63)
#   RPC_URL   Robinhood Chain RPC             (default https://robinhood.drpc.org)
#   MIN_ETH   wait until SENDER holds this    (default 0.0003)
#   TREASURY  fee recipient                   (default SENDER)
#   CHAIN, NET  only for testing against a local node (defaults 4663, robinhood)
set -euo pipefail
cd "$(dirname "$0")/.."

ACCOUNT=${ACCOUNT:-offminer-deployer}
SENDER=${SENDER:-0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63}
RPC_URL=${RPC_URL:-https://robinhood.drpc.org}
MIN_ETH=${MIN_ETH:-0.0003}
CHAIN=${CHAIN:-4663}
NET=${NET:-robinhood}
export TREASURY=${TREASURY:-$SENDER}

# Public RPCs rate-limit; retry reads a few times instead of failing the whole run.
retry() { local n=0; until "$@"; do n=$((n + 1)); [ $n -ge 6 ] && return 1; sleep 10; done; }

chain=$(retry cast chain-id --rpc-url "$RPC_URL")
[ "$chain" = "$CHAIN" ] || { echo "RPC $RPC_URL is chain $chain, expected $CHAIN."; exit 1; }

if [ ! -f "$HOME/.foundry/keystores/$ACCOUNT" ]; then
  echo "No keystore named '$ACCOUNT' yet. Paste the private key of $SENDER, then choose a password."
  echo "Both stay on this machine, encrypted in ~/.foundry/keystores."
  cast wallet import "$ACCOUNT" --interactive
fi

echo "Waiting for at least $MIN_ETH ETH on $SENDER (chain $CHAIN). Bridge from Ethereum if you have not yet."
until bal=$(cast balance "$SENDER" --ether --rpc-url "$RPC_URL" 2>/dev/null) && awk -v b="$bal" -v m="$MIN_ETH" 'BEGIN { exit !(b + 0 >= m + 0) }'; do
  printf '.'
  sleep 20
done
echo " balance: $bal ETH"

echo "Deploying OffMiner (treasury $TREASURY). Foundry will ask for the keystore password."
(cd contracts && forge script script/Deploy.s.sol --rpc-url "$RPC_URL" --broadcast --slow \
  --account "$ACCOUNT" --sender "$SENDER" --compute-units-per-second 60 ${EXTRA_ARGS:-})

RUN="contracts/broadcast/Deploy.s.sol/$CHAIN/run-latest.json"
MINER=$(jq -r '[.transactions[] | select(.contractName == "OffMiner")][0].contractAddress' "$RUN")
MINER=$(cast to-check-sum-address "$MINER")
FROM=$(jq -r '.transactions[0].transaction.from' "$RUN")
BLOCK=$(($(jq -r '.receipts[0].blockNumber' "$RUN")))
OFFM=$(retry cast call "$MINER" "offm()(address)" --rpc-url "$RPC_URL")
node tools/set-deployment.js "$NET" "$MINER" "$OFFM" "$BLOCK"

echo
echo "OffMiner  $MINER"
echo "OFFM      $OFFM"
echo "block     $BLOCK   deployer $FROM"
echo "Recorded in web/assets/js/deployments.js. Commit and push it to put the site live on these contracts."
