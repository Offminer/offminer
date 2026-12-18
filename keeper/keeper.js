// OffMiner keeper: calls crank() when a round with ETH in it is due to close, and when a closed round can settle.
// It has no special rights; anyone can run one, and several can run at once.
//
// An empty round is left open past its end: nothing in it can be mined, and the next deploy() closes it and opens a
// fresh round itself. So an idle board costs the keeper nothing. Set CRANK_EMPTY=1 to crank every round anyway.
//
//   KEEPER_ACCOUNT=name         Foundry keystore to sign with; its password is asked for in this terminal
//   KEEPER_KEY=0x...            or a raw private key (for servers that hold it as a secret)
//   RPC_URL=https://...         Robinhood Chain RPC (default: the public endpoint)
//   MINER=0x...                 OffMiner address (default: web/assets/js/deployments.js)
//   NET=robinhood|local         which deployment to read when MINER is not set (default robinhood)
//   INTERVAL_MS=2000            how often to look (default 2000, 1000 on a local chain)
//
//   KEEPER_ACCOUNT=offminer-deployer npm run keeper
import { spawnSync } from 'node:child_process';
import { createPublicClient, createWalletClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { minerAbi } from '../web/assets/js/abi.js';
import deployments from '../web/assets/js/deployments.js';

const net = process.env.NET || 'robinhood';
const local = net === 'local';
const RPC_URL = process.env.RPC_URL || (local ? 'http://127.0.0.1:8545' : 'https://rpc.mainnet.chain.robinhood.com');
const MINER = process.env.MINER || deployments[net]?.miner;
const EVERY = Number(process.env.INTERVAL_MS || (local ? 1000 : 2000));
const CRANK_EMPTY = process.env.CRANK_EMPTY === '1';
const LOW = 50_000_000_000_000n; // 0.00005 ETH: about a dozen cranks left

if (!/^0x[0-9a-fA-F]{40}$/.test(MINER || '')) throw new Error('No OffMiner address: set MINER or record a deployment first.');

/// The signing key: from KEEPER_KEY, or decrypted from a Foundry keystore by cast, which asks for the password on
/// this terminal. The key stays in this process and is never printed.
function loadKey() {
  if (process.env.KEEPER_KEY) return process.env.KEEPER_KEY;
  const name = process.env.KEEPER_ACCOUNT;
  if (!name) throw new Error('Set KEEPER_ACCOUNT to a Foundry keystore name, or KEEPER_KEY to a private key.');
  console.log(`Unlocking keystore "${name}".`);
  const out = spawnSync('cast', ['wallet', 'decrypt-keystore', name], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' });
  const key = out.stdout?.match(/0x[0-9a-fA-F]{64}/)?.[0];
  if (out.status !== 0 || !key) throw new Error(`Could not unlock keystore "${name}".`);
  return key;
}

const KEY = loadKey();
if (!/^0x[0-9a-fA-F]{64}$/.test(KEY)) throw new Error('The keeper key must be 0x + 64 hex characters.');

const transport = http(RPC_URL, { retryCount: 3, retryDelay: 1500, timeout: 15_000 });
const pub = createPublicClient({ transport });
const chainId = await pub.getChainId();
const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC_URL] } } };
const account = privateKeyToAccount(KEY);
const wallet = createWalletClient({ account, chain, transport });

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
let balance = await pub.getBalance({ address: account.address });
console.log(`keeper ${account.address} on chain ${chainId}, OffMiner ${MINER}, every ${EVERY}ms`);
console.log(`gas balance ${formatEther(balance)} ETH${CRANK_EMPTY ? ', cranking empty rounds too' : ', empty rounds wait for the next deploy'}`);

let busy = false;
let idleRound = null;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const needed = await pub.readContract({ address: MINER, abi: minerAbi, functionName: 'crankNeeded' });
    if (!needed) return;
    if (!CRANK_EMPTY) {
      // Nothing to settle and the open round is empty: leave it for the next deploy.
      const s = await pub.readContract({ address: MINER, abi: minerAbi, functionName: 'state' });
      if (s.settleCursor >= s.currentRoundId) {
        const [r] = await pub.readContract({ address: MINER, abi: minerAbi, functionName: 'getRound', args: [s.currentRoundId] });
        if (r.totalDeployed === 0n) {
          if (idleRound !== s.currentRoundId) console.log(`${stamp()} round ${s.currentRoundId} is empty; waiting for a deploy`);
          idleRound = s.currentRoundId;
          return;
        }
      }
    }
    idleRound = null;
    const { request } = await pub.simulateContract({ address: MINER, abi: minerAbi, functionName: 'crank', account });
    const hash = await wallet.writeContract(request);
    const receipt = await pub.waitForTransactionReceipt({ hash, pollingInterval: 250 });
    const s = await pub.readContract({ address: MINER, abi: minerAbi, functionName: 'state' });
    const cost = receipt.gasUsed * receipt.effectiveGasPrice;
    balance = balance > cost ? balance - cost : 0n;
    console.log(`${stamp()} crank ${receipt.status} ${hash} round=${s.currentRoundId} settledBelow=${s.settleCursor} gas=${receipt.gasUsed} left=${formatEther(balance)} ETH`);
    if (balance < LOW) {
      balance = await pub.getBalance({ address: account.address });
      if (balance < LOW) console.warn(`${stamp()} LOW GAS: ${formatEther(balance)} ETH left. Send ETH on chain ${chainId} to ${account.address}.`);
    }
  } catch (e) {
    console.warn(`${stamp()} ${e.shortMessage || e.message}`);
  } finally {
    busy = false;
  }
}

setInterval(tick, EVERY);
tick();
