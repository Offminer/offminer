// Landing page: the stock marquee, the board teaser, live numbers and the live round card.
import { $, $$, h, fmt } from './site.js';
import { STOCKS } from './stocks.js';
import { LIVE, NET } from './config.js';
import { read } from './chain.js';

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ------------------------------------------------------------------ marquee
const list = $('[data-tickers]');
const item = (s, dup) =>
  `<li${dup ? ' aria-hidden="true"' : ''}><img src="${s.logo}" alt="" width="24" height="24" loading="lazy">${s.n}<span>${s.t}</span></li>`;
list.innerHTML = STOCKS.map((s) => item(s)).join('') + STOCKS.map((s) => item(s, true)).join('');

// ------------------------------------------------------------------ board teaser
const board = $('[data-mini-board]');
board.innerHTML = STOCKS.map((s) => `<div class="mini-tile" data-i="${s.i}"><img src="${s.logo}" alt="" loading="lazy"><b>${s.t}</b></div>`).join('');
const tiles = $$('.mini-tile', board);
let strikeAt = -1;
function strike(i) {
  tiles.forEach((t) => t.classList.toggle('strike', Number(t.dataset.i) === i));
}
if (!calm) {
  setInterval(() => {
    if (document.hidden) return;
    let next;
    do next = Math.floor(Math.random() * tiles.length);
    while (next === strikeAt);
    strikeAt = next;
    strike(next);
  }, 2200);
}

// ------------------------------------------------------------------ hero parallax
if (!calm) {
  const frame = $('[data-parallax]');
  const copy = $('.open-copy');
  const hero = $('.open');
  let queued = false;
  const paint = () => {
    queued = false;
    const y = Math.min(scrollY, hero.offsetHeight);
    frame.style.setProperty('--py', `${(y * 0.18).toFixed(1)}px`);
    copy.style.transform = `translate3d(0, ${(-y * 0.08).toFixed(1)}px, 0)`;
    copy.style.opacity = String(Math.max(0, 1 - (y / hero.offsetHeight) * 1.3).toFixed(3));
  };
  addEventListener('scroll', () => queued || ((queued = true), requestAnimationFrame(paint)), { passive: true });
}

// ------------------------------------------------------------------ dust in the sunbeams
// A few dozen warm motes drifting through the hall's light. Stops when the hero is off screen or the tab is hidden.
if (!calm) {
  const canvas = $('[data-dust]');
  const ctx = canvas.getContext('2d');
  const hero = $('.open');
  let w = 0, hgt = 0, dpr = 1, motes = [], visible = true, raf = 0;
  const spawn = (anywhere) => ({
    x: Math.random() * w,
    y: anywhere ? Math.random() * hgt : hgt + 10,
    r: 0.6 + Math.random() * 1.8,
    vx: (Math.random() - 0.3) * 0.12,
    vy: -(0.08 + Math.random() * 0.28),
    a: 0.25 + Math.random() * 0.55,
    tw: Math.random() * Math.PI * 2,
  });
  const size = () => {
    dpr = Math.min(devicePixelRatio || 1, 2);
    w = canvas.clientWidth; hgt = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(90, (w * hgt) / 16000));
    motes = Array.from({ length: n }, () => spawn(true));
  };
  const frame = (t) => {
    raf = 0;
    if (!visible || document.hidden) return;
    ctx.clearRect(0, 0, w, hgt);
    for (const m of motes) {
      m.x += m.vx + Math.sin(t / 2400 + m.tw) * 0.08;
      m.y += m.vy;
      if (m.y < -10 || m.x < -10 || m.x > w + 10) Object.assign(m, spawn(false));
      // brighter towards the windows on the left and the light shafts in the middle
      const beam = 0.55 + 0.45 * Math.cos((m.x / w - 0.35) * Math.PI * 1.6);
      const alpha = m.a * beam * (0.6 + 0.4 * Math.sin(t / 900 + m.tw));
      ctx.beginPath();
      ctx.fillStyle = `rgba(255, ${190 + Math.round(40 * beam)}, 140, ${alpha.toFixed(3)})`;
      ctx.shadowColor = 'rgba(255, 170, 80, 0.9)';
      ctx.shadowBlur = m.r * 6;
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  };
  const start = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; start(); }).observe(hero);
  document.addEventListener('visibilitychange', start);
  new ResizeObserver(() => { size(); start(); }).observe(canvas);
}

// ------------------------------------------------------------------ live data
$('[data-rc-net]').textContent = NET.name;
const timerEl = $('[data-rc-timer]');
const labelEl = $('[data-rc-label]');

if (!LIVE) {
  labelEl.textContent = 'Launching soon';
  timerEl.textContent = '01:00';
  $('[data-rc-deployed]').textContent = '–';
  $('[data-rc-lode]').textContent = '–';
  $('[data-rc-strike]').innerHTML = '<span>Contracts are not live on this network yet.</span>';
  const state = $('[data-pulse-state]');
  $('span', state).textContent = 'Numbers appear here as soon as the contracts go live.';
  state.hidden = false;
} else {
  let endAt = 0; // local ms when the open round ends
  let skew = 0; // chain time minus local time, in ms
  let idleFor = 0; // round length in s while an empty round waits for its first deploy, else 0
  let counted = false;

  const tick = () => {
    const left = idleFor || Math.max(0, Math.round((endAt - Date.now() - skew) / 1000));
    timerEl.innerHTML = endAt
      ? `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}${idleFor ? '<small>Waiting for miners</small>' : ''}`
      : '--:--';
  };
  setInterval(tick, 250);

  async function refresh() {
    try {
      const s = await read('state');
      skew = Number(s.timestamp) * 1000 - Date.now();
      const [round] = await read('getRound', [s.currentRoundId]);
      endAt = Number(round.end) * 1000;
      const idle = round.totalDeployed === 0n && s.settleCursor >= s.currentRoundId && Date.now() + skew >= endAt;
      idleFor = idle ? Number(s.roundDuration) : 0;
      labelEl.textContent = `Round ${s.currentRoundId}`;
      $('[data-rc-deployed]').textContent = `${fmt.eth(round.totalDeployed)} ETH`;
      $('[data-rc-lode]').textContent = `${fmt.tok(s.motherlodePool)} OFFM`;
      $('[data-min-deploy]').textContent = `From ${fmt.eth(s.minDeploy)} ETH a tile`;
      $('[data-emission]').textContent = `${fmt.tok(s.emission)} OFFM a round now`;
      $('[data-emission-inline]').textContent = `${fmt.tok(s.emission)} OFFM now`;
      $('[data-lode-card]').textContent = `Mother Lode: ${fmt.tok(s.motherlodePool)} OFFM`;

      // The last settled round with deploys.
      for (let id = Number(s.settleCursor) - 1; id > 0 && id > Number(s.settleCursor) - 8; id--) {
        const [r] = await read('getRound', [BigInt(id)]);
        if (r.totalDeployed > 0n && r.settled) {
          const st = STOCKS[r.winningTile];
          const box = $('[data-rc-strike]');
          box.replaceChildren(h(`<img src="${st.logo}" alt="">`), h(`<span>Round ${id}: <b class="accent">${st.t}</b> struck, ${fmt.eth(r.pot)} ETH to its miners</span>`));
          if (!counted) strike(r.winningTile);
          break;
        }
      }

      const values = {
        rounds: Number(s.minedRounds),
        eth: Number(s.totalEthDeployed) / 1e18,
        offm: Number(s.totalOffmMined) / 1e18,
        lode: Number(s.motherlodePool) / 1e18,
      };
      const show = (t) => {
        for (const [k, v] of Object.entries(values)) {
          const el = $(`[data-pulse="${k}"]`);
          el.textContent = k === 'rounds' ? Math.round(v * t).toLocaleString('en-US') : fmt.compact(v * t);
        }
      };
      if (counted || calm) show(1);
      else {
        counted = true;
        show(0);
        const io = new IntersectionObserver(([e]) => {
          if (!e.isIntersecting) return;
          io.disconnect();
          const t0 = performance.now();
          const step = (now) => {
            const p = Math.min(1, (now - t0) / 1400);
            show(1 - Math.pow(1 - p, 4));
            if (p < 1) requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
          setTimeout(() => show(1), 1500);
        }, { threshold: 0.5 });
        io.observe($('.pulse-grid'));
      }
      const state = $('[data-pulse-state]');
      $('span', state).textContent = `Live from ${NET.name}.`;
      state.hidden = false;
    } catch (e) {
      console.warn('live data unavailable', e);
    }
  }
  refresh();
  setInterval(() => document.hidden || refresh(), 6000);
}
