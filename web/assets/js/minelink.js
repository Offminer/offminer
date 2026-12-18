// Signing links for the board: /mine?tiles=NVDA,TSLA&eth=0.0001 preselects those tiles and the ETH a tile.
// A link only fills in the form. The visitor still connects a wallet, checks it and presses Deploy; nothing is signed
// or sent by opening one. Pure functions with no DOM, so lib/agentic and its tests read links by the same rules.
import { STOCKS } from './stocks.js';

const BY_TICKER = new Map(STOCKS.map((s) => [s.t, s.i]));

/// A positive decimal ETH amount with at most 18 decimals, like "0.0001". No sign, no exponent, no comma.
export function isEthAmount(v) {
  if (typeof v !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(v)) return false;
  const [i, f = ''] = v.split('.');
  return f.length <= 18 && /[1-9]/.test(i + f);
}

/// The tile index of a ticker (case-insensitive, an optional leading $ as in a cashtag), or -1.
export function tileOf(ticker) {
  const i = BY_TICKER.get(String(ticker).trim().replace(/^\$/, '').toUpperCase());
  return i === undefined ? -1 : i;
}

/**
 * Reads `tiles` and `eth` from a query string.
 *   tiles: tile indexes in the order given, without repeats, or null when the link has no tiles parameter
 *   eth: the amount a tile as written, or null when absent or not an amount
 *   unknown: the tickers left out because they are not on the board
 *   badEth: the eth value left out because it is not an amount (null when fine or absent)
 */
export function readMineLink(search) {
  const q = new URLSearchParams(search);
  const out = { tiles: null, eth: null, unknown: [], badEth: null };
  const t = q.get('tiles');
  if (t !== null) {
    out.tiles = [];
    for (const raw of t.split(/[\s,]+/).filter(Boolean).slice(0, 64)) {
      const i = tileOf(raw);
      if (i < 0) {
        const shown = raw.slice(0, 16);
        if (!out.unknown.includes(shown)) out.unknown.push(shown);
      } else if (!out.tiles.includes(i)) out.tiles.push(i);
    }
  }
  const e = q.get('eth');
  if (e !== null) {
    const v = e.trim();
    if (isEthAmount(v)) out.eth = v;
    else out.badEth = e.slice(0, 24);
  }
  return out;
}

/// The link for a set of tiles (indexes) and an amount a tile: https://offminer.com/mine?tiles=NVDA,TSLA&eth=0.0001.
/// `net` (for a local preview: "local") goes first in the query when given.
export function mineLink(tiles, eth, { site = 'https://offminer.com', net } = {}) {
  if (!tiles.length || tiles.some((i) => !STOCKS[i])) throw new Error('mineLink: tiles must be tile indexes 0 to 29');
  if (!isEthAmount(String(eth))) throw new Error(`mineLink: ${eth} is not an ETH amount`);
  const tickers = tiles.map((i) => STOCKS[i].t).join(',');
  return `${site}/mine?${net ? `net=${net}&` : ''}tiles=${tickers}&eth=${eth}`;
}
