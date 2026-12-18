// lib/agentic: the shared code behind OffMiner's agentic ways in (the MCP server at /api/mcp, the Telegram bot at
// /api/telegram, the X reply bot and the reference agent). Plain ESM; the only dependency is the viem bundle the
// site already vendors. Nothing here holds a key, signs or sends: it reads the chain and builds unsigned
// transactions and signing links.
export * from './net.js';
export * from './tiles.js';
export * from './command.js';
export * from './tx.js';
export * from './chain.js';
export * from './plan.js';
export * from './text.js';
export { readMineLink, mineLink } from '../../web/assets/js/minelink.js';

import { parseCommand } from './command.js';
import { pickTiles, planDeploy } from './plan.js';

/// Parses a mine command and plans it against a board: the command's tiles, or its pick for random and least.
export function planCommand({ text, board, net, balance = null, rng = Math.random }) {
  const cmd = parseCommand(text);
  const tiles = pickTiles(cmd, board, rng);
  return { command: cmd, ...planDeploy({ board, net, tiles, ethPerTile: cmd.ethPerTile, balance }) };
}
