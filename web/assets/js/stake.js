// $OFFM fee share: stake the $OFFM launchpad token in OffmFeeShare (OffMiner's treasury) and claim the ETH it streams.
import { $, $$, h, fmt, toast, pickWallet, TOKEN_CA, FEE_SHARE } from './site.js';
import { LIVE, NET, MINER, explorerAddr } from './config.js';
import { pub, read, wallet, onWallet, onRightChain, switchChain, write } from './chain.js';
import { parseEther, formatEther } from '../vendor/viem.js';
import { tokenAbi } from './abi.js';
import { feeShareAbi } from './feeshare-abi.js';

const READY = LIVE && NET.key === 'robinhood' && Boolean(FEE_SHARE);
let mode = 'stake';
const v = { walletBal: 0n, staked: 0n, allowance: 0n, total: 0n, earned: 0n, waiting: 0n };
const input = $('[data-amount]');
const act = $('[data-act]');
const claimBtn = $('[data-claim]');
const pullBtn = $('[data-pull]');
const set = (k, text) => ($(`[data-v="${k}"]`).textContent = text);
const share = (functionName, args = []) => pub.readContract({ address: FEE_SHARE, abi: feeShareAbi, functionName, args });
const token = (functionName, args = []) => pub.readContract({ address: TOKEN_CA, abi: tokenAbi, functionName, args });

$$('[data-tab]').forEach((t) =>
  t.addEventListener('click', () => {
    mode = t.dataset.tab;
    $$('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === t)));
    $('[data-label]').textContent = mode === 'stake' ? '$OFFM to stake' : '$OFFM to unstake';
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
  if (!READY) (label = `Not on ${NET.name}`), (disabled = true);
  else if (!wallet.address) label = 'Connect';
  else if (!onRightChain()) label = `Switch to ${NET.name}`;
  else if (a <= 0n) (label = 'Enter an amount'), (disabled = true);
  else if (mode === 'stake' && a > v.walletBal) (label = 'Not enough $OFFM'), (disabled = true);
  else if (mode === 'unstake' && a > v.staked) (label = 'More than you staked'), (disabled = true);
  else if (mode === 'stake' && v.allowance < a) label = `Approve and stake ${fmt.tok(a)} $OFFM`;
  else label = `${mode === 'stake' ? 'Stake' : 'Unstake'} ${fmt.tok(a)} $OFFM`;
  act.textContent = label;
  act.disabled = disabled;
}

async function busy(btn, fn) {
  btn.setAttribute('aria-busy', 'true');
  btn.disabled = true;
  try {
    await fn();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    btn.removeAttribute('aria-busy');
    await refresh();
  }
}

act.addEventListener('click', () => {
  if (!wallet.address) return pickWallet();
  if (!onRightChain()) return switchChain().catch((e) => toast(e.message, 'err'));
  const a = amount();
  return busy(act, async () => {
    if (mode === 'stake') {
      if (v.allowance < a) {
        act.textContent = 'Approve $OFFM…';
        await write({ address: TOKEN_CA, abi: tokenAbi, functionName: 'approve', args: [FEE_SHARE, a] });
      }
      act.textContent = 'Staking…';
      const { url } = await write({ address: FEE_SHARE, abi: feeShareAbi, functionName: 'stake', args: [a] });
      toast(`Staked ${fmt.tok(a)} $OFFM.`, 'ok', url);
    } else {
      act.textContent = 'Unstaking…';
      const { url } = await write({ address: FEE_SHARE, abi: feeShareAbi, functionName: 'unstake', args: [a] });
      toast(`Unstaked ${fmt.tok(a)} $OFFM.`, 'ok', url);
    }
    input.value = '';
  });
});

claimBtn.addEventListener('click', () =>
  busy(claimBtn, async () => {
    const { url } = await write({ address: FEE_SHARE, abi: feeShareAbi, functionName: 'claim' });
    toast('ETH claimed.', 'ok', url);
  }),
);

pullBtn.addEventListener('click', () =>
  busy(pullBtn, async () => {
    const { url } = await write({ address: FEE_SHARE, abi: feeShareAbi, functionName: 'pull' });
    toast('Fees pulled in. They stream to stakers over the next 7 days.', 'ok', url);
  }),
);

function banners() {
  const slot = $('[data-banners]');
  slot.replaceChildren();
  if (!READY) slot.append(h(`<div class="banner"><span><b>The $OFFM fee share runs on Robinhood Chain.</b> Switch the site to Robinhood Chain to use it.</span></div>`));
}

async function refresh() {
  if (!READY) return paint();
  try {
    const [s, treasury, total, rate, received, paid] = await Promise.all([
      read('state'),
      read('treasury'),
      share('totalStaked'),
      share('ethPerSecond'),
      share('totalReceived'),
      share('totalPaid'),
    ]);
    v.total = total;
    v.waiting = s.treasuryEth;
    const vaultCut = s.totalStaked > 0n ? Number(s.vaultFeeShareBps) : 0;
    set('total', `${fmt.compact(Number(total) / 1e18)} $OFFM`);
    set('cut', `${((Number(s.feeBps) / 100) * (1 - vaultCut / 10000)).toFixed(2).replace(/\.?0+$/, '')}%`);
    set('rate', rate > 0n ? `${fmt.eth(rate * 86400n, 6)} ETH / day` : 'nothing yet');
    set('received', `${fmt.eth(received, 6)} ETH`);
    set('paid', `${fmt.eth(paid, 6)} ETH`);
    set('waiting', `${fmt.eth(s.treasuryEth, 6)} ETH`);
    const wired = treasury.toLowerCase() === FEE_SHARE.toLowerCase();
    set('wired', wired ? `OffMiner's treasury is this contract (${FEE_SHARE.slice(0, 6)}…${FEE_SHARE.slice(-4)}), read live from OffMiner.treasury().` : `OffMiner's treasury now points at ${treasury}, not this contract.`);
    $('[data-v="links"]').innerHTML = `<a href="${explorerAddr(FEE_SHARE)}" target="_blank" rel="noopener">OffmFeeShare on Blockscout</a> · <a href="https://repo.sourcify.dev/4663/${FEE_SHARE}" target="_blank" rel="noopener">verified source</a> · <a href="https://github.com/Offminer/offminer/blob/main/contracts/src/OffmFeeShare.sol" target="_blank" rel="noopener">code</a>`;
    if (pullBtn.getAttribute('aria-busy') !== 'true') pullBtn.disabled = !wired || s.treasuryEth === 0n;
    if (wallet.address && onRightChain()) {
      const [bal, allowance, mine, earned] = await Promise.all([
        token('balanceOf', [wallet.address]),
        token('allowance', [wallet.address, FEE_SHARE]),
        share('staked', [wallet.address]),
        share('earned', [wallet.address]),
      ]);
      Object.assign(v, { walletBal: bal, allowance, staked: mine, earned });
      set('wallet', `${fmt.tok(bal)} $OFFM`);
      set('mine', `${fmt.tok(mine)} $OFFM`);
      set('pct', total > 0n ? `${((Number(mine) / Number(total)) * 100).toFixed(2)}%` : '–');
      set('earned', `${fmt.eth(earned, 8)} ETH`);
      if (claimBtn.getAttribute('aria-busy') !== 'true') claimBtn.disabled = earned === 0n;
    } else {
      ['wallet', 'mine', 'pct', 'earned'].forEach((k) => set(k, '–'));
      claimBtn.disabled = true;
    }
  } catch (e) {
    console.warn(e);
  }
  paint();
}

banners();
onWallet(() => refresh());
if (READY) setInterval(() => document.hidden || refresh(), 8000);
