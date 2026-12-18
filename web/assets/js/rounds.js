// Round history: every settled round, deploy and OFFM holder, rebuilt in the browser from the
// contract's own events on Robinhood Chain. Nothing here is cached or served by us.
import { $, fmt } from './site.js';
import { LIVE, NET, MINER, DEPLOYMENT, explorerTx, explorerAddr } from './config.js';
import { chain, pub, read, readToken, offmToken, short } from './chain.js';
import { createPublicClient, fallback, http } from '../vendor/viem.js';
import { minerAbi, tokenAbi } from './abi.js';
import { STOCKS } from './stocks.js';

// The deployer wallet. A round it played alone is a disclosed team test round.
const TEAM = '0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63'.toLowerCase();
const FROM = BigInt(DEPLOYMENT.block || 0);
const ZERO = '0x0000000000000000000000000000000000000000';

// Event history spans many blocks. Free public RPCs cap eth_getLogs at about 100 blocks, so logs are read
// only from the official endpoint, then from this site's /rpc proxy of that same endpoint.
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const LOG_URLS = [NET.rpcUrls[0], NET.proxy && (local ? 'https://offminer.com/rpc' : new URL(NET.proxy, location.origin).href)].filter(Boolean);
const logs = createPublicClient({ chain, transport: fallback(LOG_URLS.map((u) => http(u, { retryCount: 1, timeout: 20_000 }))) });

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const txLink = (hash) => `<a class="mono-link" href="${explorerTx(hash)}" target="_blank" rel="noopener">${hash.slice(0, 10)}…</a>`;
const who = (addr) => {
  const a = addr.toLowerCase();
  const name = a === TEAM ? 'team wallet' : a === MINER.toLowerCase() ? 'OffMiner contract' : '';
  return `<a class="mono-link" href="${explorerAddr(addr)}" target="_blank" rel="noopener">${short(addr)}</a>${name ? ` <span class="badge">${name}</span>` : ''}`;
};
const bits = (mask) => {
  let n = 0;
  for (let m = BigInt(mask); m; m &= m - 1n) n++;
  return n;
};
const status = (text, ok) => {
  const el = $('[data-rec-status]');
  $('span', el).textContent = text;
  $('.proof-dot', el).className = `proof-dot ${ok ? 'is-ok' : 'is-wait'}`;
};

async function load() {
  const token = await offmToken();
  const [s, block, settled, deploys, transfers, supply] = await Promise.all([
    read('state'),
    pub.getBlockNumber(),
    logs.getContractEvents({ address: MINER, abi: minerAbi, eventName: 'RoundSettled', fromBlock: FROM }),
    logs.getContractEvents({ address: MINER, abi: minerAbi, eventName: 'Deployed', fromBlock: FROM }),
    logs.getContractEvents({ address: token, abi: tokenAbi, eventName: 'Transfer', fromBlock: FROM }),
    readToken('totalSupply'),
  ]);

  // Who mined each round, straight from the Deployed events.
  const minersOf = new Map();
  for (const d of deploys) {
    const id = d.args.id.toString();
    if (!minersOf.has(id)) minersOf.set(id, new Set());
    minersOf.get(id).add(d.args.miner.toLowerCase());
  }
  const everyone = new Set(deploys.map((d) => d.args.miner.toLowerCase()));
  const players = [...everyone].filter((a) => a !== TEAM).length;

  // OFFM balances from Transfer events: mints come from the zero address.
  const bal = new Map();
  for (const { args: { from, to, value } } of transfers) {
    if (from !== ZERO) bal.set(from, (bal.get(from) || 0n) - value);
    if (to !== ZERO) bal.set(to, (bal.get(to) || 0n) + value);
  }
  const holders = [...bal].filter(([, v]) => v > 0n).sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));

  const stat = (k, v) => ($(`[data-stat="${k}"]`).textContent = v);
  stat('rounds', Number(s.minedRounds).toLocaleString('en-US'));
  stat('eth', `${fmt.eth(s.totalEthDeployed)} ETH`);
  stat('miners', everyone.size ? `${everyone.size}${everyone.has(TEAM) ? ` (${players} + team)` : ''}` : '0');
  stat('supply', `${fmt.tok(supply)} OFFM`);
  stat('holders', holders.length.toLocaleString('en-US'));
  stat('staked', `${fmt.tok(s.totalStaked)} OFFM`);

  $('[data-rounds]').innerHTML = settled.length
    ? [...settled].reverse().slice(0, 200).map((e) => {
        const a = e.args;
        const st = STOCKS[a.winningTile] || { t: `tile ${a.winningTile}`, n: '', logo: '/assets/img/logo.svg' };
        const set = minersOf.get(a.id.toString()) || new Set();
        const team = set.size === 1 && set.has(TEAM);
        const extras = [a.luckyStrike && 'Lucky Strike', a.motherlode && `Mother Lode +${fmt.tok(a.motherlodeReward)} OFFM`].filter(Boolean);
        return `<tr>
          <td class="mono">#${a.id}</td>
          <td><span class="stock-cell"><img src="${st.logo}" alt="">${esc(st.t)}<small>${esc(st.n)}</small></span></td>
          <td>${set.size}${team ? ' <span class="badge">team test round</span>' : set.has(TEAM) ? ' <span class="badge">incl. team wallet</span>' : ''}</td>
          <td class="n">${fmt.eth(a.totalDeployed)}</td>
          <td class="n">${a.winningDeployed > 0n ? fmt.eth(a.pot) : '<span title="No miner was on the struck tile, so the ETH rolls into the next winning pot.">rolled over</span>'}</td>
          <td class="n">${a.winningDeployed > 0n ? fmt.tok(a.reward) : '<span title="No miner was on the struck tile, so the OFFM went to the Mother Lode pool.">to Mother Lode</span>'}</td>
          <td><span class="flags">${extras.map((x) => `<span class="badge">${x}</span>`).join('') || '–'}</span></td>
          <td>${txLink(e.transactionHash)}</td>
        </tr>`;
      }).join('')
    : `<tr><td colspan="8" class="empty">No round has been struck yet. Round ${s.currentRoundId} is open; its clock starts with the first deploy.</td></tr>`;

  $('[data-deploys]').innerHTML = deploys.length
    ? [...deploys].reverse().slice(0, 25).map((d) => `<tr>
          <td class="mono">#${d.args.id}</td>
          <td>${who(d.args.miner)}</td>
          <td class="n">${bits(d.args.tileMask)}</td>
          <td class="n">${fmt.eth(d.args.total)}</td>
          <td>${txLink(d.transactionHash)}</td>
        </tr>`).join('')
    : '<tr><td colspan="5" class="empty">No deploys yet.</td></tr>';

  $('[data-holders]').innerHTML = holders.length
    ? holders.slice(0, 100).map(([addr, v]) => `<tr>
          <td>${who(addr)}</td>
          <td class="n">${fmt.tok(v)}</td>
          <td class="n">${supply ? ((Number(v) / Number(supply)) * 100).toFixed(2) : '0'}%</td>
        </tr>`).join('')
    : '<tr><td colspan="3" class="empty">No OFFM exists yet: supply is 0 until the first round settles.</td></tr>';

  status(`Read from ${NET.name} at block ${block.toLocaleString('en-US')}, ${new Date().toLocaleTimeString()}. Refreshes every 30 seconds.`, true);
}

let busy = false;
async function refresh() {
  if (busy || document.hidden) return;
  busy = true;
  try {
    await load();
  } catch (e) {
    console.warn('history', e);
    status('Could not reach Robinhood Chain just now. Retrying in 30 seconds.', false);
  } finally {
    busy = false;
  }
}

if (LIVE) {
  refresh();
  setInterval(refresh, 30_000);
} else status('No mainnet deployment is configured for this network.', false);
