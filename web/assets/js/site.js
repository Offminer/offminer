// Shared page chrome: nav, footer, theme, scroll reveals, the wallet button and picker, toasts.
import { NET, LIVE, MINER, DEPLOYMENT, explorerAddr } from './config.js';
import { connect, disconnect, restore, onWallet, availableWallets, onRightChain, switchChain, short, wallet } from './chain.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const h = (html) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
};

// The OffMiner helmet: an orange tile with a white hard hat over two glass lenses.
const MARK = `<svg class="mark" viewBox="126 110 1000 1000" aria-hidden="true"><rect x="126" y="110" width="1000" height="1000" rx="220" fill="#FB6803"/><path fill="#fff" d="M305 614C305 452 448 322 625 322S945 452 945 614ZM302 610H951A55 55 0 0 1 1006 665V667A9 9 0 0 1 997 676H256A9 9 0 0 1 247 667V665A55 55 0 0 1 302 610Z"/><path fill="#FDF5F2" d="M584 714L982 714Q994 714 989 725L907 887Q902 898 890 898L676 898Q664 898 659 887L577 725Q572 714 584 714Z"/><path fill="#FBD6C1" d="M270 714L668 714Q680 714 675 725L593 887Q588 898 576 898L362 898Q350 898 345 887L263 725Q258 714 270 714Z"/><path fill="#FEF3EE" d="M635 714H680L588 898H543Z"/><path fill="#fff" d="M635 714H680L626 822L603.5 777Z"/></svg>`;
export { MARK };

// ------------------------------------------------------------------ theme

const THEME_ICON = {
  light: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  dark: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('offminer:theme', next);
  $$('[data-theme-btn]').forEach((b) => (b.innerHTML = THEME_ICON[next]));
}

// ------------------------------------------------------------------ nav and footer

// Project links in the header.
const GITHUB_URL = 'https://github.com/Offminer';
const X_URL = 'https://x.com/offminerdotcom';
const GITHUB_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.82-.26.82-.57v-2.04c-3.34.73-4.04-1.6-4.04-1.6-.55-1.4-1.34-1.77-1.34-1.77-1.08-.74.09-.73.09-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.3.76-1.6-2.67-.3-5.47-1.34-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.62-5.48 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.21.7.83.57A12 12 0 0 0 12 .3"/></svg>';
const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.59-6.64 7.59H.47l8.6-9.83L0 1.15h7.59l5.25 6.93zm-1.29 19.5h2.04L6.49 3.24H4.3z"/></svg>';
// $OFFM trading. Fill both in when the market opens: the contract address people buy, and where they buy it.
// While they are empty the site shows no buy button and no CA bar.
export const TOKEN_CA = '0x75657904269c52228bd99941fb00d159aac241e7';
export const BUY_URL = 'https://ponsfamily.com/launchpad/0x75657904269c52228bd99941fb00d159aac241e7';
// OffmFeeShare: OffMiner's treasury since block 141002460. $OFFM stakers earn the treasury's share of every round's ETH.
export const FEE_SHARE = '0xBb39E8f597800d6c3F14B8B85D1D646F9FA08B11';
const TOKEN_HREF = BUY_URL || (LIVE && DEPLOYMENT.offm && NET.explorer ? `${NET.explorer}/token/${DEPLOYMENT.offm}` : '/vault');
const ext = (href) => (/^https?:/.test(href) ? ' target="_blank" rel="noopener"' : '');

function socials(cls) {
  const x = X_URL
    ? `<a class="${cls}" href="${X_URL}"${ext(X_URL)} aria-label="OffMiner on X">${X_ICON}<span>X</span></a>`
    : `<span class="${cls} is-soon" role="link" aria-disabled="true" title="X account coming soon">${X_ICON}<span>X</span></span>`;
  return `<a class="${cls}" href="${GITHUB_URL}"${ext(GITHUB_URL)} aria-label="OffMiner on GitHub">${GITHUB_ICON}<span>GitHub</span></a>${x}`;
}
const plate = () => `<a class="gold-plate" href="${TOKEN_HREF}"${ext(TOKEN_HREF)} title="${BUY_URL ? 'Buy $OFFM' : 'OFFM, the OffMiner token, on Blockscout'}"><span>$OFFM</span></a>`;
const caBar = () => TOKEN_CA ? `<div class="ca-bar"><div class="wrap ca-inner"><span class="ca-label">$OFFM CA</span><span class="ca-note">PonsFamily launchpad token, 1B supply. Rounds mine OFFM, not $OFFM. <a href="/stake">Stake $OFFM</a> to earn ETH from every round.</span><button class="ca-addr" data-copy="${TOKEN_CA}" title="Copy the contract address"><code>${TOKEN_CA}</code><span class="ca-copy">Copy</span></button>${BUY_URL ? `<a class="ca-buy" href="${BUY_URL}" target="_blank" rel="noopener">Buy $OFFM</a>` : ''}${NET.explorer ? `<a class="ca-scan" href="${NET.explorer}/token/${TOKEN_CA}" target="_blank" rel="noopener">Blockscout</a>` : ''}</div></div>` : '';

const here = location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
const link = (href, label) => `<a href="${href}"${here === href ? ' aria-current="page"' : ''}>${label}</a>`;

class SiteNav extends HTMLElement {
  connectedCallback() {
    const theme = document.documentElement.dataset.theme || 'light';
    this.innerHTML = `${caBar()}
      <header class="nav">
        <div class="wrap nav-bar">
          <a class="brand" href="/">${MARK}<span>OffMiner</span></a>
          <nav class="nav-links" aria-label="Main">
            ${link('/mine', 'Mine')}
            ${link('/terminal', 'Terminal')}
            ${link('/vault', 'Vault')}
            ${link('/stake', 'Stake')}
            ${link('/rounds', 'Rounds')}
            ${link('/#how', 'How it works')}
            ${link('/docs', 'Docs')}
            <div class="nav-menu-extra">${plate()}${socials('nav-menu-social')}</div>
          </nav>
          <div class="nav-end">
            ${socials('icon-btn nav-social')}
            ${plate()}
            <button class="icon-btn" data-theme-btn aria-label="Switch theme">${THEME_ICON[theme]}</button>
            <button class="btn btn-primary btn-sm" data-wallet-btn>Connect</button>
            <button class="icon-btn nav-burger" aria-label="Menu" aria-expanded="false"><svg viewBox="0 0 24 24"><path d="M4 8h16M4 16h16" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
          </div>
        </div>
      </header>`;
    $('[data-theme-btn]', this).addEventListener('click', toggleTheme);
    const burger = $('.nav-burger', this);
    burger.addEventListener('click', () => {
      const open = this.classList.toggle('open');
      burger.setAttribute('aria-expanded', String(open));
    });
    const btn = $('[data-wallet-btn]', this);
    btn.addEventListener('click', () => (wallet.address ? walletMenu(btn) : pickWallet()));
    onWallet((w) => {
      btn.textContent = w.address ? (onRightChain() ? short(w.address) : 'Wrong network') : 'Connect';
      btn.classList.toggle('btn-warn', !!w.address && !onRightChain());
    });
    const onScroll = () => this.classList.toggle('scrolled', scrollY > 8);
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
}

class SiteFooter extends HTMLElement {
  connectedCallback() {
    // <site-footer cta> adds the closing call to action over the scene (landing page).
    const cta = this.hasAttribute('cta')
      ? `<div class="wrap foot-cta">
          <p class="kicker reveal">Block after block</p>
          <h2 class="reveal" style="--i:1">One stock strikes every minute.</h2>
          <p class="reveal" style="--i:2">Be on it when it does.</p>
          <a class="btn btn-primary btn-lg reveal" style="--i:3" href="/mine">Start mining</a>
        </div>`
      : '<div class="foot-gap"></div>';
    this.innerHTML = `
      <footer class="foot on-film${this.hasAttribute('cta') ? '' : ' foot-short'}">
        <div class="foot-film" aria-hidden="true">
          <img src="/assets/film/footer.webp" srcset="/assets/film/footer-960.webp 960w, /assets/film/footer.webp 1672w" sizes="100vw" alt="" width="1672" height="941" loading="lazy" decoding="async">
        </div>
        <div class="foot-shade" aria-hidden="true"></div>
        ${cta}
        <div class="wrap foot-body">
          <div class="foot-grid">
            <div class="foot-brand">
              <a class="brand" href="/">${MARK}<span>OffMiner</span></a>
              <p>Mine US stocks on Robinhood Chain. One stock strikes every round.</p>
            </div>
            <div><h4>Mine</h4><a href="/mine">The board</a><a href="/vault">Vault</a><a href="/terminal">Terminal</a><a href="/rounds">Round history</a><a href="/#live">Live numbers</a></div>
            <div><h4>Learn</h4><a href="/#how">How it works</a><a href="/docs">Docs</a><a href="/docs#fair">Fairness</a></div>
            <div><h4>Contracts</h4>${
              LIVE
                ? `<a href="${explorerAddr(MINER)}" target="_blank" rel="noopener">OffMiner ${short(MINER)}</a>`
                : '<span class="faint">Not deployed on this network yet</span>'
            }<a href="/docs#contracts">All addresses</a></div>
          </div>
          <div class="foot-legal">
            <p>Independent project, not affiliated with Robinhood or any listed company; logos belong to their owners. Mining is a game of chance. Not investment advice.</p>
            <p class="faint">© ${new Date().getFullYear()} offminer.com</p>
          </div>
        </div>
      </footer>`;
    footParallax($('.foot', this), $('.foot-film img', this));
  }
}

// The footer scene drifts a little slower than the page while it is on screen.
function footParallax(foot, img) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let on = false, queued = false;
  const paint = () => {
    queued = false;
    const r = foot.getBoundingClientRect();
    const t = Math.max(-1, Math.min(1, (r.top + r.height / 2 - innerHeight / 2) / innerHeight));
    img.style.setProperty('--fy', `${(t * 48).toFixed(1)}px`);
  };
  new IntersectionObserver(([e]) => { on = e.isIntersecting; if (on) paint(); }).observe(foot);
  addEventListener('scroll', () => on && !queued && ((queued = true), requestAnimationFrame(paint)), { passive: true });
}

customElements.define('site-nav', SiteNav);
customElements.define('site-footer', SiteFooter);

// ------------------------------------------------------------------ wallet picker

export function pickWallet() {
  const options = availableWallets();
  if (options.length <= 1) return connect(options[0]).catch((e) => toast(e.message, 'err'));
  const dlg = h(`<dialog class="sheet"><h3>Connect a wallet</h3><div class="wallet-list"></div><button class="btn btn-ghost" value="cancel" formmethod="dialog">Cancel</button></dialog>`);
  const list = $('.wallet-list', dlg);
  for (const o of options) {
    const b = h(`<button class="wallet-opt"><span class="wallet-ico"></span><span></span></button>`);
    b.lastElementChild.textContent = o.name;
    if (o.icon && /^data:image\//.test(o.icon)) {
      const img = document.createElement('img');
      img.src = o.icon;
      img.alt = '';
      b.firstElementChild.append(img);
    }
    b.addEventListener('click', () => {
      dlg.close();
      connect(o).catch((e) => toast(e.message, 'err'));
    });
    list.append(b);
  }
  $('button[value=cancel]', dlg).addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

function walletMenu(anchor) {
  if (!onRightChain()) return switchChain().catch((e) => toast(e.message, 'err'));
  const existing = $('.wallet-menu');
  if (existing) return existing.remove();
  const menu = h(`<div class="wallet-menu" role="menu">
    <p class="mono"></p>
    <a role="menuitem" target="_blank" rel="noopener">View on explorer</a>
    <button role="menuitem" data-copy>Copy address</button>
    <button role="menuitem" data-off>Disconnect</button>
  </div>`);
  $('p', menu).textContent = wallet.address;
  const a = $('a', menu);
  if (NET.explorer) a.href = explorerAddr(wallet.address);
  else a.remove();
  $('[data-copy]', menu).onclick = () => (navigator.clipboard?.writeText(wallet.address), toast('Address copied'), menu.remove());
  $('[data-off]', menu).onclick = () => (disconnect(), menu.remove());
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 8}px`;
  menu.style.right = `${Math.max(12, innerWidth - r.right)}px`;
  document.body.append(menu);
  setTimeout(() => addEventListener('click', function off(e) {
    if (!menu.contains(e.target)) (menu.remove(), removeEventListener('click', off));
  }));
}

// ------------------------------------------------------------------ toasts

export function toast(message, kind = 'ok', href) {
  let box = $('.toasts');
  if (!box) document.body.append((box = h('<div class="toasts" aria-live="polite"></div>')));
  const t = h(`<div class="toast toast-${kind}"><span></span></div>`);
  t.firstElementChild.textContent = message;
  if (href) {
    const a = h('<a target="_blank" rel="noopener">View</a>');
    a.href = href;
    t.append(a);
  }
  box.append(t);
  setTimeout(() => t.classList.add('out'), kind === 'err' ? 7000 : 4500);
  setTimeout(() => t.remove(), kind === 'err' ? 7600 : 5100);
}

// ------------------------------------------------------------------ reveals

function reveals() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return $$('.reveal').forEach((el) => el.classList.add('in'));
  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
    { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
  );
  $$('.reveal').forEach((el) => io.observe(el));
}

// ------------------------------------------------------------------ formatting

export const fmt = {
  eth(wei, digits = 4) {
    const n = Number(wei) / 1e18;
    if (n === 0) return '0';
    if (n < 10 ** -digits) return `<${(10 ** -digits).toFixed(digits)}`;
    return n.toLocaleString('en-US', { maximumFractionDigits: digits });
  },
  tok(wei, digits = 2) {
    const n = Number(wei) / 1e18;
    return n.toLocaleString('en-US', { maximumFractionDigits: n < 1 && n > 0 ? 4 : digits });
  },
  compact(n) {
    return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  },
};

// Module scripts run after parsing, so the page's markup is already in place.
// Copy the CA, and show the page's buy buttons once a buy link exists.
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  try {
    await navigator.clipboard.writeText(btn.dataset.copy);
    toast('Contract address copied');
  } catch {
    toast(btn.dataset.copy);
  }
});
if (BUY_URL) for (const a of $$('[data-buy]')) Object.assign(a, { href: BUY_URL, hidden: false });

reveals();
restore();
