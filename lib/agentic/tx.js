// Unsigned OffMiner transactions: { to, data, value, chainId }, for the owner's own wallet or agent to sign.
// Only two calls are ever built, deploy(uint256,uint256) and claim(uint256[]); their calldata is plain ABI encoding,
// written out here so the code needs nothing beyond the vendored viem bundle. lib/agentic/test checks it against
// viem's encodeFunctionData.
import { getAddress } from '../../web/assets/vendor/viem.js';
import { tileMask, TILE_COUNT, ALL_TILES_MASK } from './tiles.js';

export const SELECTOR = { deploy: '0x5e79bb60', claim: '0x6ba4c138', crank: '0x9c16a9e8' };
/// deploy() reverts with BadAmount above uint88.
export const MAX_AMOUNT_PER_TILE = (1n << 88n) - 1n;
/// At most this many rounds in one claim transaction.
export const MAX_CLAIM_IDS = 200;

const word = (n) => {
  const v = BigInt(n);
  if (v < 0n || v >= 1n << 256n) throw new Error(`${n} does not fit in a uint256`);
  return v.toString(16).padStart(64, '0');
};
const hexBody = (data) => {
  const d = String(data || '');
  if (!/^0x([0-9a-fA-F]{2})*$/.test(d)) throw new Error('calldata is not hex');
  return d.slice(2).toLowerCase();
};

export const encodeDeploy = (mask, amountPerTile) => SELECTOR.deploy + word(mask) + word(amountPerTile);
export const encodeClaim = (ids) => SELECTOR.claim + word(32) + word(ids.length) + ids.map(word).join('');
export const encodeCrank = () => SELECTOR.crank;

/// Decodes calldata built for OffMiner: { fn: 'deploy', mask, amountPerTile } or { fn: 'claim', ids } or
/// { fn: 'crank' }. Throws on anything else, including extra or missing bytes.
export function decodeCall(data) {
  const body = hexBody(data);
  const sel = '0x' + body.slice(0, 8);
  const at = (k) => BigInt('0x' + body.slice(8 + 64 * k, 8 + 64 * (k + 1)));
  if (sel === SELECTOR.deploy) {
    if (body.length !== 8 + 128) throw new Error('deploy calldata must be exactly two words');
    return { fn: 'deploy', mask: at(0), amountPerTile: at(1) };
  }
  if (sel === SELECTOR.claim) {
    if (body.length < 8 + 128 || at(0) !== 32n) throw new Error('claim calldata must hold one uint256[] at offset 32');
    const n = at(1);
    if (n > BigInt(MAX_CLAIM_IDS) || body.length !== 8 + 64 * (2 + Number(n))) throw new Error('claim calldata length does not match its array');
    return { fn: 'claim', ids: Array.from({ length: Number(n) }, (_, k) => at(2 + k)) };
  }
  if (sel === SELECTOR.crank) {
    if (body.length !== 8) throw new Error('crank takes no arguments');
    return { fn: 'crank' };
  }
  throw new Error(`calldata selector ${sel} is not deploy, claim or crank`);
}

const popcount = (m) => {
  let c = 0;
  for (let x = BigInt(m); x; x &= x - 1n) c++;
  return c;
};

/// deploy(mask, amountPerTile) with value = tiles × amountPerTile, exactly as the contract requires.
export function buildDeployTx({ miner, chainId, tiles, amountPerTile }) {
  if (!tiles.length || tiles.length > TILE_COUNT) throw new Error(`pick 1 to ${TILE_COUNT} tiles`);
  const amount = BigInt(amountPerTile);
  if (amount <= 0n || amount > MAX_AMOUNT_PER_TILE) throw new Error('amountPerTile is out of range');
  const mask = tileMask(tiles);
  if (popcount(mask) !== tiles.length) throw new Error('a tile is listed twice');
  return {
    to: getAddress(miner),
    data: encodeDeploy(mask, amount),
    value: (amount * BigInt(tiles.length)).toString(),
    chainId,
  };
}

/// claim(ids). Rounds must be settled, or the call reverts with NotSettled.
export function buildClaimTx({ miner, chainId, ids }) {
  if (!ids.length || ids.length > MAX_CLAIM_IDS) throw new Error(`claim 1 to ${MAX_CLAIM_IDS} rounds at a time`);
  return { to: getAddress(miner), data: encodeClaim(ids.map(BigInt)), value: '0', chainId };
}

export { popcount, ALL_TILES_MASK };
