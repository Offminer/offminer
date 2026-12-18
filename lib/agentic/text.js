// The words the bots answer with. One place, so Telegram, X and the MCP server describe a plan the same way.
import { STOCKS } from './tiles.js';
import { eth } from './plan.js';

/// A link without its scheme, as chat apps show it: offminer.com/mine?tiles=NVDA,TSLA&eth=0.0001
export const bare = (link) => String(link).replace(/^https?:\/\//, '');

/// "AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: offminer.com/mine?tiles=AAPL,HOOD&eth=0.0001"
export const deployLine = (plan) => `${plan.tickers.join(' + ')} · ${plan.total} ETH · Sign it in your wallet: ${bare(plan.link)}`;

/// X counts every link as 23 characters, whatever its length.
export const X_LINK_LENGTH = 23;
export const X_MAX = 280;
export const xLength = (text, link) => text.replace(bare(link), '').length + X_LINK_LENGTH;

/// "NVDA + TSLA, 0.0001 ETH each. Sign it in your wallet: offminer.com/mine?tiles=NVDA,TSLA&eth=0.0001"
/// With many tiles the tickers give way to a count, so the reply fits in one post.
export function xReply(plan) {
  const tail = `, ${plan.ethPerTile} ETH each. Sign it in your wallet: ${bare(plan.link)}`;
  const full = `${plan.tickers.join(' + ')}${tail}`;
  if (xLength(full, plan.link) <= X_MAX) return full;
  return `${plan.tickers.length} stocks${tail}`;
}

/// One line about a settled round: "Round 812: NVDA struck. 0.0021 ETH to its miners, 35 OFFM. Lucky Strike."
export function strikeLine(s) {
  if (!s) return 'No strike yet.';
  if (s.rolledOver) return `Round ${s.roundId}: ${s.ticker} struck with nobody on it, so ${eth(s.totalDeployed)} ETH (less the fee) rolls over to the next paying round.`;
  const extras = [s.luckyStrike ? 'Lucky Strike' : '', s.motherlode ? 'Mother Lode' : ''].filter(Boolean).join(', ');
  return `Round ${s.roundId}: ${s.ticker} struck. ${eth(s.pot)} ETH and ${eth(s.reward + s.motherlodeReward)} OFFM to its miners.${extras ? ` ${extras}.` : ''}`;
}

/// The busiest tiles of a board, "NVDA 0.003, TSLA 0.001", for a short round summary.
export function topTiles(board, k = 3) {
  return board.totals
    .map((v, i) => [v, i])
    .filter(([v]) => v > 0n)
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] > b[0] ? -1 : 1))
    .slice(0, k)
    .map(([v, i]) => `${STOCKS[i].t} ${eth(v)}`)
    .join(', ');
}
