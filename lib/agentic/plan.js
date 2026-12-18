// Plans: which tiles, how much, and the unsigned transaction plus the signing link, with the checks the contract
// would apply. Pure functions over a board read by chain.js, so the MCP server, the bots and the agent plan alike.
import { parseEther, formatEther } from '../../web/assets/vendor/viem.js';
import { mineLink } from '../../web/assets/js/minelink.js';
import { TILE_COUNT, STOCKS, tickersOf, isEthAmount } from './tiles.js';
import { buildDeployTx, buildClaimTx, MAX_AMOUNT_PER_TILE, MAX_CLAIM_IDS } from './tx.js';

export const STRATEGIES = ['fixed', 'least-crowded', 'random'];

/// ETH as a short decimal string: formatEther, which never rounds.
export const eth = (wei) => formatEther(BigInt(wei));

/// Normalises an ETH amount string ("0.00010" -> "0.0001"). Throws on anything that is not a positive amount.
export function normEth(v, name = 'ethPerTile') {
  const s = String(v ?? '').trim();
  if (!isEthAmount(s)) throw new Error(`${name} must be a positive ETH amount with at most 18 decimals, like "0.0001" (got ${JSON.stringify(v ?? null)})`);
  return formatEther(parseEther(s));
}

/// The ETH on each tile that a deploy sent now would join: the open round's, or zeros when it lands in a new round.
export const crowdOf = (board) => (board.phase === 'open' ? board.totals : Array(TILE_COUNT).fill(0n));

/**
 * The tiles for a strategy.
 *   fixed: the tiles given.
 *   random: `count` tiles, each set of tiles equally likely.
 *   least-crowded: the `count` tiles with the least ETH on them in the round the deploy lands in; ties go to the tile
 *   with fewer miners, then at random. When the round has ended, the deploy lands in a new, empty round, so every
 *   tile ties and the pick is random.
 * `rng` returns [0, 1); tests pass a seeded one.
 */
export function pickTiles({ strategy, tiles, count }, board, rng = Math.random) {
  if (strategy === 'fixed') {
    if (!Array.isArray(tiles) || !tiles.length) throw new Error('fixed needs at least one tile');
    return [...new Set(tiles)];
  }
  if (!Number.isInteger(count) || count < 1 || count > TILE_COUNT) throw new Error(`${strategy} needs a count of 1 to ${TILE_COUNT}`);
  const order = [...Array(TILE_COUNT).keys()];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (strategy === 'random') return order.slice(0, count);
  if (strategy !== 'least-crowded') throw new Error(`strategy must be one of ${STRATEGIES.join(', ')}`);
  const crowd = crowdOf(board);
  const miners = board.phase === 'open' ? board.tileMiners : Array(TILE_COUNT).fill(0);
  // a stable sort over a shuffled order breaks the remaining ties at random
  order.sort((a, b) => (crowd[a] === crowd[b] ? miners[a] - miners[b] : crowd[a] < crowd[b] ? -1 : 1));
  return order.slice(0, count);
}

/// What happens to a deploy sent now, in one sentence.
export function roundNote(board) {
  if (board.paused) return 'Mining is paused: deploy() reverts until the owner unpauses. Claims still work.';
  if (board.phase === 'open') return `Round ${board.roundId} is open, ${board.secondsLeft} s left.`;
  if (board.phase === 'idle') return `Round ${board.roundId} ended with nothing in it; a deploy now opens round ${board.landsIn} and starts its ${board.roundDuration} s clock.`;
  return `Round ${board.roundId} has ended and is waiting to be closed; a deploy now closes it and lands in round ${board.landsIn}.`;
}

/**
 * Plans a deploy. Returns
 *   { ok, problems[], warnings[], checks[], tiles, tickers, ethPerTile, total, totalWei, round, tx, link }
 * ok is false when the contract would revert (paused, below the minimum, above uint88) or the request is malformed;
 * then tx is null. warnings never block: a deploy that lands in the next round, a round about to close, a wallet
 * that holds less than the total.
 */
export function planDeploy({ board, net, tiles, ethPerTile, balance = null, closingSoon = 5 }) {
  const problems = [];
  const warnings = [];
  const checks = [];
  let per = null;
  let perWei = 0n;
  try {
    per = normEth(ethPerTile);
    perWei = parseEther(per);
  } catch (e) {
    problems.push(e.message);
  }
  const list = [...new Set(tiles || [])];
  if (!list.length || list.length > TILE_COUNT || list.some((i) => !Number.isInteger(i) || !STOCKS[i])) problems.push(`pick 1 to ${TILE_COUNT} tiles on the board`);
  const n = BigInt(list.length);
  const totalWei = perWei * n;

  if (per) {
    const okMin = perWei >= board.minDeploy;
    checks.push({ name: 'minDeploy', ok: okMin, detail: `${per} ETH a tile ${okMin ? '>=' : '<'} the minimum ${eth(board.minDeploy)} ETH` });
    if (!okMin) problems.push(`${per} ETH a tile is below the minimum of ${eth(board.minDeploy)} ETH a tile: deploy() would revert with BadAmount`);
    if (perWei > MAX_AMOUNT_PER_TILE) problems.push('that amount a tile is above what deploy() accepts (uint88)');
  }
  checks.push({ name: 'round', ok: !board.paused, detail: roundNote(board) });
  if (board.paused) problems.push('Mining is paused: deploy() would revert with Paused');
  else if (board.phase !== 'open') warnings.push(roundNote(board));
  else if (board.secondsLeft <= closingSoon) warnings.push(`Round ${board.roundId} closes in ${board.secondsLeft} s; a deploy mined after that lands in round ${board.roundId + 1n}.`);
  if (per && list.length) checks.push({ name: 'value', ok: true, detail: `value ${eth(totalWei)} ETH = ${list.length} tile${list.length === 1 ? '' : 's'} x ${per} ETH, as deploy() requires` });
  if (balance !== null && per && list.length) {
    const enough = BigInt(balance) > totalWei;
    checks.push({ name: 'balance', ok: enough, detail: `the wallet holds ${eth(balance)} ETH; the deploy is ${eth(totalWei)} ETH plus gas` });
    if (!enough) warnings.push(`The wallet holds ${eth(balance)} ETH, not enough for ${eth(totalWei)} ETH plus gas: the deploy would fail.`);
  }

  const ok = problems.length === 0;
  return {
    ok,
    problems,
    warnings,
    checks,
    tiles: list,
    tickers: list.every((i) => STOCKS[i]) ? tickersOf(list) : [],
    ethPerTile: per,
    total: per ? eth(totalWei) : null,
    totalWei: totalWei.toString(),
    round: { id: board.roundId, phase: board.phase, secondsLeft: board.secondsLeft, landsIn: board.landsIn },
    tx: ok ? buildDeployTx({ miner: net.miner, chainId: net.chainId, tiles: list, amountPerTile: perWei }) : null,
    link: ok ? mineLink(list, per, { site: net.site, net: net.linkNet }) : null,
  };
}

/// The claim link: the rewards panel on /mine.
export const claimLink = (net) => `${net.site}/mine${net.linkNet ? `?net=${net.linkNet}` : ''}#claim`;

/**
 * Plans a claim of the rounds readMiner found with something in them. At most MAX_CLAIM_IDS rounds per transaction;
 * the oldest first, so repeated claims work through a long list.
 */
export function planClaim({ minerInfo, net }) {
  const ids = minerInfo.claimable.map((c) => c.id).sort((a, b) => (a < b ? -1 : 1)).slice(0, MAX_CLAIM_IDS);
  const inTx = minerInfo.claimable.filter((c) => ids.includes(c.id));
  const ethWei = inTx.reduce((a, c) => a + c.eth, 0n);
  const offmWei = inTx.reduce((a, c) => a + c.offm, 0n);
  return {
    ok: ids.length > 0,
    rounds: ids,
    eth: eth(ethWei),
    offm: formatEther(offmWei),
    more: minerInfo.claimable.length - ids.length,
    tx: ids.length ? buildClaimTx({ miner: net.miner, chainId: net.chainId, ids }) : null,
    link: claimLink(net),
  };
}
