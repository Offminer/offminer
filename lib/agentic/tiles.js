// The 30 tiles, by ticker and by bit. Tile i in the contract is STOCKS[i] in web/assets/js/stocks.js.
import { STOCKS, TILE_COUNT } from '../../web/assets/js/stocks.js';
import { tileOf, isEthAmount } from '../../web/assets/js/minelink.js';

export { STOCKS, TILE_COUNT, tileOf, isEthAmount };

export const TICKERS = STOCKS.map((s) => s.t);
export const ALL_TILES_MASK = (1n << BigInt(TILE_COUNT)) - 1n;

/// The deploy bitmask of a list of tile indexes: bit i is tile i.
export function tileMask(tiles) {
  let m = 0n;
  for (const i of tiles) {
    if (!Number.isInteger(i) || i < 0 || i >= TILE_COUNT) throw new Error(`tile ${i} is not on the board (0 to ${TILE_COUNT - 1})`);
    m |= 1n << BigInt(i);
  }
  return m;
}

/// The tile indexes set in a bitmask, lowest first.
export function tilesOfMask(mask) {
  const out = [];
  for (let i = 0; i < TILE_COUNT; i++) if ((BigInt(mask) >> BigInt(i)) & 1n) out.push(i);
  return out;
}

export const tickersOf = (tiles) => tiles.map((i) => STOCKS[i].t);
