// OffMiner Telegram bot: a webhook at https://offminer.com/api/telegram.
//
// Telegram POSTs each update here with the X-Telegram-Bot-Api-Secret-Token header set to the secret given to
// setWebhook; anything without the right secret is refused with 401 and never read. The bot answers five commands:
//   /round                   the open round, the busiest tiles and the last strike
//   /odds                    the contract's draws and split
//   /mine NVDA TSLA 0.0001   what it would deploy and the signing link (also "mine 3 random 0.0001", "mine least 5 0.0001")
//   /claim <address>         the rounds that wallet can claim and the link to the claim panel
//   /help                    the commands
// It holds no wallet key, signs nothing and sends no transaction: a signing link only fills in offminer.com/mine,
// where the user connects their own wallet and presses Deploy. It keeps no storage and no user data; each update is
// answered from the chain and forgotten. Chain reads go through lib/agentic's read guard.
//
// Env: TELEGRAM_BOT_TOKEN (to call sendMessage), TELEGRAM_WEBHOOK_SECRET (the secret_token given to setWebhook).
// Optional: TELEGRAM_BOT_USERNAME (commands addressed to another bot, /cmd@OtherBot, are then ignored) and the
// lib/agentic network variables (OFFMINER_NET, OFFMINER_RPC, OFFMINER_MINER, OFFMINER_SITE).
import { timingSafeEqual } from 'node:crypto';
import {
  networkFromEnv, makeReader, readBoard, lastStrike, readOdds, readMiner, pickTiles, planDeploy, parseCommand, CommandError,
  eth, strikeLine, topTiles, deployLine, bare, claimLink, roundNote, USAGE,
} from '../lib/agentic/index.js';
import { getAddress } from '../web/assets/vendor/viem.js';

const MAX_BODY = 64 * 1024;

export const HELP = [
  '<b>OffMiner bot</b>: reads the board on Robinhood Chain and builds signing links. It holds no keys and sends nothing; you sign in your own wallet.',
  '',
  '/round: the open round and the last strike',
  '/odds: how a round is drawn and paid',
  '/mine NVDA TSLA 0.0001: those tiles, 0.0001 ETH on each',
  '/mine 3 random 0.0001 · /mine least 5 0.0001',
  '/claim 0xYourWallet: the rounds you can claim',
].join('\n');

export const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const link = (href, text = bare(href)) => `<a href="${esc(href)}">${esc(text)}</a>`;
const shortAddr = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/// Splits "/mine@OffMinerBot AAPL 0.1" into { cmd: 'mine', to: 'OffMinerBot', args: 'AAPL 0.1' }; null for plain text.
export function readCommand(text) {
  const m = /^\/([a-z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(String(text ?? '').trim());
  return m ? { cmd: m[1].toLowerCase(), to: m[2] || null, args: (m[3] || '').trim() } : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Replies (HTML parse mode)
// ---------------------------------------------------------------------------------------------------------------
async function replyRound(ctx) {
  const b = await readBoard(ctx.reader);
  const s = await lastStrike(ctx.reader, b.settleCursor);
  const head = b.phase === 'open' && !b.paused ? `<b>Round ${b.roundId}</b> · open · ${b.secondsLeft} s left` : `<b>Round ${b.roundId}</b>\n${esc(roundNote(b))}`;
  const busy = topTiles(b);
  return [
    head,
    `${b.miners} miner${b.miners === 1 ? '' : 's'} · ${eth(b.totalDeployed)} ETH deployed${busy ? ` · most on ${esc(busy)}` : ''}`,
    `Minimum ${eth(b.minDeploy)} ETH a tile`,
    `Last strike: ${esc(strikeLine(s))}`,
    link(`${ctx.net.site}/mine${ctx.net.linkNet ? `?net=${ctx.net.linkNet}` : ''}`),
  ].join('\n');
}

async function replyOdds(ctx) {
  const o = await readOdds(ctx.reader);
  const s = o.state;
  return [
    `One tile in ${o.TILES} strikes each round. A deploy on k tiles is on the struck tile with probability k/${o.TILES}.`,
    `The round's ETH less the ${Number(s.feeBps) / 100}% fee, plus any rollover, goes to the struck tile's miners, pro rata.`,
    `${eth(s.emission)} OFFM a mined round: ${Number(o.WINNERS_BPS) / 100}% to the struck tile's miners, ${Number(o.MOTHERLODE_BPS) / 100}% to the Mother Lode, the rest to the Vault.`,
    `Lucky Strike: 1 paying round in ${o.LUCKY_ODDS}; one miner on the tile, weighted by stake, gets the tile's OFFM.`,
    `Mother Lode: 1 paying round in ${o.MOTHERLODE_ODDS}; the pool (${eth(s.motherlodePool)} OFFM now) goes to the tile's miners.`,
    'These are the contract\'s rules, not a forecast. In each round 29 of 30 tiles get nothing.',
  ].join('\n');
}

async function replyMine(ctx, args) {
  let cmd;
  try { cmd = parseCommand(`mine ${args}`); } catch (e) { if (e instanceof CommandError) return esc(e.message); throw e; }
  let b;
  try { b = await readBoard(ctx.reader); } catch {
    return 'Could not read the board right now. Try again in a few seconds.';
  }
  const tiles = pickTiles(cmd, b, ctx.rng);
  const p = planDeploy({ board: b, net: ctx.net, tiles, ethPerTile: cmd.ethPerTile });
  if (!p.ok) return esc(`${p.problems.join('. ')}.`);
  // One line. The round at signing time is what counts, and /mine shows it live, so the round now is left out.
  return `${esc(p.tickers.join(' + '))} · ${p.total} ETH · Sign it in your wallet: ${link(p.link)}`;
}

async function replyClaim(ctx, args) {
  const a = args.split(/\s+/)[0] || '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return 'Give a wallet address: /claim 0xYourWallet';
  const owner = getAddress(a.toLowerCase());
  const m = await readMiner(ctx.reader, owner, { limit: 100, recent: 0 });
  const where = link(claimLink(ctx.net));
  if (!m.claimable.length) return `Nothing to claim for ${shortAddr(owner)} in its newest ${m.scanned} round${m.scanned === 1 ? '' : 's'} (${m.rounds} played). ${where}`;
  const ids = m.claimable.map((c) => String(c.id));
  return [
    `${ids.length} round${ids.length === 1 ? '' : 's'} to claim for ${shortAddr(owner)}: ${ids.join(', ')}`,
    `${eth(m.eth)} ETH + ${eth(m.offm)} OFFM`,
    `Claim on ${where} with that wallet connected.`,
  ].join('\n');
}

/// The reply to one message text, or null when the bot should stay quiet.
export async function replyTo(text, ctx, { privateChat = true } = {}) {
  const c = readCommand(text);
  if (!c) return privateChat && /^\s*mine\b/i.test(String(text)) ? replyMine(ctx, String(text).trim().replace(/^mine\s*/i, '')) : privateChat ? HELP : null;
  if (c.to && ctx.username && c.to.toLowerCase() !== ctx.username.toLowerCase()) return null;
  try {
    switch (c.cmd) {
      case 'round': return await replyRound(ctx);
      case 'odds': return await replyOdds(ctx);
      case 'mine': return c.args ? await replyMine(ctx, c.args) : `Say which tiles and how much ETH a tile: ${esc(USAGE.replace(/mine /g, '/mine '))}`;
      case 'claim': return await replyClaim(ctx, c.args);
      case 'help':
      case 'start': return HELP;
      default: return privateChat ? HELP : null;
    }
  } catch {
    return `Could not read ${esc(ctx.net.name)} right now. Try again in a few seconds.`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------
function sameSecret(given, want) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(want ?? ''));
  return a.length === b.length && b.length > 0 && timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b;
    try { b = req.body; } catch (e) { reject(e); return; }
    if (b !== undefined && b !== null) return resolve(typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf8') : JSON.stringify(b));
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > MAX_BODY) { reject(new Error('body too large')); req.destroy?.(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, text = '') {
  res.statusCode = status;
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(text);
}

/** `token`, `secret`, `username`, `net`, `request` (the node, read-guarded), `fetchImpl` (for sendMessage) and `rng`
 * are hooks for tests; by default they come from env. */
export function createHandler({
  token = process.env.TELEGRAM_BOT_TOKEN, secret = process.env.TELEGRAM_WEBHOOK_SECRET, username = process.env.TELEGRAM_BOT_USERNAME,
  net = networkFromEnv(), request, fetchImpl = (...a) => globalThis.fetch(...a), rng = Math.random,
} = {}) {
  let reader = null;
  const ctx = { net, rng, username, get reader() { return (reader ||= makeReader(net, { request })); } };
  return async function handler(req, res) {
    if (String(req.method || 'GET').toUpperCase() !== 'POST') return send(res, 405, 'POST only');
    if (!token || !secret) return send(res, 503, 'not configured');
    if (!sameSecret(req.headers?.['x-telegram-bot-api-secret-token'], secret)) return send(res, 401, 'unauthorized');
    let update;
    try { update = JSON.parse(await readBody(req)); } catch { return send(res, 400, 'bad update'); }
    const msg = update && update.message;
    // Only plain messages with text. Edits, channel posts, joins and the rest are acknowledged and left alone.
    if (!msg || typeof msg.text !== 'string' || !msg.chat || msg.from?.is_bot) return send(res, 200, 'ok');
    const text = await replyTo(msg.text.slice(0, 1000), ctx, { privateChat: msg.chat.type === 'private' });
    if (text) {
      try {
        await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: msg.chat.id,
            text: text.slice(0, 4000),
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
          }),
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        // Telegram did not take the reply. Answering 200 anyway stops it from retrying the update over and over.
      }
    }
    return send(res, 200, 'ok');
  };
}

export default createHandler();
