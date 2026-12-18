// The Vault: stake and unstake OFFM, claim ETH and OFFM rewards.
import { $, $$, h, fmt, toast, pickWallet } from './site.js';
import { LIVE, NET, MINER } from './config.js';
import { read, readToken, offmToken, wallet, onWallet, onRightChain, switchChain, write } from './chain.js';
import { parseEther, formatEther } from '../vendor/viem.js';
import { tokenAbi } from './abi.js';

let mode = 'stake';
const v = { walletBal: 0n, staked: 0n, allowance: 0n, total: 0n, peth: 0n, poffm: 0n };
const input = $('[data-amount]');
const act = $('[data-act]');
const claimBtn = $('[data-claim]');
const set = (k, text) => ($(`[data-v="${k}"]`).textContent = text);

$$('[data-tab]').forEach((t) =>
  t.addEventListener('click', () => {
    mode = t.dataset.tab;
    $$('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === t)));
    $('[data-label]').textContent = mode === 'stake' ? 'OFFM to stake' : 'OFFM to unstake';
    input.value = '';
    paint();
  }),
);
$$('[data-pct]').forEach((c) =>
  c.addEventListener('click', () => {
    const base = mode === 'stake' ? v.walletBal : v.staked;
    input.value = formatEther((base * BigInt(c.dataset.pct)) / 100n);
    paint();
  }),
);
input.addEventListener('input', paint);

const amount = () => {
  try {
    return input.value.trim() ? parseEther(input.value.trim().replace(',', '.')) : 0n;
  } catch {
    return -1n;
  }
};

function paint() {
  if (act.getAttribute('aria-busy') === 'true') return;
  const a = amount();
  let label = mode === 'stake' ? 'Stake' : 'Unstake';
  let disabled = false;
  if (!LIVE) (label = 'Opens at launch'), (disabled = true);
  else if (!wallet.address) label = 'Connect';
  else if (!onRightChain()) label = `Switch to ${NET.name}`;
  else if (a <= 0n) (label = 'Enter an amount'), (disabled = true);
  else if (mode === 'stake' && a > v.walletBal) (label = 'Not enough OFFM'), (disabled = true);
  else if (mode === 'unstake' && a > v.staked) (label = 'More than you staked'), (disabled = true);
  else if (mode === 'stake' && v.allowance < a) label = `Approve and stake ${fmt.tok(a)} OFFM`;
  else label = `${mode === 'stake' ? 'Stake' : 'Unstake'} ${fmt.tok(a)} OFFM`;
  act.textContent = label;
  act.disabled = disabled;
}

act.addEventListener('click', async () => {
  if (!wallet.address) return pickWallet();
  if (!onRightChain()) return switchChain().catch((e) => toast(e.message, 'err'));
  const a = amount();
  act.setAttribute('aria-busy', 'true');
  act.disabled = true;
  try {
    if (mode === 'stake') {
      if (v.allowance < a) {
        act.textContent = 'Approve OFFM…';
        await write({ address: await offmToken(), abi: tokenAbi, functionName: 'approve', args: [MINER, a] });
      }
      act.textContent = 'Staking…';
      const { url } = await write({ functionName: 'stake', args: [a] });
      toast(`Staked ${fmt.tok(a)} OFFM.`, 'ok', url);
    } else {
      act.textContent = 'Unstaking…';
      const { url } = await write({ functionName: 'unstake', args: [a] });
      toast(`Unstaked ${fmt.tok(a)} OFFM.`, 'ok', url);
    }
    input.value = '';
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    act.removeAttribute('aria-busy');
    await refresh();
  }
});

claimBtn.addEventListener('click', async () => {
  claimBtn.setAttribute('aria-busy', 'true');
  claimBtn.disabled = true;
  try {
    const { url } = await write({ functionName: 'claimVault' });
    toast('Vault rewards claimed.', 'ok', url);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    claimBtn.removeAttribute('aria-busy');
    await refresh();
  }
});

function banners() {
  const slot = $('[data-banners]');
  slot.replaceChildren();
  if (!LIVE) slot.append(h(`<div class="banner"><span><b>The Vault opens with the contracts on ${NET.name}.</b> Mine OFFM on the board, then stake it here.</span></div>`));
}

async function refresh() {
  if (!LIVE) return paint();
  try {
    const s = await read('state');
    v.total = s.totalStaked;
    set('staked', fmt.compact(Number(s.totalStaked) / 1e18));
    set('share', `${(Number(s.feeBps) * Number(s.vaultFeeShareBps)) / 1e6}%`);
    set('supply', fmt.compact(Number(s.offmSupply) / 1e18));
    if (wallet.address && onRightChain()) {
      const [bal, allowance, st, pend] = await Promise.all([
        readToken('balanceOf', [wallet.address]),
        readToken('allowance', [wallet.address, MINER]),
        read('stakers', [wallet.address]),
        read('vaultPending', [wallet.address]),
      ]);
      v.walletBal = bal;
      v.allowance = allowance;
      v.staked = st[0];
      [v.peth, v.poffm] = pend;
      set('wallet', `${fmt.tok(bal)} OFFM`);
      set('mine', `${fmt.tok(v.staked)} OFFM`);
      set('pct', v.total > 0n ? `${((Number(v.staked) / Number(v.total)) * 100).toFixed(2)}%` : '–');
      set('peth', `${fmt.eth(v.peth, 6)} ETH`);
      set('poffm', `${fmt.tok(v.poffm)} OFFM`);
      if (claimBtn.getAttribute('aria-busy') !== 'true') claimBtn.disabled = v.peth === 0n && v.poffm === 0n;
    } else {
      ['wallet', 'mine', 'pct', 'peth', 'poffm'].forEach((k) => set(k, '–'));
      claimBtn.disabled = true;
    }
  } catch (e) {
    console.warn(e);
  }
  paint();
}

banners();
onWallet(() => refresh());
if (LIVE) setInterval(() => document.hidden || refresh(), 8000);
