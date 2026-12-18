// OffMiner keeper: calls crank() when a round with ETH in it is due to close, and when a closed round can settle.
// It has no special rights; anyone can run one, and several can run at once.
//
// An empty round is left open past its end: nothing in it can be mined, and the next deploy() closes it and opens a
// fresh round itself. So an idle board costs the keeper nothing. Set CRANK_EMPTY=1 to crank every round anyway.
// Between rounds it sleeps until the open round ends, and looks in every IDLE_MS while the board is empty.
//
//   KEEPER_ACCOUNT=name         Foundry keystore to sign with; its password is asked for in this terminal
//   KEEPER_KEY=0x...            or a raw private key (for servers that hold it as a secret)
//   RPC_URL=https://a,https://b RPC endpoints, tried in order (default: official, offminer.com/rpc, drpc mirror)
//   MINER=0x...                 OffMiner address (default: web/assets/js/deployments.js)
//   NET=robinhood|local         which deployment to read when MINER is not set (default robinhood)
//   IDLE_MS=15000               how often to look while no round needs the keeper (default 15000, 2000 locally)
//
//   KEEPER_ACCOUNT=offminer-deployer npm run keeper
import { spawnSync } from 'node:child_process';
import { createPublicClient, createWalletClient, fallback, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { minerAbi } from '../web/assets/js/abi.js';
import deployments from '../web/assets/js/deployments.js';

const net = process.env.NET || 'robinhood';
const local = net === 'local';
const RPC_URLS = (
  process.env.RPC_URL ||
  (local ? 'http://127.0.0.1:8545' : 'https://rpc.mainnet.chain.robinhood.com,https://offminer.com/rpc,https://robinhood.drpc.org')
)
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);
const MINER = process.env.MINER || deployments[net]?.miner;
const IDLE_MS = Number(process.env.IDLE_MS || (local ? 2000 : 15000));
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const why = (e) => (e.shortMessage || e.message || String(e)).split('\n')[0];

/// Start-up reads: keep trying rather than exit, so a busy RPC cannot stop the keeper after the password is in.
async function patiently(label, fn) {
  for (let wait = 2000; ; wait = Math.min(wait * 2, 60_000)) {
    try {
      return await fn();
    } catch (e) {
      console.warn(`${stamp()} ${label}: ${why(e)}; retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

// Drop endpoints this machine cannot reach (a blocked host fails on every call), so each request goes straight to a
// working one instead of first spending its retries on a dead one. Rounds settle from a block hash that the chain only
// keeps for 250 blocks, about 30 seconds on Robinhood Chain, so a slow crank means a round is retargeted, not settled.
async function reachable(urls) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });
  const ok = await Promise.all(urls.map(async (u) => {
    try {
      const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(8000) });
      return r.ok && 'result' in (await r.json());
    } catch {
      return false;
    }
  }));
  const live = urls.filter((_, i) => ok[i]);
  for (const u of urls) if (!live.includes(u)) console.warn(`rpc ${u} is not reachable from here; skipping it`);
  return live.length ? live : urls;
}
const URLS = await reachable(RPC_URLS);
const transport = fallback(URLS.map((u) => http(u, { batch: { wait: 10 }, retryCount: 1, retryDelay: 400, timeout: 10_000 })));
const pub = createPublicClient({ transport });
const chainId = await patiently('chain id', () => pub.getChainId());
const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: URLS } } };
const account = privateKeyToAccount(KEY);
const wallet = createWalletClient({ account, chain, transport });
const read = (functionName, args) => pub.readContract({ address: MINER, abi: minerAbi, functionName, args });

let balance = await patiently('balance', () => pub.getBalance({ address: account.address }));
console.log(`keeper ${account.address} on chain ${chainId}, OffMiner ${MINER}`);
console.log(`rpc ${URLS.join(' > ')}`);
console.log(`gas balance ${formatEther(balance)} ETH${CRANK_EMPTY ? ', cranking empty rounds too' : ', empty rounds wait for the next deploy'}`);

let idleRound = null;

/// One look at the contract; returns how long to wait before the next one.
async function tick() {
  const [needed, s] = await Promise.all([read('crankNeeded'), read('state')]);
  const [r] = await read('getRound', [s.currentRoundId]);
  const msLeft = (Number(r.end) - Number(s.timestamp)) * 1000;
  const settling = s.settleCursor < s.currentRoundId; // a closed round waits for its deciding block
  if (!needed) return settling ? 1000 : Math.max(500, Math.min(IDLE_MS, msLeft + 500));

  if (!CRANK_EMPTY && !settling && r.totalDeployed === 0n) {
    if (idleRound !== s.currentRoundId) console.log(`${stamp()} round ${s.currentRoundId} is empty; waiting for a deploy`);
    idleRound = s.currentRoundId;
    return IDLE_MS;
  }
  idleRound = null;

  const { request } = await pub.simulateContract({ address: MINER, abi: minerAbi, functionName: 'crank', account });
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash, pollingInterval: 250 });
  const after = await read('state');
  const cost = receipt.gasUsed * receipt.effectiveGasPrice;
  balance = balance > cost ? balance - cost : 0n;
  console.log(`${stamp()} crank ${receipt.status} ${hash} round=${after.currentRoundId} settledBelow=${after.settleCursor} gas=${receipt.gasUsed} left=${formatEther(balance)} ETH`);
  if (balance < LOW) {
    balance = await pub.getBalance({ address: account.address });
    if (balance < LOW) console.warn(`${stamp()} LOW GAS: ${formatEther(balance)} ETH left. Send ETH on chain ${chainId} to ${account.address}.`);
  }
  return 1000;
}

for (;;) {
  let wait;
  try {
    wait = await tick();
  } catch (e) {
    console.warn(`${stamp()} ${why(e)}`);
    wait = 5000;
  }
  await sleep(wait);
}
