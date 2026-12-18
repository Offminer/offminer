// The terminal: the live round on a wheel of the 30 stocks. The wheel turns once per round, spins while a closed
// round waits for its deciding block, and stops on the stock the contract struck. Every number is read from chain.
import { $, fmt } from './site.js';
import { LIVE, NET, MINER, DEPLOYMENT, explorerTx } from './config.js';
import { logs, read, short } from './chain.js';
import { minerAbi } from './abi.js';
import { STOCKS } from './stocks.js';
import { tick, setSpin, blip, strikeJingle, soundOn, setSound, onSound, onUnlock, isUnlocked, unlockedBy } from './sound.js';

const TEAM = '0x3595898412Fc3B1ab6405bD7bF5DaB5203f2Ff63'.toLowerCase();
const STEP = 360 / STOCKS.length;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const C = 2 * Math.PI * 490; // the clock ring's circumference

// ------------------------------------------------------------------ the wheel
const P = (r, deg) => {
  const a = (deg * Math.PI) / 180;
  return `${(500 + r * Math.sin(a)).toFixed(2)} ${(500 - r * Math.cos(a)).toFixed(2)}`;
};
const R1 = 476;
const R0 = 316;
const half = STEP / 2 - 0.45;
const segPath = `M ${P(R1, -half)} A ${R1} ${R1} 0 0 1 ${P(R1, half)} L ${P(R0, half)} A ${R0} ${R0} 0 0 0 ${P(R0, -half)} Z`;

const wheel = $('[data-wheel]');
wheel.innerHTML = `
  <defs>
    <clipPath id="tl" clipPathUnits="objectBoundingBox"><rect width="1" height="1" rx="0.24"/></clipPath>
    <radialGradient id="core" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#1d160c"/><stop offset="1" stop-color="#0d0a06"/></radialGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <circle cx="500" cy="500" r="490" class="clock-track"/>
  <circle cx="500" cy="500" r="490" class="clock-arc" data-arc stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}" transform="rotate(-90 500 500)"/>
  <g data-ring>
    ${STOCKS.map((s, i) => `<g class="seg" data-i="${i}" transform="rotate(${i * STEP} 500 500)" style="--h:0">
      <path d="${segPath}"/>
      <text class="no" x="500" y="${500 - 453}">${i + 1}</text>
      <rect class="logo-bg" x="${500 - 25}" y="${500 - 428}" width="50" height="50" rx="12"/>
      <image href="${s.logo}" x="${500 - 21}" y="${500 - 424}" width="42" height="42" clip-path="url(#tl)" preserveAspectRatio="xMidYMid meet"/>
      <text class="tk" x="500" y="${500 - 344}">${s.t}</text>
    </g>`).join('')}
  </g>
  <circle cx="500" cy="500" r="${R0 - 10}" fill="url(#core)" class="core"/>
  <circle cx="500" cy="500" r="${R0 - 10}" class="core-ring"/>
  <path class="pointer" d="M 482 4 L 518 4 L 500 36 Z" filter="url(#glow)"/>`;
const ring = $('[data-ring]', wheel);
const arc = $('[data-arc]', wheel);
const segs = [...wheel.querySelectorAll('.seg')];

// ------------------------------------------------------------------ chain state
let s = null; // OffMiner.state()
let cur = null; // the current round
let offset = 0; // chain clock minus local clock, in seconds
let cursor = null; // settleCursor at the last look
let hold = null; // { id, tile, until }: a strike being shown
let landing = null; // { from, to, t0, dur, then }

const text = (sel, v) => {
  const el = $(sel);
  if (el && el.textContent !== v) el.textContent = v;
};
const k = (key, v) => text(`[data-k="${key}"]`, v);
const c = (key, v) => text(`[data-c="${key}"]`, v);
const nowChain = () => Date.now() / 1000 + offset;
const mmss = (sec) => {
  const t = Math.max(0, Math.ceil(sec));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

const strike = (tile) => segs.forEach((g, i) => g.classList.toggle('is-struck', i === tile));

// ------------------------------------------------------------------ live log
const logEl = $('[data-log]');
let logFrom = null;
const lines = [];
const who = (a) => (a.toLowerCase() === TEAM ? `${short(a)} <em>team</em>` : short(a));
const bitCount = (m) => {
  let n = 0;
  for (let x = BigInt(m); x; x &= x - 1n) n++;
  return n;
};
function lineFor(e) {
  const a = e.args;
  const blk = `<span class="lg-blk">${Number(e.blockNumber).toLocaleString('en-US')}</span>`;
  const tx = `<a href="${explorerTx(e.transactionHash)}" target="_blank" rel="noopener" aria-label="Transaction on Blockscout">tx</a>`;
  if (e.eventName === 'Deployed') {
    const n = bitCount(a.tileMask);
    return `${blk}<span class="lg-dep">DEPLOY</span> ${who(a.miner)} · ${n} stock${n === 1 ? '' : 's'} · ${fmt.eth(a.total)} ETH · round ${a.id} ${tx}`;
  }
  const st = STOCKS[a.winningTile];
  const paid = a.winningDeployed > 0n ? `${fmt.eth(a.pot)} ETH + ${fmt.tok(a.reward)} OFFM to the miners` : 'no miner on it: ETH rolls over, OFFM to Mother Lode';
  const extra = [a.luckyStrike && 'LUCKY STRIKE', a.motherlode && 'MOTHER LODE'].filter(Boolean).join(' · ');
  return `${blk}<span class="lg-hit">STRIKE</span> round ${a.id} → <b>${st.t}</b> · ${paid}${extra ? ` · <b>${extra}</b>` : ''} ${tx}`;
}
async function pullLog() {
  const head = await logs.getBlockNumber();
  const from = logFrom ?? (head > 40_000n ? head - 40_000n : BigInt(DEPLOYMENT.block || 0));
  if (from > head) return;
  const [dep, set] = await Promise.all([
    logs.getContractEvents({ address: MINER, abi: minerAbi, eventName: 'Deployed', fromBlock: from, toBlock: head }),
    logs.getContractEvents({ address: MINER, abi: minerAbi, eventName: 'RoundSettled', fromBlock: from, toBlock: head }),
  ]);
  logFrom = head + 1n;
  const fresh = [...dep, ...set].sort((x, y) => (x.blockNumber === y.blockNumber ? x.logIndex - y.logIndex : Number(x.blockNumber - y.blockNumber)));
  for (const e of fresh) lines.unshift(lineFor(e));
  lines.splice(40);
  logEl.innerHTML = lines.length ? lines.map((l) => `<li>${l}</li>`).join('') : '<li class="is-dim">No deploys or strikes in the last few hours. The next deploy starts a round.</li>';
}

// ------------------------------------------------------------------ polling
async function poll() {
  const st = await read('state');
  const [r, totals] = await read('getRound', [st.currentRoundId]);
  offset = Number(st.timestamp) - Date.now() / 1000;
  s = st;
  cur = { id: st.currentRoundId, ...r, totals };

  // A newly settled round: stop the wheel on its struck stock.
  if (cursor !== null && st.settleCursor > cursor) {
    for (let id = st.settleCursor - 1n; id >= cursor; id--) {
      const [done] = await read('getRound', [id]);
      if (done.totalDeployed > 0n) {
        const kind = done.winningDeployed === 0n ? 'rollover' : done.motherlode ? 'lode' : done.luckyStrike ? 'lucky' : 'win';
        land(Number(done.winningTile), id, kind);
        break;
      }
    }
  }
  if (cursor === null) {
    // First look: show the last played round's strike, without a spin.
    for (let id = st.settleCursor - 1n; id > 0n && id >= st.settleCursor - 12n; id--) {
      const [done] = await read('getRound', [id]);
      if (done.totalDeployed > 0n) {
        strike(Number(done.winningTile));
        settleAngle(Number(done.winningTile));
        break;
      }
    }
  }
  cursor = st.settleCursor;

  const max = totals.reduce((m, v) => (v > m ? v : m), 0n);
  segs.forEach((g, i) => g.style.setProperty('--h', max > 0n ? (0.12 + (Number(totals[i]) / Number(max)) * 0.62).toFixed(3) : '0'));

  k('round', `#${st.currentRoundId}`);
  k('miners', String(r.miners));
  k('deployed', `${fmt.eth(r.totalDeployed)} ETH`);
  k('rollover', `${fmt.eth(st.rolloverPot)} ETH`);
  k('mined', Number(st.minedRounds).toLocaleString('en-US'));
  k('supply', `${fmt.tok(st.offmSupply)} OFFM`);
  k('lode', `${fmt.tok(st.motherlodePool)} OFFM`);
  c('pot', fmt.eth(r.totalDeployed));
  c('offm', `${fmt.tok(st.emission)} / round`);
  text('[data-block]', `block ${Number(st.l2BlockNumber).toLocaleString('en-US')}`);
  $('[data-led]').classList.add('is-on');
}

// ------------------------------------------------------------------ motion
let angle = 0;
let vel = 3; // degrees per second
const norm = (a) => ((a % 360) + 360) % 360;
function settleAngle(tile) {
  angle = -tile * STEP;
}
function land(tile, id, kind) {
  if (reduce) {
    angle = -tile * STEP;
    strike(tile);
    hold = { id, tile, until: performance.now() + 8000 };
    strikeJingle(kind);
    return;
  }
  strike(-1);
  const extra = norm(-tile * STEP - angle);
  landing = { from: angle, to: angle + 720 + extra, t0: performance.now(), dur: 4200, tile, id, kind };
  c('status', `ROUND ${id} · STRIKING`);
}

function phase(now) {
  if (landing) return 'landing';
  if (hold && now < hold.until) return 'hold';
  hold = null;
  if (!s || !cur) return 'boot';
  const t = nowChain();
  if (s.settleCursor < s.currentRoundId) return 'striking';
  if (t < Number(cur.end)) return 'open';
  if (cur.totalDeployed > 0n) return 'closing';
  return 'idle';
}

// Sound: a click each time a peg passes the pointer, a rush of air with the wheel's speed, a blip for each of the
// round's last five seconds, and a jingle when the wheel stops that says what the round paid.
let lastPeg = null;
let lastTick = 0;
let lastSec = null;
function wheelSound(now, speed, ph) {
  const peg = Math.floor((angle + STEP / 2) / STEP);
  if (peg !== lastPeg) {
    // While it lands every peg clicks, down to the last slow ones; otherwise only a fast wheel clicks.
    if (lastPeg !== null && speed > (ph === 'landing' ? 1 : 25) && now - lastTick > 28) {
      tick(ph === 'landing' ? Math.min(1, 0.45 + speed / 900) : 0.4);
      lastTick = now;
    }
    lastPeg = peg;
  }
  setSpin(speed);
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const ph = phase(now);
  const t = nowChain();
  const before = angle;

  if (ph === 'landing') {
    c('label', `ROUND ${landing.id}`);
    c('time', '00:00');
    c('status', `ROUND ${landing.id} · STRIKING`);
    const p = Math.min(1, (now - landing.t0) / landing.dur);
    const e = 1 - Math.pow(1 - p, 4);
    angle = landing.from + (landing.to - landing.from) * e;
    vel = 0;
    if (p >= 1) {
      strike(landing.tile);
      hold = { id: landing.id, tile: landing.tile, until: now + 9000 };
      strikeJingle(landing.kind);
      landing = null;
    }
  } else {
    const want = reduce || ph === 'hold' ? 0 : ph === 'striking' || ph === 'closing' ? 240 : ph === 'open' ? 360 / Number(s.roundDuration || 60n) : 2.5;
    vel += (want - vel) * Math.min(1, dt * 2.2);
    angle += vel * dt;
  }
  ring.setAttribute('transform', `rotate(${angle.toFixed(3)} 500 500)`);
  if (dt > 0) wheelSound(now, Math.abs(angle - before) / dt, ph);

  // The clock ring and the centre read-out.
  let progress = 0;
  if (ph === 'open') {
    const span = Number(cur.end - cur.start) || 60;
    progress = 1 - (Number(cur.end) - t) / span;
    c('label', `ROUND ${cur.id}`);
    c('time', mmss(Number(cur.end) - t));
    c('status', cur.totalDeployed > 0n ? `OPEN · ${cur.miners} MINER${cur.miners === 1 ? '' : 'S'}` : 'OPEN · NO DEPLOYS YET');
    const sec = Math.ceil(Number(cur.end) - t);
    if (sec !== lastSec) {
      if (lastSec !== null && sec < lastSec && sec >= 1 && sec <= 5 && cur.totalDeployed > 0n) blip(sec === 1);
      lastSec = sec;
    }
  } else if (ph === 'striking' || ph === 'closing') {
    progress = 1;
    c('label', `ROUND ${ph === 'closing' ? cur.id : s.settleCursor}`);
    c('time', '00:00');
    c('status', ph === 'closing' ? 'CLOSED · WAITING FOR THE CRANK' : 'STRIKING · WAITING FOR ITS BLOCK');
  } else if (ph === 'hold') {
    c('label', `ROUND ${hold.id}`);
    c('time', STOCKS[hold.tile].t);
    c('status', `STRUCK ${STOCKS[hold.tile].n.toUpperCase()}`);
  } else if (ph === 'idle') {
    c('label', 'NO ACTIVE ROUND');
    c('time', '--:--');
    c('status', 'THE NEXT DEPLOY STARTS A 60 S ROUND');
  }
  if (ph !== 'open') lastSec = null;
  if (ph !== 'landing') arc.setAttribute('stroke-dashoffset', (C * (1 - Math.max(0, Math.min(1, progress)))).toFixed(1));
  arc.classList.toggle('is-hot', ph === 'striking' || ph === 'closing' || (ph === 'open' && Number(cur.end) - t < 10));
  if (!document.hidden) requestAnimationFrame(frame);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    last = performance.now();
    requestAnimationFrame(frame);
  }
});

// ------------------------------------------------------------------ the sound button
// Browsers play sound only after the visitor clicks, taps or presses a key on the page.
const soundBtn = $('[data-sound]');
if (soundBtn) {
  const label = $('[data-sound-label]', soundBtn);
  const paint = (on) => {
    soundBtn.setAttribute('aria-pressed', String(on));
    label.textContent = !on ? 'Sound off' : isUnlocked() ? 'Sound on' : 'Tap for sound';
  };
  onSound(paint);
  onUnlock(() => paint(soundOn()));
  soundBtn.addEventListener('click', (e) => setSound(unlockedBy() === e ? true : !soundOn()));
}

// ------------------------------------------------------------------ start
async function loadOdds() {
  const [lucky, lode] = await Promise.all([read('LUCKY_ODDS'), read('MOTHERLODE_ODDS')]);
  k('lucky', `1 in ${lucky}`);
  k('lodeOdds', `1 in ${lode}`);
}
const quietly = (fn) => () => fn().catch((e) => console.warn('terminal', e));

if (LIVE) {
  requestAnimationFrame(frame);
  quietly(poll)();
  quietly(loadOdds)();
  quietly(pullLog)();
  setInterval(() => document.hidden || quietly(poll)(), 2500);
  setInterval(() => document.hidden || quietly(pullLog)(), 8000);
} else c('status', `NO DEPLOYMENT ON ${NET.name.toUpperCase()}`);
