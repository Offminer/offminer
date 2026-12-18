// bots/telegram-setwebhook.mjs and bots/envfile.mjs with a stubbed Telegram (no network) and a temp env file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, statSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, options, promptHidden, DEFAULT_URL } from '../telegram-setwebhook.mjs';
import { parseEnv, readEnvFile, updateEnvFile, scrub } from '../envfile.mjs';

const TOKEN = '1234567890:AAFakeTokenForTestsOnly_abcdefghijklmn';
const SECRET = 'fake-secret_for-tests-0123456789';
const dir = () => mkdtempSync(join(tmpdir(), 'offminer-bots-'));

function envFile(text = `# Telegram\nTELEGRAM_WEBHOOK_SECRET=${SECRET}\n`, mode = 0o600) {
  const f = join(dir(), 'telegram.env');
  writeFileSync(f, text);
  chmodSync(f, mode);
  return f;
}

function fakeTelegram({ fail = {}, info = {} } = {}) {
  const calls = [];
  let hook = { url: '', pending_update_count: 0 };
  const fetchImpl = async (url, init) => {
    const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
    const body = JSON.parse(init.body);
    calls.push({ token: m[1], method: m[2], body });
    if (fail[m[2]]) return new Response(JSON.stringify({ ok: false, error_code: 401, description: fail[m[2]] }), { status: 401 });
    if (m[2] === 'getMe') return Response.json({ ok: true, result: { id: 42, is_bot: true, username: 'OffMinerTestBot' } });
    if (m[2] === 'setWebhook') { hook = { url: body.url, pending_update_count: 0, allowed_updates: body.allowed_updates, max_connections: 40, ip_address: '76.76.21.21' }; return Response.json({ ok: true, result: true, description: 'Webhook was set' }); }
    if (m[2] === 'getWebhookInfo') return Response.json({ ok: true, result: { ...hook, ...info } });
    return new Response('{}', { status: 404 });
  };
  return { calls, fetchImpl };
}

async function go(argv, tg, token = TOKEN) {
  const out = [];
  const err = [];
  const code = await run(argv, { fetchImpl: tg.fetchImpl, prompt: async () => token, out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out, err, all: [...out, ...err].join('\n') };
}

test('sets the webhook with the secret from the file, then prints getWebhookInfo; never the token or the secret', async () => {
  const tg = fakeTelegram();
  const r = await go(['--env', envFile()], tg);
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(tg.calls.map((c) => c.method), ['getMe', 'setWebhook', 'getWebhookInfo']);
  assert.ok(tg.calls.every((c) => c.token === TOKEN));
  assert.deepEqual(tg.calls[1].body, { url: DEFAULT_URL, secret_token: SECRET, allowed_updates: ['message'] });
  assert.deepEqual(r.out, [
    'bot: @OffMinerTestBot (id 42)',
    'setWebhook: https://offminer.com/api/telegram · ok',
    'url: https://offminer.com/api/telegram · as expected',
    'pending updates: 0',
    'allowed updates: message',
    'max connections: 40',
    'ip address: 76.76.21.21',
    'last error: none',
  ]);
  assert.ok(!r.all.includes(TOKEN) && !r.all.includes(TOKEN.split(':')[1]) && !r.all.includes(SECRET));
});

test('Telegram errors are shown without the token', async () => {
  const tg = fakeTelegram({ fail: { setWebhook: `Unauthorized for bot${TOKEN}` } });
  const r = await go(['--env', envFile()], tg);
  assert.equal(r.code, 1);
  assert.match(r.err.join('\n'), /setWebhook failed: 401 Unauthorized for bot<hidden>/);
  assert.ok(!r.all.includes(TOKEN));
  const down = await run(['--env', envFile()], { fetchImpl: async (u) => { throw new Error(`connect failed ${u}`); }, prompt: async () => TOKEN, out: () => {}, err: (s) => assert.ok(!s.includes(TOKEN), s) });
  assert.equal(down, 1);
});

test('a webhook that does not end up at the url is reported, with its last error', async () => {
  const tg = fakeTelegram({ info: { url: 'https://elsewhere.example/hook', last_error_date: 1_800_000_000, last_error_message: 'Wrong response from the webhook: 401 Unauthorized' } });
  const r = await go(['--env', envFile()], tg);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes('url: https://elsewhere.example/hook · expected https://offminer.com/api/telegram'));
  assert.ok(r.out.some((l) => /^last error: 2027-01-15T08:00:00\.000Z · Wrong response from the webhook: 401 Unauthorized$/.test(l)));
});

test('nothing is called without a usable secret and token', async () => {
  const tg = fakeTelegram();
  assert.equal((await go(['--env', join(dir(), 'missing.env')], tg)).code, 1);
  assert.equal((await go(['--env', envFile('OTHER=1\n')], tg)).code, 1);
  assert.equal((await go(['--env', envFile('TELEGRAM_WEBHOOK_SECRET=has spaces!\n')], tg)).code, 1);
  const bad = await go(['--env', envFile()], tg, 'not-a-token');
  assert.equal(bad.code, 1);
  assert.match(bad.err[0], /does not look like a bot token/);
  assert.equal(tg.calls.length, 0);
});

test('--info only reads; a file others can read gets a note', async () => {
  const tg = fakeTelegram();
  const r = await go(['--info'], tg);
  assert.equal(r.code, 0);
  assert.deepEqual(tg.calls.map((c) => c.method), ['getMe', 'getWebhookInfo']);
  const loose = await go(['--env', envFile(undefined, 0o644)], fakeTelegram());
  assert.match(loose.err[0], /can be read by other users on this machine; chmod 600 it/);
  assert.ok(!loose.all.includes(SECRET));
});

test('options', () => {
  assert.equal(options([]).url, DEFAULT_URL);
  assert.ok(options([]).env.endsWith(join('.config', 'offminer', 'telegram.env')));
  assert.throws(() => options(['--url', 'http://offminer.com/api/telegram']), /https/);
  assert.throws(() => options(['--nope']), /unknown option/);
});

test('the token prompt does not echo what is typed', async () => {
  // a terminal in raw mode: typed keys, a backspace, Enter
  const input = new PassThrough();
  input.isTTY = true;
  const modes = [];
  input.setRawMode = (on) => modes.push(on);
  const output = new PassThrough();
  let shown = '';
  output.on('data', (c) => { shown += c; });
  const p = promptHidden('Token: ', { input, output });
  input.write('12345:abcX');
  input.write('\u007f');
  input.write('\r');
  assert.equal(await p, '12345:abc');
  assert.equal(shown, 'Token: \n');
  assert.deepEqual(modes, [true, false]);
  // a pipe: the first line
  const pipe = new PassThrough();
  const q = promptHidden('Token: ', { input: pipe, output: new PassThrough() });
  pipe.end('999:zzz\nmore\n');
  assert.equal(await q, '999:zzz');
});

test('the script runs as a command (help only; no network)', () => {
  const here = fileURLToPath(new URL('..', import.meta.url));
  const r = spawnSync(process.execPath, [join(here, 'telegram-setwebhook.mjs'), '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--info only prints getWebhookInfo/);
});

test('env files: parsed, updated in place, left at 0600', () => {
  assert.deepEqual(parseEnv('# c\nA=1\nexport B="two words"\nC = \'x=y\'\nbad line\n'), { A: '1', B: 'two words', C: 'x=y' });
  const f = envFile('# keep me\nX_CLIENT_ID=abc\nX_REFRESH_TOKEN=old\n', 0o644);
  updateEnvFile(f, { X_REFRESH_TOKEN: 'new', X_USER_ID: '99' });
  assert.equal(readFileSync(f, 'utf8'), '# keep me\nX_CLIENT_ID=abc\nX_REFRESH_TOKEN=new\nX_USER_ID=99\n');
  assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(readEnvFile(f).values, { X_CLIENT_ID: 'abc', X_REFRESH_TOKEN: 'new', X_USER_ID: '99' });
  assert.throws(() => updateEnvFile(f, { A: 'x\ny' }), /line break/);
  assert.equal(scrub('a SECRET b SECRET', ['SECRET']), 'a <hidden> b <hidden>');
});
