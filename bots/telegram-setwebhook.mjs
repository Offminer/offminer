#!/usr/bin/env node
// Points the OffMiner Telegram bot at its webhook, once, after /api/telegram is live.
//
//   node bots/telegram-setwebhook.mjs
//
// 1. Asks for the bot token in your terminal; what you type is not shown.
// 2. Reads TELEGRAM_WEBHOOK_SECRET from ~/.config/offminer/telegram.env (or --env <file>).
// 3. Calls Telegram's setWebhook with url https://offminer.com/api/telegram, that secret as secret_token and
//    allowed_updates ["message"].
// 4. Calls getWebhookInfo and prints what Telegram reports.
// The token and the secret are never printed, logged or written. The token is used for these two calls and dropped.
//
// Options: --env <file>, --url <webhook url>, --info (only getWebhookInfo, nothing is changed), --help.
import { readEnvFile, scrub, CONFIG_DIR } from './envfile.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_URL = 'https://offminer.com/api/telegram';
export const DEFAULT_ENV = join(CONFIG_DIR, 'telegram.env');
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/;

const HELP = `node bots/telegram-setwebhook.mjs [--env <file>] [--url <url>] [--info]

Asks for the bot token (hidden), reads TELEGRAM_WEBHOOK_SECRET from ${DEFAULT_ENV},
calls setWebhook for ${DEFAULT_URL} and prints getWebhookInfo.
--info only prints getWebhookInfo. The token and the secret are never printed.`;

export function options(argv) {
  const o = { env: DEFAULT_ENV, url: DEFAULT_URL, info: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--env') o.env = val();
    else if (a === '--url') o.url = val();
    else if (a === '--info') o.info = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!/^https:\/\/[^/\s]+\/\S*$/.test(o.url)) throw new Error('--url must be an https URL (Telegram only calls https webhooks)');
  return o;
}

/// Reads one line from the terminal without echoing it. Without a terminal (a pipe), reads the first line of stdin.
export function promptHidden(question, { input = process.stdin, output = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    output.write(question);
    if (!input.isTTY) {
      let buf = '';
      const onData = (c) => {
        buf += c;
        const nl = buf.indexOf('\n');
        if (nl >= 0) { done(buf.slice(0, nl)); }
      };
      const onEnd = () => done(buf);
      const done = (v) => {
        input.off('data', onData); input.off('end', onEnd);
        input.pause?.();
        output.write('\n');
        resolve(v.replace(/\r$/, '').trim());
      };
      input.setEncoding?.('utf8');
      input.on('data', onData);
      input.on('end', onEnd);
      input.resume?.();
      return;
    }
    let buf = '';
    input.setRawMode(true);
    input.setEncoding('utf8');
    const finish = (err) => {
      input.setRawMode(false);
      input.off('data', onKey);
      input.pause();
      output.write('\n');
      if (err) reject(err); else resolve(buf.trim());
    };
    const onKey = (s) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else if (ch >= ' ') buf += ch;
      }
    };
    input.on('data', onKey);
    input.resume();
  });
}

/// Calls one Bot API method. Returns Telegram's JSON; never throws text that contains the token.
export async function botApi(fetchImpl, token, method, body) {
  let res;
  try {
    res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new Error(`could not reach Telegram for ${method}: ${scrub(e?.cause?.code || e?.message || e, [token])}`);
  }
  let json;
  try { json = await res.json(); } catch { json = null; }
  if (!json || json.ok !== true) {
    const why = json?.description ? `${json.error_code ?? res.status} ${json.description}` : `HTTP ${res.status}`;
    throw new Error(`${method} failed: ${scrub(why, [token])}`);
  }
  return json.result;
}

/// What getWebhookInfo reports, as lines. Only the documented fields; none of them holds the token or the secret.
export function describeInfo(info, expectedUrl) {
  const lines = [];
  lines.push(`url: ${info.url || '(none)'}${expectedUrl ? (info.url === expectedUrl ? ' · as expected' : ` · expected ${expectedUrl}`) : ''}`);
  lines.push(`pending updates: ${info.pending_update_count ?? 0}`);
  if (info.allowed_updates) lines.push(`allowed updates: ${info.allowed_updates.join(', ')}`);
  if (info.max_connections) lines.push(`max connections: ${info.max_connections}`);
  if (info.ip_address) lines.push(`ip address: ${info.ip_address}`);
  if (info.last_error_date) lines.push(`last error: ${new Date(info.last_error_date * 1000).toISOString()} · ${info.last_error_message || ''}`);
  else lines.push('last error: none');
  if (info.last_synchronization_error_date) lines.push(`last sync error: ${new Date(info.last_synchronization_error_date * 1000).toISOString()}`);
  return lines;
}

export async function run(argv, { fetchImpl = (...a) => globalThis.fetch(...a), prompt = promptHidden, out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  let o;
  try { o = options(argv); } catch (e) { err(`telegram-setwebhook: ${e.message}`); return 2; }
  if (o.help) { out(HELP); return 0; }
  let secret = null;
  if (!o.info) {
    let env;
    try { env = readEnvFile(o.env); } catch (e) { err(`telegram-setwebhook: ${e.message}. Put TELEGRAM_WEBHOOK_SECRET=... in it (chmod 600).`); return 1; }
    if (env.loose) err(`note: ${env.path} can be read by other users on this machine; chmod 600 it`);
    secret = env.values.TELEGRAM_WEBHOOK_SECRET;
    if (!secret) { err(`telegram-setwebhook: TELEGRAM_WEBHOOK_SECRET is not set in ${env.path}`); return 1; }
    if (!SECRET_RE.test(secret)) { err('telegram-setwebhook: TELEGRAM_WEBHOOK_SECRET must be 1 to 256 characters of A-Z, a-z, 0-9, _ and - (Telegram\'s rule)'); return 1; }
  }
  let token;
  try { token = await prompt('Bot token from @BotFather (not shown): '); } catch (e) { err(`telegram-setwebhook: ${e.message}`); return 1; }
  if (!TOKEN_RE.test(token || '')) { err('telegram-setwebhook: that does not look like a bot token (digits, a colon, then 30 or more letters, digits, _ or -)'); return 1; }
  const hide = (s) => scrub(s, [token, secret]);
  try {
    const me = await botApi(fetchImpl, token, 'getMe');
    out(`bot: @${me.username} (id ${me.id})`);
    if (!o.info) {
      await botApi(fetchImpl, token, 'setWebhook', { url: o.url, secret_token: secret, allowed_updates: ['message'] });
      out(`setWebhook: ${o.url} · ok`);
    }
    const info = await botApi(fetchImpl, token, 'getWebhookInfo');
    for (const l of describeInfo(info, o.info ? null : o.url)) out(hide(l));
    return !o.info && info.url !== o.url ? 1 : 0;
  } catch (e) {
    err(`telegram-setwebhook: ${hide(e.message)}`);
    return 1;
  } finally {
    token = null;
    secret = null;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
