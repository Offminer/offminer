// The board: live round, tile selection, deploy, strikes, claims and stock credits.
import { $, $$, h, fmt, toast, pickWallet } from './site.js';
import { STOCKS, TILE_COUNT } from './stocks.js';
import { LIVE, NET, MINER, BURNER } from './config.js';
import { pub, read, readToken, wallet, onWallet, onRightChain, switchChain, write } from './chain.js';
import { parseEther } from '../vendor/viem.js';
import { erc20Abi } from './abi.js';
import { readMineLink } from './minelink.js';

const ZERO = '0x0000000000000000000000000000000000000000';
const board = $('[data-board]');
const amountInput = $('[data-amount]');
const deployBtn = $('[data-deploy]');
const claimBtn = $('[data-claim]');
const crankBtn = $('[data-crank]');

const selected = new Set(JSON.parse(localStorage.getItem('offminer:sel') || '[]').filter((i) => i >= 0 && i < TILE_COUNT));

// A signing link (/mine?tiles=NVDA,TSLA&eth=0.0001, from the MCP server, the bots or the agentic page) fills in the
// tiles and the amount a tile. It replaces the saved selection, so the board shows only what the link names. Nothing
// is sent: the visitor connects, checks and presses Deploy. What the link gets wrong is left out and said in a note.
const fromLink = readMineLink(location.search);
if (fromLink.tiles) {
  selected.clear();
  fromLink.tiles.forEach((i) => selected.add(i));
  localStorage.setItem('offminer:sel', JSON.stringify([...selected]));
}
if (fromLink.eth) amountInput.value = fromLink.eth;
const live = {
  state: null,
  round: null,
  totals: Array(TILE_COUNT).fill(0n),
  miners: Array(TILE_COUNT).fill(0),
  mine: Array(TILE_COUNT).fill(0n),
  skew: 0,
  error: false,
  crankNeededSince: 0,
  lastCursor: null,
  claimIds: [],
  veins: Array(TILE_COUNT).fill(null),
};
const roundCache = new Map(); // settled rounds never change
const symbols = new Map(); // stock token -> symbol
const creditTokens = new Set(); // stock tokens this wallet has won drops of
let creditsKey = '';

async function symbolOf(token) {
  if (!symbols.has(token)) {
    symbols.set(token, await pub.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => 'STOCK'));
  }
  return symbols.get(token);
}
const logoFor = (symbol) => STOCKS.find((s) => s.t === symbol)?.logo || '/assets/img/logo.svg';
const stakeCache = new Map(); // stakes of closed rounds never change

// ------------------------------------------------------------------ board

board.innerHTML = STOCKS.map(
  (s) => `<button class="tile" data-i="${s.i}" aria-pressed="false" title="${s.n} (${s.t})">
    <span class="tile-check" aria-hidden="true"></span>
    <span class="tile-head"><span class="tile-logo"><img src="${s.logo}" alt="" loading="lazy"></span><span><span class="tile-t">${s.t}</span><span class="tile-n">${s.n}</span></span></span>
    <span class="tile-vein" data-vein hidden>VEIN</span>
    <span class="tile-eth" data-eth>0<small>ETH</small></span>
    <span class="tile-meta"><span class="tile-miners" data-m>0 miners</span><span class="tile-you" data-you></span></span>
  </button>`,
).join('');
const tiles = $$('.tile', board);

board.addEventListener('click', (e) => {
  const tile = e.target.closest('.tile');
  if (!tile) return;
  const i = Number(tile.dataset.i);
  selected.has(i) ? selected.delete(i) : selected.add(i);
  saveSelection();
});

$$('[data-pick]').forEach((b) =>
  b.addEventListener('click', () => {
    const kind = b.dataset.pick;
    const order = [...Array(TILE_COUNT).keys()];
    selected.clear();
    if (kind === 'all') order.forEach((i) => selected.add(i));
    if (kind === 'random') order.sort(() => Math.random() - 0.5).slice(0, 5).forEach((i) => selected.add(i));
    if (kind === 'hot' || kind === 'cold') {
      order.sort((a, b) => (live.totals[a] === live.totals[b] ? Math.random() - 0.5 : live.totals[a] > live.totals[b] ? -1 : 1));
      (kind === 'hot' ? order.slice(0, 3) : order.slice(-3)).forEach((i) => selected.add(i));
    }
    saveSelection();
  }),
);

function saveSelection() {
  localStorage.setItem('offminer:sel', JSON.stringify([...selected]));
  paintSelection();
  paintDeploy();
}

function paintSelection() {
  tiles.forEach((t) => t.setAttribute('aria-pressed', String(selected.has(Number(t.dataset.i)))));
}

function paintBoard() {
  const total = live.totals.reduce((a, b) => a + b, 0n);
  const max = live.totals.reduce((a, b) => (b > a ? b : a), 0n);
  tiles.forEach((t, i) => {
    const eth = live.totals[i];
    $('[data-eth]', t).innerHTML = `${fmt.eth(eth, 4)}<small>ETH</small>`;
    $('[data-m]', t).textContent = `${live.miners[i]} miner${live.miners[i] === 1 ? '' : 's'}`;
    $('[data-you]', t).textContent = live.mine[i] > 0n ? `you ${fmt.eth(live.mine[i], 4)}` : '';
    t.style.setProperty('--heat', max > 0n ? (Number(eth) / Number(max)).toFixed(3) : '0');
    const v = live.veins[i];
    const vein = $('[data-vein]', t);
    vein.hidden = !v;
    if (v) vein.title = `Stock Vein: drops ${fmt.tok(v.drop, 4)} ${v.symbol} to this tile's miners when it strikes. ${fmt.tok(v.free, 4)} ${v.symbol} left in reserve.`;
  });
  return total;
}

// ------------------------------------------------------------------ deploy panel

$$('[data-presets] .chip').forEach((c) =>
  c.addEventListener('click', () => {
    amountInput.value = c.dataset.v;
    paintDeploy();
  }),
);
amountInput.addEventListener('input', paintDeploy);

function amountWei() {
  try {
    const v = amountInput.value.trim().replace(',', '.');
    return v ? parseEther(v) : 0n;
  } catch {
    return -1n;
  }
}

function paintDeploy() {
  const amt = amountWei();
  const n = selected.size;
  $$('[data-presets] .chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.v === amountInput.value.trim())));
  $('[data-count]').textContent = String(n);
  $('[data-odds]').textContent = n ? `${n} of 30 tiles, ${((n / 30) * 100).toFixed(n % 3 ? 1 : 0)}%` : '–';
  $('[data-sum]').textContent = amt > 0n ? `${fmt.eth(amt * BigInt(n), 6)} ETH` : '–';

  const min = live.state ? live.state.minDeploy : parseEther('0.0001');
  let label = 'Deploy';
  let disabled = false;
  if (!LIVE) (label = 'Opens at launch'), (disabled = true);
  else if (!wallet.address) label = 'Connect to mine';
  else if (!onRightChain()) label = `Switch to ${NET.name}`;
  else if (live.state?.paused) (label = 'Mining is paused'), (disabled = true);
  else if (n === 0) (label = 'Pick at least one tile'), (disabled = true);
  else if (amt < 0n) (label = 'Enter a valid amount'), (disabled = true);
  else if (amt < min) (label = `Minimum ${fmt.eth(min, 6)} ETH a tile`), (disabled = true);
  else {
    const ended = live.round && Date.now() + live.skew >= Number(live.round.end) * 1000;
    label = `Deploy ${fmt.eth(amt * BigInt(n), 6)} ETH${live.idle ? ' and start the round' : ended ? ' into the next round' : ''}`;
  }
  if (deployBtn.getAttribute('aria-busy') !== 'true') {
    deployBtn.textContent = label;
    deployBtn.disabled = disabled;
  }
}

deployBtn.addEventListener('click', async () => {
  if (!wallet.address) return pickWallet();
  if (!onRightChain()) return switchChain().catch((e) => toast(e.message, 'err'));
  const amt = amountWei();
  const n = selected.size;
  if (n === 0 || amt <= 0n) return;
  const mask = [...selected].reduce((m, i) => m | (1n << BigInt(i)), 0n);
  busy(deployBtn, 'Confirm in your wallet…');
  try {
    const { url } = await write({ functionName: 'deploy', args: [mask, amt], value: amt * BigInt(n) });
    toast(`Deployed ${fmt.eth(amt * BigInt(n), 6)} ETH on ${n} stock${n === 1 ? '' : 's'}.`, 'ok', url);
    await fast();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    idle(deployBtn);
    paintDeploy();
  }
});

function busy(btn, text) {
  btn.setAttribute('aria-busy', 'true');
  btn.disabled = true;
  btn.textContent = text;
}
function idle(btn) {
  btn.removeAttribute('aria-busy');
  btn.disabled = false;
}

// ------------------------------------------------------------------ round panel

function paintTimer() {
  const r = live.round;
  if (!r) return;
  if (live.idle) {
    const d = Number(live.state.roundDuration);
    $('[data-timer]').innerHTML = `${String(Math.floor(d / 60)).padStart(2, '0')}:${String(d % 60).padStart(2, '0')}<small>starts with the first deploy</small>`;
    $('[data-progress]').style.width = '0%';
    $('[data-phase]').textContent = 'Waiting for miners';
    board.classList.remove('closed');
    return;
  }
  const now = Date.now() + live.skew;
  const start = Number(r.start) * 1000;
  const end = Number(r.end) * 1000;
  const left = Math.max(0, Math.ceil((end - now) / 1000));
  $('[data-timer]').innerHTML = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}<small>left</small>`;
  $('[data-progress]').style.width = `${Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100)).toFixed(2)}%`;
  const phase = $('[data-phase]');
  if (left > 0) phase.textContent = 'Open';
  else phase.textContent = 'Closing';
  board.classList.toggle('closed', left === 0);
}
setInterval(paintTimer, 250);

crankBtn.addEventListener('click', async () => {
  if (!wallet.address) return pickWallet();
  busy(crankBtn, 'Advancing…');
  try {
    const { url } = await write({ functionName: 'crank' });
    toast('Round advanced.', 'ok', url);
    await fast();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    idle(crankBtn);
    crankBtn.textContent = 'Advance the round';
  }
});

// ------------------------------------------------------------------ banners

function banners() {
  const slot = $('[data-banners]');
  slot.replaceChildren();
  const add = (html) => slot.append(h(`<div class="banner">${html}</div>`));
  if (!LIVE) {
    add(
      NET.key === 'local'
        ? '<span><b>No local deployment found.</b> Start <code>anvil --block-time 1</code>, then run <code>bash tools/deploy-local.sh</code> and reload.</span>'
        : `<span><b>OffMiner is not live on ${NET.name} yet.</b> This is the board as it will look at launch. Deploys open the moment the contracts are published.</span>`,
    );
  }
  if (live.error) add(`<span><b>Can't reach ${NET.name} right now.</b> Retrying every few seconds.</span>`);
  if (wallet.address && !onRightChain()) {
    const b = h(`<div class="banner"><span><b>Your wallet is on another network.</b> OffMiner runs on ${NET.name}. </span></div>`);
    const btn = h('<button class="btn btn-primary btn-sm">Switch network</button>');
    btn.onclick = () => switchChain().catch((e) => toast(e.message, 'err'));
    b.append(btn);
    slot.append(b);
  }
  if (live.state?.paused) add('<span><b>Mining is paused.</b> Claims and the Vault still work.</span>');
  if (BURNER) add('<span><b>Local test account.</b> Transactions are signed in the page with an anvil key. Local only.</span>');
  const note = linkNote();
  if (note) add(note);
}

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/// What a signing link filled in, and what it named that was left out.
function linkNote() {
  const L = fromLink;
  if (L.tiles === null && L.eth === null && L.badEth === null) return '';
  const parts = [];
  if (L.tiles) {
    const names = L.tiles.map((i) => STOCKS[i].t);
    parts.push(names.length ? `${names.length} tile${names.length === 1 ? '' : 's'}: ${names.join(', ')}.` : 'No tiles selected.');
  }
  if (L.eth) parts.push(`${esc(L.eth)} ETH a tile.`);
  if (L.unknown.length) parts.push(`Left out, not on the board: ${L.unknown.map(esc).join(', ')}.`);
  if (L.badEth !== null) parts.push(`Left out: "${esc(L.badEth)}" is not an ETH amount, so the amount stays ${esc(amountInput.value)} ETH.`);
  if (L.eth) {
    const min = live.state ? live.state.minDeploy : parseEther('0.0001');
    if (parseEther(L.eth) < min) parts.push(`That is below the minimum of ${fmt.eth(min, 6)} ETH a tile; raise it to deploy.`);
  }
  parts.push('Check it, then connect and press Deploy. Nothing is sent before you confirm in your wallet.');
  return `<span data-link-note><b>Filled in from a link.</b> ${parts.join(' ')}</span>`;
}

// ------------------------------------------------------------------ data

async function getRound(id) {
  const key = String(id);
  if (roundCache.has(key)) return roundCache.get(key);
  const [r] = await read('getRound', [BigInt(id)]);
  if (r.settled) roundCache.set(key, r);
  return r;
}

async function getStakes(id, user) {
  const key = `${id}:${user}`;
  if (stakeCache.has(key)) return stakeCache.get(key);
  const s = await read('getStakes', [BigInt(id), user]);
  if (live.state && BigInt(id) < live.state.currentRoundId) stakeCache.set(key, s);
  return s;
}

/// Fast loop: the open round.
async function fast() {
  if (!LIVE) return;
  try {
    const s = await read('state');
    const [r, totals, miners] = await read('getRound', [s.currentRoundId]);
    const needed = await read('crankNeeded');
    live.skew = Number(s.timestamp) * 1000 - Date.now();
    const first = !live.state;
    live.state = s;
    live.round = r;
    live.totals = [...totals];
    live.miners = miners.map(Number);
    live.mine = wallet.address && onRightChain() ? [...(await read('getStakes', [s.currentRoundId, wallet.address]))] : Array(TILE_COUNT).fill(0n);
    if (live.error) (live.error = false), banners();
    else if (first) banners();

    $('[data-round-id]').textContent = String(s.currentRoundId);
    $('[data-emission]').textContent = `${fmt.tok(s.emission)} OFFM`;
    $('[data-lode]').textContent = `${fmt.tok(s.motherlodePool)} OFFM`;
    $('[data-rollover]').textContent = `${fmt.eth(s.rolloverPot)} ETH`;
    $('[data-min]').textContent = fmt.eth(s.minDeploy, 6);
    const total = paintBoard();
    $('[data-total]').textContent = `${fmt.eth(total)} ETH`;
    $('[data-miners]').textContent = String(r.miners);
    const myTotal = live.mine.reduce((a, b) => a + b, 0n);
    $('[data-mystake]').textContent = wallet.address ? `${fmt.eth(myTotal)} ETH` : '–';

    // After a round closes, the next block decides it. If nobody deploys, claims or runs a keeper,
    // anyone can push it along.
    // An empty round that has run out stays open until the next deploy closes it; there is nothing to push along.
    live.idle = needed && s.settleCursor >= s.currentRoundId && r.totalDeployed === 0n && Date.now() + live.skew >= Number(r.end) * 1000;
    live.crankNeededSince = needed && !live.idle ? live.crankNeededSince || Date.now() : 0;
    crankBtn.hidden = !(live.crankNeededSince && Date.now() - live.crankNeededSince > 5000);

    if (live.lastCursor !== null && s.settleCursor > live.lastCursor) announce(live.lastCursor, s.settleCursor);
    live.lastCursor = s.settleCursor;
    paintTimer();
    paintDeploy();
  } catch (e) {
    console.warn(e);
    if (!live.error) (live.error = true), banners();
  }
}

/// Lights up the tiles that struck since the last look, and tells the miner if they won.
async function announce(from, to) {
  for (let id = from; id < to; id++) {
    const r = await getRound(id);
    if (!r.settled || r.totalDeployed === 0n) continue;
    const st = STOCKS[r.winningTile];
    const tile = tiles[r.winningTile];
    tile.classList.remove('struck', 'won');
    void tile.offsetWidth;
    tile.classList.add('struck');
    let won = false;
    if (wallet.address) {
      const stakes = await getStakes(id, wallet.address);
      won = stakes[r.winningTile] > 0n;
    }
    if (won) tile.classList.add('won');
    setTimeout(() => tile.classList.remove('struck', 'won'), 6000);
    const extras = [r.luckyStrike ? 'Lucky Strike' : '', r.motherlode ? 'MOTHER LODE' : ''].filter(Boolean).join(' · ');
    toast(
      won
        ? `${st.t} struck in round ${id}. You were on it! Claim your share below.`
        : `${st.t} struck in round ${id}${r.winningDeployed === 0n ? ': nobody was on it, the pot rolls over' : ''}.${extras ? ` ${extras}!` : ''}`,
    );
  }
  slow();
}

/// Slow loop: recent strikes, your rounds, rewards, veins and balances.
async function slow() {
  if (!LIVE || !live.state) return;
  try {
    await Promise.all([strikes(), mine(), balances()]);
  } catch (e) {
    console.warn(e);
  }
}

async function strikes() {
  const top = Number(live.state.settleCursor) - 1;
  const ids = [];
  for (let id = top; id > 0 && ids.length < 30; id--) ids.push(id);
  const rounds = await Promise.all(ids.map(getRound));
  const rows = ids
    .map((id, k) => ({ id, ...rounds[k] }))
    .filter((r) => r.settled && r.totalDeployed > 0n)
    .slice(0, 10);
  await Promise.all(rows.filter((r) => r.stockDrop > 0n).map((r) => symbolOf(r.stockToken)));
  const body = $('[data-strikes]');
  if (!rows.length) return body.replaceChildren(h('<tr><td colspan="6" class="empty">No strikes yet. The first one lands a minute after the first deploy.</td></tr>'));
  body.replaceChildren(
    ...rows.map((r) => {
      const st = STOCKS[r.winningTile];
      const flags = [
        r.winningDeployed === 0n ? '<span class="badge">Rolled over</span>' : '',
        r.luckyStrike ? '<span class="badge">Lucky Strike</span>' : '',
        r.motherlode ? '<span class="badge badge-ink">Mother Lode</span>' : '',
        r.stockDrop > 0n ? `<span class="badge">+${fmt.tok(r.stockDrop, 4)} ${symbols.get(r.stockToken)}</span>` : '',
      ].join('');
      return h(`<tr>
        <td class="mono">#${r.id}</td>
        <td><span class="stock-cell"><img src="${st.logo}" alt="">${st.t}</span></td>
        <td class="n">${fmt.eth(r.totalDeployed)}</td>
        <td class="n">${r.winningDeployed === 0n ? '–' : fmt.eth(r.pot)}</td>
        <td class="n">${r.winningDeployed === 0n ? '–' : fmt.tok(r.reward + r.motherlodeReward)}</td>
        <td><span class="flags">${flags || '<span class="faint">–</span>'}</span></td>
      </tr>`);
    }),
  );
}

async function mine() {
  const body = $('[data-mine]');
  if (!wallet.address || !onRightChain()) {
    body.replaceChildren(h('<tr><td colspan="4" class="empty">Connect a wallet to see your rounds.</td></tr>'));
    $('[data-claim-eth]').textContent = '–';
    $('[data-claim-offm]').textContent = '–';
    $('[data-rounds-n]').textContent = '';
    claimBtn.disabled = true;
    return;
  }
  const user = wallet.address;
  const ids = await read('getUserRounds', [user, 0n, 40n]);
  const cursor = live.state.settleCursor;
  const details = await Promise.all(
    ids.map(async (id) => {
      const [r, stakes] = await Promise.all([getRound(id), getStakes(id, user)]);
      const claimed = r.settled ? await read('claimed', [id, user]) : false;
      return { id, r, stakes, claimed };
    }),
  );

  await Promise.all(
    details
      .filter((d) => d.r.settled && d.r.stockDrop > 0n && d.stakes[d.r.winningTile] > 0n)
      .map((d) => (creditTokens.add(d.r.stockToken), symbolOf(d.r.stockToken))),
  );
  live.claimIds = details.filter((d) => d.id < cursor && d.r.settled && !d.claimed && d.r.winningDeployed > 0n && d.stakes[d.r.winningTile] > 0n).map((d) => d.id);
  const [pe, po] = live.claimIds.length ? await read('pending', [user, live.claimIds]) : [0n, 0n];
  $('[data-claim-eth]').textContent = `${fmt.eth(pe, 6)} ETH`;
  $('[data-claim-offm]').textContent = `${fmt.tok(po)} OFFM`;
  $('[data-rounds-n]').textContent = live.claimIds.length ? `${live.claimIds.length} winning round${live.claimIds.length === 1 ? '' : 's'}` : '';
  if (claimBtn.getAttribute('aria-busy') !== 'true') {
    claimBtn.disabled = !live.claimIds.length;
    claimBtn.textContent = live.claimIds.length ? `Claim ${fmt.eth(pe, 6)} ETH + ${fmt.tok(po)} OFFM` : 'Nothing to claim yet';
  }

  if (!details.length) return body.replaceChildren(h('<tr><td colspan="4" class="empty">You have not mined yet. Pick a few stocks and deploy.</td></tr>'));
  body.replaceChildren(
    ...details.slice(0, 12).map(({ id, r, stakes, claimed }) => {
      const put = stakes.reduce((a, b) => a + b, 0n);
      let struck = '<span class="faint">Open</span>';
      let result = '<span class="faint">In play</span>';
      if (r.targetBlock > 0n && !r.settled) (struck = '<span class="faint">Deciding…</span>'), (result = '<span class="faint">Waiting</span>');
      if (r.settled) {
        const st = STOCKS[r.winningTile];
        struck = `<span class="stock-cell"><img src="${st.logo}" alt="">${st.t}</span>`;
        const s = stakes[r.winningTile];
        if (s > 0n && r.winningDeployed > 0n) {
          const eth = (r.pot * s) / r.winningDeployed;
          const drop = r.stockDrop > 0n ? ` + ${fmt.tok((r.stockDrop * s) / r.winningDeployed, 4)} ${symbols.get(r.stockToken)}` : '';
          result = `<span class="won-cell">+${fmt.eth(eth, 5)} ETH${drop}${claimed ? ' · claimed' : ''}</span>`;
        } else result = '<span class="lost-cell">Missed</span>';
      }
      return h(`<tr><td class="mono">#${id}</td><td>${struck}</td><td class="n">${fmt.eth(put, 5)}</td><td class="n">${result}</td></tr>`);
    }),
  );
}

claimBtn.addEventListener('click', async () => {
  if (!live.claimIds.length) return;
  busy(claimBtn, 'Confirm in your wallet…');
  try {
    const { url } = await write({ functionName: 'claim', args: [live.claimIds] });
    toast('Claimed. ETH and OFFM are in your wallet.', 'ok', url);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    idle(claimBtn);
    await slow();
  }
});

async function balances() {
  if (!wallet.address || !onRightChain()) {
    $('[data-balance]').textContent = '';
    $('[data-offm-bal]').textContent = '–';
    $('[data-credits]').replaceChildren();
    creditsKey = '';
    return;
  }
  const [eth, offm] = await Promise.all([pub.getBalance({ address: wallet.address }), readToken('balanceOf', [wallet.address])]);
  $('[data-balance]').textContent = `${fmt.eth(eth, 5)} ETH`;
  $('[data-offm-bal]').textContent = `${fmt.tok(offm)} OFFM`;

  // Stock credits from claimed rounds, waiting to be withdrawn.
  live.veins.forEach((v) => v && creditTokens.add(v.token));
  const tokens = [...creditTokens];
  const owed = await Promise.all(tokens.map((t) => read('stockOwed', [wallet.address, t])));
  const credits = await Promise.all(
    tokens.map(async (t, k) => ({ t, amount: owed[k], symbol: await symbolOf(t) })),
  ).then((list) => list.filter((c) => c.amount > 0n));
  const key = credits.map((c) => `${c.t}:${c.amount}`).join('|');
  if (key === creditsKey) return;
  creditsKey = key;
  $('[data-credits]').replaceChildren(
    ...credits.map((c) => {
      const row = h(`<div class="credit"><span><img src="${logoFor(c.symbol)}" alt="">${fmt.tok(c.amount, 6)} ${c.symbol}</span></div>`);
      const btn = h('<button class="btn btn-ghost btn-sm">Withdraw</button>');
      btn.onclick = async () => {
        busy(btn, 'Withdrawing…');
        try {
          const { url } = await write({ functionName: 'withdrawStock', args: [c.t] });
          toast(`${fmt.tok(c.amount, 6)} ${c.symbol} sent to your wallet.`, 'ok', url);
        } catch (e) {
          toast(e.message, 'err');
          idle(btn);
          btn.textContent = 'Withdraw';
        } finally {
          creditsKey = '';
          balances();
        }
      };
      row.append(btn);
      return row;
    }),
  );
}

async function loadVeins() {
  if (!LIVE) return;
  try {
    const raw = await Promise.all(STOCKS.map((s) => read('veins', [BigInt(s.i)])));
    const tokens = [...new Set(raw.map(([t]) => t).filter((t) => t !== ZERO))];
    const info = new Map();
    await Promise.all(
      tokens.map(async (t) => {
        const [symbol, bal, reserved] = await Promise.all([
          pub.readContract({ address: t, abi: erc20Abi, functionName: 'symbol' }).catch(() => 'STOCK'),
          pub.readContract({ address: t, abi: erc20Abi, functionName: 'balanceOf', args: [MINER] }).catch(() => 0n),
          read('stockReserved', [t]),
        ]);
        symbols.set(t, symbol);
        info.set(t, { symbol, free: bal > reserved ? bal - reserved : 0n });
      }),
    );
    live.veins = raw.map(([token, drop], tile) => {
      if (token === ZERO || drop === 0n) return null;
      const i = info.get(token);
      return i && i.free > 0n ? { tile, token, drop, ...i } : null;
    });
    paintBoard();
  } catch (e) {
    console.warn('veins', e);
  }
}

// ------------------------------------------------------------------ start

paintSelection();
paintDeploy();
banners();
onWallet(() => {
  banners();
  paintDeploy();
  fast().then(slow);
});

if (LIVE) {
  fast().then(loadVeins).then(slow);
  setInterval(() => document.hidden || fast(), 1500);
  setInterval(() => document.hidden || slow(), 7000);
  setInterval(() => document.hidden || loadVeins(), 45000);
} else {
  // Preview: a calm, believable board with no numbers that pretend to be real.
  $('[data-timer]').innerHTML = '01:00<small>per round</small>';
  $('[data-phase]').textContent = 'Not live';
  $('[data-emission]').textContent = '50 OFFM';
  $('[data-lode]').textContent = '0 OFFM';
  $('[data-rollover]').textContent = '0 ETH';
  $('[data-claim-eth]').textContent = '–';
  $('[data-claim-offm]').textContent = '–';
  claimBtn.textContent = 'Nothing to claim yet';
}
