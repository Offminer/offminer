// The mine command, as typed in a chat, a reply on X or an MCP call:
//
//   mine NVDA TSLA 0.0001      those tiles, 0.0001 ETH on each
//   mine 3 random 0.0001       3 tiles picked at random
//   mine least 5 0.0001        the 5 least-crowded tiles of the open round (least ETH on them)
//
// Tickers are matched to the board in any case, with or without a leading $. The last word is the ETH a tile
// ("0.0001", "0.0001eth" or "0.0001 ETH"). The command may follow other words on its line ("@offminerdotcom mine
// ..."), and Telegram's "/mine" and "/mine@bot" work too. Nothing may follow the amount, so a command is never read
// as something other than what it says.
import { TILE_COUNT, TICKERS, tileOf, isEthAmount } from './tiles.js';

export class CommandError extends Error {}

export const USAGE = 'mine NVDA TSLA 0.0001 · mine 3 random 0.0001 · mine least 5 0.0001';
const STRATEGY_WORDS = new Map([
  ['random', 'random'],
  ['least', 'least-crowded'],
  ['least-crowded', 'least-crowded'],
  ['leastcrowded', 'least-crowded'],
]);
const isMineWord = (w) => /^\/?mine(@\w+)?$/i.test(w);

/// Finds the line that holds the command and returns its words from "mine" on, or null when there is none.
export function findCommand(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const words = line.split(/[\s,]+/).filter(Boolean);
    const at = words.findIndex(isMineWord);
    if (at >= 0) return words.slice(at);
  }
  return null;
}

/**
 * Parses a mine command. Returns { strategy: 'fixed' | 'random' | 'least-crowded', tiles (fixed: tile indexes, no
 * repeats), count (random and least-crowded), ethPerTile (the decimal string as written, without "eth") }.
 * Throws CommandError with a short reason when the command is not one of the three forms.
 */
export function parseCommand(text) {
  const words = findCommand(text);
  if (!words) throw new CommandError(`Start with "mine", like: ${USAGE}`);
  const rest = words.slice(1);
  if (rest.length && /^eth[.!?]*$/i.test(rest[rest.length - 1])) rest.pop();
  if (!rest.length) throw new CommandError(`Say which tiles and how much ETH a tile, like: ${USAGE}`);
  // a sentence may end on the amount: "0.0001." or "0.0001!"
  const amountWord = rest.pop().replace(/[.!?]+$/, '').replace(/eth$/i, '');
  if (!isEthAmount(amountWord)) {
    throw new CommandError(`End with the ETH a tile, a positive number like 0.0001 (got "${amountWord.slice(0, 24)}"). ${USAGE}`);
  }
  if (!rest.length) throw new CommandError(`Name the tiles before the amount, like: ${USAGE}`);

  const lower = rest.map((w) => w.toLowerCase());
  // least crowded may be written as two words
  const joined = lower.join(' ').replace(/\bleast crowded\b/, 'least-crowded').split(' ');
  const strategyWords = joined.filter((w) => STRATEGY_WORDS.has(w));
  if (strategyWords.length) {
    const others = joined.filter((w) => !STRATEGY_WORDS.has(w));
    if (strategyWords.length > 1 || others.length !== 1 || !/^\d+$/.test(others[0])) {
      throw new CommandError(`Give one count with random or least, like: mine 3 random 0.0001 or mine least 5 0.0001`);
    }
    const count = Number(others[0]);
    if (count < 1 || count > TILE_COUNT) throw new CommandError(`The count must be 1 to ${TILE_COUNT} (got ${others[0]}).`);
    return { strategy: STRATEGY_WORDS.get(strategyWords[0]), count, ethPerTile: amountWord };
  }

  const tiles = [];
  const unknown = [];
  for (const w of rest) {
    if (/^\d+(\.\d*)?$/.test(w)) throw new CommandError(`"${w}" is a number where a ticker should be. A count needs random or least: mine 3 random 0.0001`);
    const i = tileOf(w);
    if (i < 0) unknown.push(w.slice(0, 16));
    else if (!tiles.includes(i)) tiles.push(i);
  }
  if (unknown.length) {
    throw new CommandError(`Not on the board: ${unknown.join(', ')}. The 30 tickers: ${TICKERS.join(' ')}`);
  }
  return { strategy: 'fixed', tiles, ethPerTile: amountWord };
}
