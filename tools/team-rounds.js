// Team test rounds: plays real rounds on the live contract from one wallet, to show every path working on mainnet:
// deploy, close, strike, settle, claim, Vault staking and fees, and the treasury withdrawal.
//
// Each round deploys the minimum on all 30 tiles, so this wallet is always on the winning tile and gets the pot
// back (90% of what it deployed); the 10% fee goes half to the Vault, which this wallet stakes in, and half to the
// treasury, which is this wallet too when it is the deployer. What it really costs is gas: about 0.00002 ETH a round.
// The site labels these rounds "team test" (one miner, the team wallet), so nobody mistakes them for player activity.
//
//   ACCOUNT=offminer-deployer ROUNDS=5 node tools/team-rounds.js      (password asked in this terminal)
//   KEY=0x... ROUNDS=5 node tools/team-rounds.js
//   RPC_URL, MINER, NET as for the keeper. CRANK=1 lets this script crank itself when no keeper is running.
import { spawnSync } from 'node:child_process';
import { createPublicClient, createWalletClient, fallback, formatEther, http, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { minerAbi, tokenAbi } from '../web/assets/js/abi.js';
import deployments from '../web/assets/js/deployments.js';

const net = process.env.NET || 'robinhood';
const RPC_URLS = (process.env.RPC_URL || (net === 'local' ? 'http://127.0.0.1:8545' : 'https://rpc.mainnet.chain.robinhood.com,https://offminer.com/rpc,https://robinhood.drpc.org'))
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);
const MINER = process.env.MINER || deployments[net]?.miner;
const ROUNDS = Number(process.env.ROUNDS || 5);
const SELF_CRANK = process.env.CRANK === '1';
const EXPLORER = net === 'robinhood' ? 'https://robinhoodchain.blockscout.com' : '';
const ALL_TILES = (1n << 30n) - 1n;

function loadKey() {
  if (process.env.KEY) return process.env.KEY;
  const name = process.env.ACCOUNT;
  if (!name) throw new Error('Set ACCOUNT to a Foundry keystore name, or KEY to a private key.');
  console.log(`Unlocking keystore "${name}".`);
  const out = spawnSync('cast', ['wallet', 'decrypt-keystore', name], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' });
  const key = out.stdout?.match(/0x[0-9a-fA-F]{64}/)?.[0];
  if (out.status !== 0 || !key) throw new Error(`Could not unlock keystore "${name}".`);
  return key;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eth = (wei) => `${Number(formatEther(wei)).toFixed(6)} ETH`;
const link = (hash) => (EXPLORER ? `${EXPLORER}/tx/${hash}` : hash);

const account = privateKeyToAccount(loadKey());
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
const transport = fallback(URLS.map((u) => http(u, { retryCount: 2, retryDelay: 400, timeout: 15_000 })));
const pub = createPublicClient({ transport });
const chainId = await pub.getChainId();
const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: URLS } } };
const wallet = createWalletClient({ account, chain, transport });
const read = (functionName, args = []) => pub.readContract({ address: MINER, abi: minerAbi, functionName, args });
const OFFM = await read('offm');
const readOffm = (functionName, args = []) => pub.readContract({ address: OFFM, abi: tokenAbi, functionName, args });

async function send(label, request) {
  for (let attempt = 1; ; attempt++) {
    try {
      const hash = await wallet.writeContract({ address: MINER, abi: minerAbi, ...request });
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== 'success') {
        // Mined in the same block as a crank from the shared wallet, a call can revert once and pass a moment later.
        // Only retry if a fresh simulation says it will pass now.
        if (attempt < 3) {
          await sleep(4000);
          const ok = await pub.simulateContract({ address: MINER, abi: minerAbi, account, ...request }).then(() => true, () => false);
          if (ok) {
            console.log(`  ${label}: reverted once, retrying`);
            continue;
          }
        }
        throw new Error(`${label} reverted`);
      }
      console.log(`  ${label.padEnd(16)} ${link(hash)}`);
      return receipt;
    } catch (e) {
      const msg = (e.shortMessage || e.message || String(e)).split('\n')[0];
      // The keeper may share this wallet: a nonce clash just needs another try.
      if (attempt < 4 && /nonce|replacement|underpriced|timeout|fetch/i.test(msg)) {
        console.log(`  ${label}: ${msg}; retrying`);
        await sleep(3000);
        continue;
      }
      throw e;
    }
  }
}

async function waitSettled(id) {
  for (let i = 0; ; i++) {
    const [r] = await read('getRound', [id]);
    if (r.settled) return r;
    const now = Number((await pub.getBlock()).timestamp);
    // After a grace period with no keeper, crank ourselves (only with CRANK=1, to stay out of the keeper's way).
    if (SELF_CRANK && now > Number(r.end) + 20 && (await read('crankNeeded'))) await send('crank', { functionName: 'crank' });
    if (i % 10 === 0) console.log(`  waiting for round ${id} to close and settle (${Math.max(0, Number(r.end) - now)}s on the clock)`);
    await sleep(4000);
  }
}

const s0 = await read('state');
const per = s0.minDeploy;
const stake = 30n * per;
const balance = await pub.getBalance({ address: account.address });
console.log(`team wallet ${account.address}, balance ${eth(balance)}`);
console.log(`OffMiner ${MINER}, ${ROUNDS} rounds of ${eth(stake)} (${eth(per)} on each of 30 tiles)`);
if (balance < stake + 100_000_000_000_000n) throw new Error(`Needs at least ${eth(stake + 100_000_000_000_000n)} to play one round and pay gas.`);

// Claim anything an earlier run left behind.
{
  const count = await read('userRoundCount', [account.address]);
  const ids = count ? await read('getUserRounds', [account.address, 0n, count]) : [];
  const open = [];
  for (const id of ids) {
    const [r] = await read('getRound', [id]);
    if (r.settled && !(await read('claimed', [id, account.address]))) open.push(id);
  }
  if (open.length) {
    console.log(`\nclaiming ${open.length} earlier round${open.length === 1 ? '' : 's'} (${open.join(', ')})`);
    await send('claim earlier', { functionName: 'claim', args: [open] });
  }
}

for (let n = 1; n <= ROUNDS; n++) {
  console.log(`\nround ${n} of ${ROUNDS}`);
  const receipt = await send('deploy 30 tiles', { functionName: 'deploy', args: [ALL_TILES, per], value: stake });
  const [deployed] = parseEventLogs({ abi: minerAbi, logs: receipt.logs, eventName: 'Deployed' });
  const id = deployed.args.id;
  const r = await waitSettled(id);
  console.log(`  round ${id}: tile ${r.winningTile} struck, pot ${eth(r.pot)}, ${formatEther(r.reward)} OFFM${r.luckyStrike ? ', Lucky Strike' : ''}${r.motherlode ? ', Mother Lode!' : ''}`);
  await send('claim', { functionName: 'claim', args: [[id]] });

  // After the first round, stake half the OFFM so the Vault earns fees from the rounds that follow.
  if (n === 1 && ROUNDS > 1) {
    const offm = await readOffm('balanceOf', [account.address]);
    const half = offm / 2n;
    if (half > 0n) {
      const hash = await wallet.writeContract({ address: OFFM, abi: tokenAbi, functionName: 'approve', args: [MINER, half] });
      await pub.waitForTransactionReceipt({ hash });
      console.log(`  ${'approve OFFM'.padEnd(16)} ${link(hash)}`);
      await send(`stake ${formatEther(half)}`, { functionName: 'stake', args: [half] });
    }
  }
}

console.log('\nwrapping up');
const [vaultEth] = await read('vaultPending', [account.address]).catch(() => [0n]);
if (vaultEth > 0n || ROUNDS > 1) await send('claimVault', { functionName: 'claimVault' }).catch((e) => console.log(`  claimVault: ${e.shortMessage || e.message}`));
if ((await read('state')).treasuryEth > 0n) await send('withdrawTreasury', { functionName: 'withdrawTreasury' });
const end = await read('state');
console.log(`\ndone: ${end.minedRounds} rounds mined on this contract, ${formatEther(end.totalOffmMined)} OFFM mined, balance ${eth(await pub.getBalance({ address: account.address }))}`);
