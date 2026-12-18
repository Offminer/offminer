// OffMiner keeper: calls crank() whenever a round is due to close or settle.
// It has no special rights; anyone can run one, and several can run at once.
//
//   KEEPER_KEY=0x...            private key of a wallet with a little ETH for gas (required)
//   RPC_URL=https://...         Robinhood Chain RPC (default: the public endpoint)
//   MINER=0x...                 OffMiner address (default: web/assets/js/deployments.js)
//   NET=robinhood|local         which deployment to read when MINER is not set (default robinhood)
//
//   npm run keeper
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { minerAbi } from '../web/assets/js/abi.js';
import deployments from '../web/assets/js/deployments.js';

const net = process.env.NET || 'robinhood';
const RPC_URL = process.env.RPC_URL || (net === 'local' ? 'http://127.0.0.1:8545' : 'https://rpc.mainnet.chain.robinhood.com');
const MINER = process.env.MINER || deployments[net]?.miner;
const KEY = process.env.KEEPER_KEY;
const EVERY = Number(process.env.INTERVAL_MS || 1000);

if (!KEY || !/^0x[0-9a-fA-F]{64}$/.test(KEY)) throw new Error('Set KEEPER_KEY to the keeper wallet private key (0x + 64 hex).');
if (!/^0x[0-9a-fA-F]{40}$/.test(MINER || '')) throw new Error('No OffMiner address: set MINER or record a deployment first.');

const transport = http(RPC_URL, { retryCount: 2, timeout: 15_000 });
const pub = createPublicClient({ transport });
const chainId = await pub.getChainId();
const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC_URL] } } };
const account = privateKeyToAccount(KEY);
const wallet = createWalletClient({ account, chain, transport });

console.log(`keeper ${account.address} on chain ${chainId}, OffMiner ${MINER}, every ${EVERY}ms`);

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const needed = await pub.readContract({ address: MINER, abi: minerAbi, functionName: 'crankNeeded' });
    if (!needed) return;
    const { request } = await pub.simulateContract({ address: MINER, abi: minerAbi, functionName: 'crank', account });
    const hash = await wallet.writeContract(request);
    const receipt = await pub.waitForTransactionReceipt({ hash, pollingInterval: 250 });
    const s = await pub.readContract({ address: MINER, abi: minerAbi, functionName: 'state' });
    console.log(`${new Date().toISOString()} crank ${receipt.status} ${hash} round=${s.currentRoundId} settledBelow=${s.settleCursor}`);
  } catch (e) {
    console.warn(`${new Date().toISOString()} ${e.shortMessage || e.message}`);
  } finally {
    busy = false;
  }
}

setInterval(tick, EVERY);
tick();
