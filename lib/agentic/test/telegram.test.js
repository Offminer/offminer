// The Telegram webhook (api/telegram.js), called in-process with Telegram-shaped updates. sendMessage is a stubbed
// fetch that records what the bot would have sent; the chain is lib/agentic's fake chain (needs viem from npm install).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, readCommand, HELP } from '../../../api/telegram.js';
import { network } from '../index.js';
import { call } from './harness.js';
import { fakeChain } from './fake-chain.js';

const net = network('robinhood');
const TOKEN = '123456789:TEST-token_for-the-harness-only-000000';
const SECRET = 'harness-secret_0123456789';
const WALLET = '0x00000000000000000000000000000000000000aa';
const E = (s) => BigInt(Math.round(Number(s) * 1e6)) * 10n ** 12n;

let updateId = 1;
const update = (text, { chat = { id: 4242, type: 'private' }, from = { id: 7, is_bot: false, first_name: 'Ann' } } = {}) => ({
  update_id: updateId++,
  message: { message_id: 55, date: 1_800_000_000, chat, from, text },
});

async function bot(over = {}, opts = {}) {
  const g = await fakeChain(over);
  if (!g) return null;
  const totals = Array(30).fill(0n);
  totals[0] = E('0.002'); totals[12] = E('0.001');
  const miners = Array(30).fill(0);
  miners[0] = 2; miners[12] = 1;
  g.setRound(812, { start: 1_000_000n, end: 1_000_060n, miners: 3, totalDeployed: E('0.003') }, totals, miners);
  g.setRound(811, { settled: true, winningTile: 2, totalDeployed: E('0.004'), winningDeployed: E('0.002'), pot: E('0.0036'), reward: 35n * 10n ** 18n, luckyStrike: true, miners: 2 });
  g.setRound(809, { settled: true, winningTile: 6, totalDeployed: E('0.001'), winningDeployed: E('0.001'), pot: E('0.0009'), reward: 35n * 10n ** 18n, miners: 1 });
  g.setStakes(811, WALLET, Array(30).fill(0n).map((v, i) => (i === 2 ? E('0.001') : 0n)));
  g.setStakes(809, WALLET, Array(30).fill(0n).map((v, i) => (i === 6 ? E('0.001') : 0n)));
  g.addUserRound(WALLET, 809);
  g.addUserRound(WALLET, 811);
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
  };
  const handler = createHandler({ token: TOKEN, secret: SECRET, net, request: g.request, fetchImpl, rng: () => 0.5, ...opts });
  const say = async (text, o) => {
    const before = sent.length;
    const r = await call(handler, { body: update(text, o), headers: { 'x-telegram-bot-api-secret-token': SECRET } });
    assert.equal(r.status, 200);
    return sent.length > before ? sent[sent.length - 1].body : null;
  };
  return { g, sent, handler, say };
}

test('commands are read the way Telegram sends them', () => {
  assert.deepEqual(readCommand('/mine AAPL HOOD 0.0001'), { cmd: 'mine', to: null, args: 'AAPL HOOD 0.0001' });
  assert.deepEqual(readCommand('/mine@OffMinerBot least 5 0.0001'), { cmd: 'mine', to: 'OffMinerBot', args: 'least 5 0.0001' });
  assert.deepEqual(readCommand('/round'), { cmd: 'round', to: null, args: '' });
  assert.equal(readCommand('hello'), null);
});

test('the secret header is required; nothing is read or sent without it', async (t) => {
  const b = await bot();
  if (!b) return t.skip('viem is not installed');
  for (const headers of [{}, { 'x-telegram-bot-api-secret-token': 'wrong' }, { 'x-telegram-bot-api-secret-token': `${SECRET}x` }]) {
    const r = await call(b.handler, { body: update('/round'), headers });
    assert.equal(r.status, 401);
  }
  assert.equal(b.sent.length, 0);
  assert.equal(b.g.calls.length, 0);
  assert.equal((await call(b.handler, { method: 'GET' })).status, 405);
  const unset = createHandler({ token: TOKEN, secret: '', net, request: b.g.request, fetchImpl: async () => { throw new Error('no'); } });
  assert.equal((await call(unset, { body: update('/round'), headers: { 'x-telegram-bot-api-secret-token': '' } })).status, 503);
  const bad = await call(b.handler, { body: '{nope', headers: { 'x-telegram-bot-api-secret-token': SECRET } });
  assert.equal(bad.status, 400);
});

test('/mine AAPL HOOD 0.0001 answers with what it deploys and the signing link', async (t) => {
  const b = await bot();
  if (!b) return t.skip('viem is not installed');
  const m = await b.say('/mine AAPL HOOD 0.0001');
  assert.equal(b.sent.at(-1).url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(m.chat_id, 4242);
  assert.equal(m.parse_mode, 'HTML');
  assert.equal(m.reply_parameters.message_id, 55);
  assert.equal(m.text, 'AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: <a href="https://offminer.com/mine?tiles=AAPL,HOOD&amp;eth=0.0001">offminer.com/mine?tiles=AAPL,HOOD&amp;eth=0.0001</a>');
  // as Telegram shows it, with the HTML read
  assert.equal(m.text.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'), 'AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: offminer.com/mine?tiles=AAPL,HOOD&eth=0.0001');
});

test('/mine with random and least, and the errors', async (t) => {
  const b = await bot();
  if (!b) return t.skip('viem is not installed');
  const least = await b.say('/mine least 28 0.0001');
  assert.ok(!/\bAAPL\b|\bHOOD\b/.test(least.text.split(' · ')[0]), least.text); // the two busy tiles are left out
  assert.match(least.text, /· 0\.0028 ETH · Sign it in your wallet: /);
  const rnd = await b.say('/mine@AnyBot 3 random 0.001');
  assert.equal(rnd.text.split(' · ')[0].split(' + ').length, 3);
  assert.match((await b.say('/mine NVDA FOO 0.0001')).text, /Not on the board: FOO/);
  assert.match((await b.say('/mine NVDA 0.00001')).text, /below the minimum of 0\.0001 ETH a tile/);
  assert.ok(!/href/.test((await b.say('/mine NVDA 0.00001')).text));
  assert.match((await b.say('/mine')).text, /Say which tiles/);
  assert.match((await b.say('/mine <b>x</b> 0.1')).text, /Not on the board: &lt;b&gt;x&lt;\/b&gt;/);
});

test('/mine when the round has ended or mining is paused', async (t) => {
  const late = await bot({ now: 1_000_075n });
  if (!late) return t.skip('viem is not installed');
  const m = await late.say('/mine NVDA 0.0001');
  // one line: the round at signing time is what counts, and /mine shows it live
  assert.equal(m.text, 'NVDA · 0.0001 ETH · Sign it in your wallet: <a href="https://offminer.com/mine?tiles=NVDA&amp;eth=0.0001">offminer.com/mine?tiles=NVDA&amp;eth=0.0001</a>');
  assert.match((await late.say('/round')).text, /^<b>Round 812<\/b>\nRound 812 has ended and is waiting to be closed; a deploy now closes it and lands in round 813\.\n/);
  const paused = await bot({ paused: true });
  assert.equal((await paused.say('/mine NVDA 0.0001')).text, 'Mining is paused: deploy() would revert with Paused.');
  assert.match((await paused.say('/round')).text, /^<b>Round 812<\/b>\nMining is paused/);
});

test('/round, /odds, /help', async (t) => {
  const b = await bot();
  if (!b) return t.skip('viem is not installed');
  const r = (await b.say('/round')).text;
  assert.match(r, /^<b>Round 812<\/b> · open · 40 s left\n3 miners · 0\.003 ETH deployed · most on AAPL 0\.002, HOOD 0\.001\nMinimum 0\.0001 ETH a tile\nLast strike: Round 811: NVDA struck\. 0\.0036 ETH and 35 OFFM to its miners\. Lucky Strike\.\n<a href="https:\/\/offminer\.com\/mine">offminer\.com\/mine<\/a>$/);
  const o = (await b.say('/odds')).text;
  assert.match(o, /One tile in 30 strikes each round/);
  assert.match(o, /the 10% fee/);
  assert.match(o, /Lucky Strike: 1 paying round in 4/);
  assert.match(o, /Mother Lode: 1 paying round in 625; the pool \(380 OFFM now\)/);
  assert.match(o, /not a forecast/);
  assert.equal((await b.say('/help')).text, HELP);
  assert.equal((await b.say('/start')).text, HELP);
});

test('/claim lists the rounds with something to claim and links the claim panel', async (t) => {
  const b = await bot();
  if (!b) return t.skip('viem is not installed');
  const c = (await b.say(`/claim ${WALLET}`)).text;
  // 811 was a Lucky Strike won by another miner: its OFFM is not this wallet's, its ETH share is
  assert.equal(c, '2 rounds to claim for 0x0000…00AA: 811, 809\n0.0027 ETH + 35 OFFM\nClaim on <a href="https://offminer.com/mine#claim">offminer.com/mine#claim</a> with that wallet connected.');
  const none = (await b.say('/claim 0x00000000000000000000000000000000000000bb')).text;
  assert.match(none, /^Nothing to claim for 0x0000…00bb in its newest 0 rounds \(0 played\)\./);
  assert.equal((await b.say('/claim bob')).text, 'Give a wallet address: /claim 0xYourWallet');
});

test('groups: only commands, and only those for this bot when its username is set', async (t) => {
  const b = await bot({}, { username: 'OffMinerBot' });
  if (!b) return t.skip('viem is not installed');
  const group = { chat: { id: -100, type: 'supergroup' } };
  assert.equal(await b.say('gm everyone', group), null);
  assert.equal(await b.say('/round@SomeOtherBot', group), null);
  assert.match((await b.say('/round@OffMinerBot', group)).text, /Round 812/);
  assert.equal(await b.say('/unknown', group), null);
  // in a private chat, plain text gets the help, and "mine ..." works without the slash
  assert.equal((await b.say('hello')).text, HELP);
  assert.match((await b.say('mine NVDA 0.0001')).text, /^NVDA · 0\.0001 ETH · Sign it in your wallet/);
  // other bots are never answered
  assert.equal(await b.say('/round', { from: { id: 9, is_bot: true } }), null);
});

test('a chain failure gets a short reply; a failed sendMessage still answers Telegram 200', async (t) => {
  const g = await fakeChain();
  if (!g) return t.skip('viem is not installed');
  const sent = [];
  const h = createHandler({ token: TOKEN, secret: SECRET, net, request: async () => { throw new Error('down'); }, fetchImpl: async (u, i) => { sent.push(JSON.parse(i.body)); throw new Error('telegram down'); } });
  const r = await call(h, { body: update('/round'), headers: { 'x-telegram-bot-api-secret-token': SECRET } });
  assert.equal(r.status, 200);
  assert.equal(sent[0].text, 'Could not read Robinhood Chain right now. Try again in a few seconds.');
  await call(h, { body: update('/mine NVDA 0.0001'), headers: { 'x-telegram-bot-api-secret-token': SECRET } });
  assert.equal(sent[1].text, 'Could not read the board right now. Try again in a few seconds.');
});

test('updates without text are acknowledged and left alone', async (t) => {
  const b = await bot();
  if (!b) return t.skip('viem is not installed');
  for (const body of [{ update_id: 1, edited_message: { text: '/round', chat: { id: 1, type: 'private' } } }, { update_id: 2, message: { message_id: 1, chat: { id: 1, type: 'private' }, photo: [] } }, { update_id: 3 }]) {
    const r = await call(b.handler, { body, headers: { 'x-telegram-bot-api-secret-token': SECRET } });
    assert.equal(r.status, 200);
  }
  assert.equal(b.sent.length, 0);
});
