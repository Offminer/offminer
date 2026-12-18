# OffMiner

**Mine US stocks on-chain.** OffMiner is a 60-second mining game on [Robinhood Chain](https://docs.robinhood.com/chain/)
mainnet. Thirty US stocks sit on one board. Players deploy ETH on the stocks they believe in; every round the chain
strikes one of them, its miners split the round's ETH and mine fresh OFFM on a Bitcoin-style halving schedule.

[![test](https://github.com/Offminer/offminer/actions/workflows/test.yml/badge.svg)](https://github.com/Offminer/offminer/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE)

[offminer.com](https://offminer.com) · [X @offminerdotcom](https://x.com/offminerdotcom) ·
[OffMiner on Blockscout](https://robinhoodchain.blockscout.com/address/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB?tab=contract)

This repository is the whole project: the smart contracts and their tests, the website at offminer.com, the keeper
bot that runs the rounds, and the deploy and test tooling. Everything the site shows is read from the chain in the
visitor's browser; there is no backend and no database.

---

## Contents

- [Deployments](#deployments)
- [How a round works](#how-a-round-works)
- [OFFM emission](#offm-emission)
- [Lucky Strike, Mother Lode, Stock Veins](#lucky-strike-mother-lode-stock-veins)
- [The Vault](#the-vault)
- [How the strike is decided](#how-the-strike-is-decided)
- [What the owner can and cannot do](#what-the-owner-can-and-cannot-do)
- [Verify it yourself](#verify-it-yourself)
- [Team test rounds](#team-test-rounds)
- [The website](#the-website)
- [Repository layout](#repository-layout)
- [Build and test](#build-and-test)
- [Run a keeper](#run-a-keeper)
- [Deploy your own](#deploy-your-own)
- [Security](#security)
- [Disclaimer](#disclaimer)

---

## Deployments

Robinhood Chain mainnet, chain id `4663`.

| Contract | Address | Source |
| --- | --- | --- |
| OffMiner | [`0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB`](https://robinhoodchain.blockscout.com/address/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB) | verified, exact match ([Blockscout](https://robinhoodchain.blockscout.com/address/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB?tab=contract), [Sourcify](https://repo.sourcify.dev/4663/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB)) |
| Mining rewards (in-game OFFM, 21M cap) | [`0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA`](https://robinhoodchain.blockscout.com/token/0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA) | verified, exact match ([Sourcify](https://repo.sourcify.dev/4663/0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA)) |
| OffmFeeShare (OffMiner's treasury, pays $OFFM stakers) | [`0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11`](https://robinhoodchain.blockscout.com/address/0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11) | verified, exact match ([Sourcify](https://repo.sourcify.dev/4663/0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11)) |

The mining-reward token is minted only by the OffMiner contract as rounds are played. It is a different contract from
**$OFFM**, the PonsFamily launchpad token at
[`0x75657904269c52228bd99941fb00d159aac241e7`](https://robinhoodchain.blockscout.com/token/0x75657904269c52228bd99941fb00d159aac241e7)
(1B supply), which rounds never mint.

**$OFFM and the game.** Since block `141002460` OffMiner's treasury is
[OffmFeeShare](contracts/src/OffmFeeShare.sol) ([`setTreasury` tx](https://robinhoodchain.blockscout.com/tx/0xa4a64e0d101d32128e89e44337a80e7f07e4da0b5cd634a56c4c137b848f29c1)), so the treasury's share of the
protocol fee on every round's ETH goes to $OFFM stakers. Anyone can move it there with `pull()` (or
`withdrawTreasury()` on OffMiner); each deposit streams to stakers over 7 days, pro-rata to stake. OffmFeeShare has no
owner and no admin functions, no lock-up and no fee. Stake at [offminer.com/stake](https://offminer.com/stake).
OffMiner's owner can still point the treasury elsewhere with `setTreasury`; `treasury()` on OffMiner shows where it
points now. The ETH that had accrued before the switch (0.001015 ETH) was sent to the previous treasury, the team
wallet, in [this tx](https://robinhoodchain.blockscout.com/tx/0xe09630d103d7a092655d92e0b5ec760bfcef79dbe8f1659e55392ce91b115b06).

Deployed at block `140897005` in transaction
[`0xf82d597d…4e1bed`](https://robinhoodchain.blockscout.com/tx/0xf82d597d732cb607c5975d7bd62273b169908e7010b812778199951ae14e1bed),
compiled with solc `0.8.28`, EVM `cancun`, optimizer on (200 runs). Constructor: treasury
`0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63`, round duration `60` seconds.

The same addresses are in [`web/assets/js/deployments.js`](web/assets/js/deployments.js), which the keeper and the
website read.

## How a round works

1. **Pick tiles.** The board has 30 tiles, one per US stock: AAPL, MSFT, NVDA, GOOGL, AMZN, META, TSLA, AVGO, NFLX,
   AMD, PLTR, COIN, HOOD, MSTR, JPM, V, MA, ORCL, CRM, COST, WMT, DIS, UBER, INTC, KO, NKE, MCD, ADBE, PYPL, BA.
2. **Deploy.** `deploy(tileMask, amountPerTile)` puts the same amount of ETH on every tile in the bitmask. The minimum
   is `0.0001 ETH` a tile. You can deploy several times in one round.
3. **The round closes** after 60 seconds. The contract records the next L2 block as the round's target block.
4. **The strike.** Once the target block exists, its hash decides one winning tile (see
   [How the strike is decided](#how-the-strike-is-decided)).
5. **Payout.** A 10% protocol fee is taken from the round's ETH. Everyone on the winning tile splits the rest, plus any
   rolled-over pot, pro-rata to their stake on that tile, and mines the round's OFFM.
6. **Claim** whenever you like with `claim(roundIds)`. Each round can be claimed once per wallet.

If nobody was on the winning tile, the round's ETH (after the fee) rolls over into the next paying round's pot.

Rounds advance themselves: every `deploy`, `claim` and the public `crank()` closes an expired round, opens the next one
and settles up to four closed rounds whose target block has passed. A round in which nobody deployed is left open past
its end until the next deploy closes it and opens a fresh 60-second round; empty rounds mint nothing.

## OFFM emission

| | |
| --- | --- |
| Reward per mined round | 50 OFFM |
| Halving | every 210,000 mined rounds |
| Maximum supply | 21,000,000 OFFM |
| Minter | the OffMiner contract only; no premine, no team allocation |

Only rounds with at least one deploy count as mined, so the halving clock follows real activity. Each mined round's
reward is split:

- **70%** to the miners on the winning tile, pro-rata (or to one of them in a Lucky Strike);
- **20%** to the Mother Lode pool;
- **10%** to Vault stakers (to the Mother Lode while nobody stakes).

If the winning tile was empty, the winners' 70% also goes to the Mother Lode.

## Lucky Strike, Mother Lode, Stock Veins

- **Lucky Strike**, 1 paying round in 4: the winning tile's whole OFFM share goes to a single miner on that tile, picked at
  random and weighted by stake. The ETH pot is still split pro-rata.
- **Mother Lode**, 1 paying round in 625: the entire Mother Lode pool pays out to the winning tile's miners, pro-rata.
- **Stock Veins**: the owner can attach a stock token to a tile. While the contract holds a reserve of that token,
  each round the tile wins drops a fixed amount of it to the tile's miners, pro-rata; winners withdraw it with
  `withdrawStock(token)`. Drops are paid only from tokens the contract holds, and tokens owed to miners are reserved
  and cannot be taken back. **No veins are funded on mainnet yet.**

## The Vault

Stake OFFM with `stake(amount)` to earn:

- half of the 10% protocol fee on every round's ETH (`vaultFeeShareBps = 5000`);
- 10% of every mined round's OFFM.

Rewards accrue per share and are claimed with `claimVault()`. `unstake(amount)` has no lock-up. While nothing is
staked, the Vault's fee share goes to the treasury and its OFFM share to the Mother Lode.

## How the strike is decided

On Arbitrum Orbit chains such as Robinhood Chain, `block.number` reports the parent chain's block and `blockhash()` is
not suitable for randomness. OffMiner reads L2 block numbers and hashes from the ArbSys precompile at `0x64`.

When a round closes, `targetBlock = arbBlockNumber() + 1`. When that block is in the past, the seed is

```solidity
seed = keccak256(abi.encode(arbBlockHash(targetBlock), roundId, entropy));
winningTile = uint256(seed) % 30;
```

`entropy` is updated by every deploy in the round (sender, tiles, amount, timestamp). If the target block is more than
250 blocks old when settlement is attempted, the round is re-targeted to a fresh future block instead of using an
expired hash. Lucky Strike and Mother Lode draws derive from the same seed with distinct salts.

## What the owner can and cannot do

The owner can:

- set the protocol fee, capped in code at 15% (currently 10%), and the Vault's share of it;
- set the minimum deploy, capped at 1 ETH (currently 0.0001 ETH);
- pause **new deploys** (claims, cranks, staking, unstaking and withdrawals keep working);
- change the treasury address, which receives the treasury share of fees via the public `withdrawTreasury()`
  (today it is OffmFeeShare, which pays $OFFM stakers);
- attach or detach Stock Veins, and recover stock tokens that are not reserved for miners.

The owner cannot mint OFFM, move ETH out of round pots or the Vault, move OFFM out of the contract, or take stock
tokens owed to miners. Ownership transfer is two-step (`transferOwnership`, then `acceptOwnership`).

## Verify it yourself

| Claim | Where to check |
| --- | --- |
| The deployed code is this source | Blockscout shows both contracts as verified with an exact match; or rebuild with `forge build` and compare. |
| Rounds are struck and paid on-chain | `RoundSettled` and `Claimed` events on the [OffMiner contract](https://robinhoodchain.blockscout.com/address/0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB?tab=logs). |
| OFFM comes only from play | [OFFM holders and transfers](https://robinhoodchain.blockscout.com/token/0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA); `mint` can only be called by OffMiner, and total supply equals `totalOffmMined`. |
| Where the fee goes | `feeBps` and `vaultFeeShareBps` in `state()`; `withdrawTreasury()` sends only `treasuryEth`, to `treasury()`. |
| $OFFM stakers get the treasury's share | `treasury()` on OffMiner returns `0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11`; on OffmFeeShare, `totalReceived()`, `totalPaid()` and `Funded` events. |
| Stock Veins | `VeinSet` events and `veins(tile)`. None are funded yet. |
| Everything on the site | The landing page's "Check it yourself" panel reads each of these live, with links. |

The site, the keeper and the scripts in this repository all talk to the same public RPC as anyone else:
`https://rpc.mainnet.chain.robinhood.com` (with `https://offminer.com/rpc`, a plain pass-through to it, as a fallback).

## Team test rounds

The team plays a few real rounds from the deployer wallet (`0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63`) with
[`tools/team-rounds.js`](tools/team-rounds.js), so every path is exercised on mainnet: deploy, close, strike, settle,
claim, Vault staking and fee payouts, and the treasury withdrawal. Each of those deploys puts the minimum on all 30
tiles. A round where the team wallet was the only miner is labelled **team test round**; a round other miners joined
too is labelled **incl. team wallet**. Neither counts the team as a player, and [offminer.com/rounds](https://offminer.com/rounds)
shows every one of them with its transaction.

```bash
ACCOUNT=<keystore> ROUNDS=5 node tools/team-rounds.js
```

## The website

`web/` is a static site served by Vercel (`vercel.json`): no build step, no backend.

- `index.html`: the landing page, with live round data, the "Check it yourself" panel and the 3D GPU hero
  (three.js, loaded after the page; its coin labels are the contract's real parameters).
- `mine.html`: the board. Connect a wallet, pick tiles, deploy, follow the round and claim.
- `vault.html`: stake OFFM and claim Vault rewards.
- `rounds.html`: the on-chain record. Every settled round, the latest deploys and every OFFM holder, rebuilt in the
  browser from the contract's `RoundSettled`, `Deployed` and `Transfer` events, each row linked to Blockscout.
- `docs.html`: the rules, the randomness, the contracts and the owner's limits.
- `assets/js/`: plain ES modules. `chain.js` and `config.js` set up viem against Robinhood Chain; `abi.js` and
  `deployments.js` are generated from the contracts and the deploy.
- `/rpc` on offminer.com is a Vercel rewrite to the official RPC, for visitors whose network cannot reach it directly.

Run it locally with `npm run serve` (port 5173). `npm run build` regenerates the ABI and the vendored viem and
three.js bundles.

## Repository layout

```
contracts/
  src/OffMiner.sol           the game: board, rounds, settlement, claims, Vault, veins
  src/OffMinerToken.sol      OFFM, an ERC-20 with a 21M cap, mintable only by OffMiner
  src/mocks/                 ArbSys and stock-token stand-ins for tests and local chains
  test/OffMiner.t.sol        21 Foundry tests, including a solvency fuzz test
  script/Deploy.s.sol        deploy script
  lib/forge-std              forge-std v1.18, vendored
  broadcast/…/4663/          the mainnet deploy transaction, as Foundry recorded it
keeper/keeper.js             the crank bot (Node, viem)
tools/
  deploy-mainnet.sh          deploy to Robinhood Chain from a Foundry keystore and record the addresses
  deploy-local.sh            full local setup on anvil, with mock stock veins
  fork-test.sh               end-to-end test of the live deployment on a mainnet fork
  team-rounds.js             the team test rounds (see above)
  export-abi.js              writes web/assets/js/abi.js from the compiled contracts
  set-deployment.js          writes web/assets/js/deployments.js
  serve.js                   local static server
web/                         the website (see above)
docs/operator-guide.id.md    operator notes in Indonesian: deploy, keeper, proxy
vercel.json                  hosting: clean URLs, cache and security headers, the /rpc rewrite
```

## Build and test

Requirements: [Foundry](https://getfoundry.sh) and Node 20 or later.

```bash
git clone https://github.com/Offminer/offminer.git
cd offminer
npm install
(cd contracts && forge build && forge test)
```

The test suite covers deploys and input checks, the full round cycle through the real crank path, re-targeting after
the hash window, pro-rata splits and fees, rollovers, Lucky Strike weighting, the Mother Lode, Vault accounting, Stock
Vein drops and withdrawals, the halving, pausing, admin limits, two-step ownership, and a fuzz test that the contract
always holds enough ETH for every claim.

**End-to-end on a mainnet fork.** `bash tools/fork-test.sh` forks Robinhood Chain, plays two rounds against the deployed
contract with fresh wallets while `keeper.js` does the cranking, and checks claims, the Vault and treasury fees. No real
ETH is spent. Note: on Robinhood Chain, anvil's well-known default accounts carry an EIP-7702 delegation to a sweeper
contract, so the script never uses them.

## Run a keeper

The keeper calls `crank()` when a round that holds ETH has ended and again when a closed round can settle. It has no
special rights; anyone can run one, and several can run at once. Empty rounds are left for the next deploy, so an idle
board costs nothing. Each played round costs the keeper two transactions, roughly 67k and 150–300k gas.

```bash
# sign with a Foundry keystore (password asked in the terminal)
KEEPER_ACCOUNT=my-keeper npm run keeper

# or with a key held as a secret on a server
KEEPER_KEY=0x... npm run keeper
```

| Variable | Default |
| --- | --- |
| `RPC_URL` | `https://rpc.mainnet.chain.robinhood.com,https://offminer.com/rpc,https://robinhood.drpc.org` (tried in order) |
| `MINER` | the `robinhood` entry in `web/assets/js/deployments.js` |
| `IDLE_MS` | `15000`: how often to look while no round needs the keeper |
| `CRANK_EMPTY` | unset; `1` cranks empty rounds too |

## Deploy your own

Local chain:

```bash
anvil --block-time 1
bash tools/deploy-local.sh
NET=local KEEPER_KEY=<an anvil key> CRANK_EMPTY=1 npm run keeper
```

Robinhood Chain mainnet, from a Foundry keystore (it waits for gas money, deploys and records the addresses):

```bash
SENDER=<your address> ACCOUNT=<keystore name> bash tools/deploy-mainnet.sh
```

Bridge ETH to Robinhood Chain through the official routes listed in the
[Robinhood Chain docs](https://docs.robinhood.com/chain/bridging/).

## Security

See [SECURITY.md](SECURITY.md). Please report vulnerabilities privately rather than in a public issue.

## Disclaimer

OffMiner is an independent project. It is not affiliated with, endorsed by or sponsored by Robinhood or any company
whose stock appears on the board; company names and tickers only identify the tiles. OFFM is a game token, not a share
or claim on any company. Mining is a game of chance: in every round 29 of 30 tiles lose. Nothing here is investment
advice. The contracts have not been audited by a third party; use them at your own risk.

## License

[MIT](LICENSE)
