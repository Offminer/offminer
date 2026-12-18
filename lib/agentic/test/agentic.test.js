// node --test lib/agentic/test/
// Offline unit tests. The anvil block at the end runs only with OFFMINER_ANVIL=1 and a local deployment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCommand, CommandError, findCommand, tileMask, tilesOfMask, tileOf, TICKERS,
  encodeDeploy, encodeClaim, decodeCall, buildDeployTx, buildClaimTx, SELECTOR, MAX_AMOUNT_PER_TILE,
  pickTiles, planDeploy, planClaim, planCommand, normEth, claimLink, network, guardReads, findClaimable,
  readMineLink, mineLink, deployLine, xReply, xLength, X_MAX, bare, makeReader, readBoard, readMiner, lastStrike,
} from '../index.js';

const net = network('robinhood');
const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const board = (over = {}) => ({
  chainId: 4663, miner: net.miner, roundId: 812n, start: 1000, end: 1060, now: 1020, phase: 'open', secondsLeft: 40,
  landsIn: 812n, roundDuration: 60, minDeploy: 100000000000000n, paused: false,
  totals: Array(30).fill(0n), tileMiners: Array(30).fill(0), miners: 0, totalDeployed: 0n, ...over,
});

// ---------------------------------------------------------------- commands

test('parses the three command forms', () => {
  assert.deepEqual(parseCommand('mine NVDA TSLA 0.0001'), { strategy: 'fixed', tiles: [2, 6], ethPerTile: '0.0001' });
  assert.deepEqual(parseCommand('mine 3 random 0.0001'), { strategy: 'random', count: 3, ethPerTile: '0.0001' });
  assert.deepEqual(parseCommand('mine least 5 0.0001'), { strategy: 'least-crowded', count: 5, ethPerTile: '0.0001' });
  assert.deepEqual(parseCommand('mine random 3 0.0001'), { strategy: 'random', count: 3, ethPerTile: '0.0001' });
  assert.deepEqual(parseCommand('mine least crowded 4 0.0002'), { strategy: 'least-crowded', count: 4, ethPerTile: '0.0002' });
});

test('reads tickers in any case, cashtags, commas, repeats, eth suffixes and chat prefixes', () => {
  assert.deepEqual(parseCommand('mine nvda, $TSLA nvda 0.0001 ETH').tiles, [2, 6]);
  assert.equal(parseCommand('mine AAPL 0.0001eth').ethPerTile, '0.0001');
  assert.equal(parseCommand('mine AAPL 0.0001.').ethPerTile, '0.0001');
  assert.deepEqual(parseCommand('/mine AAPL HOOD 0.0001').tiles, [0, 12]);
  assert.deepEqual(parseCommand('/mine@OffMinerBot AAPL HOOD 0.0001').tiles, [0, 12]);
  assert.deepEqual(parseCommand('@offminerdotcom mine NVDA TSLA 0.0001').tiles, [2, 6]);
  assert.deepEqual(parseCommand('gm\n@offminerdotcom mine V MA 0.001').tiles, [15, 16]);
  assert.equal(findCommand('nothing to see'), null);
});

test('refuses what is not a command, rather than guessing', () => {
  const bad = [
    'nvda 0.0001', 'mine', 'mine NVDA', 'mine 0.0001', 'mine NVDA abc', 'mine NVDA FOO 0.0001', 'mine NVDA 0.0001 TSLA',
    'mine 3 0.0001', 'mine 31 random 0.0001', 'mine 0 random 0.0001', 'mine random 0.0001', 'mine 3 random least 0.0001',
    'mine NVDA -1', 'mine NVDA 0', 'mine NVDA 1e-4', 'mine NVDA 0,0001', 'mine NVDA 0.0000000000000000001', 'this is mine',
  ];
  for (const t of bad) assert.throws(() => parseCommand(t), CommandError, t);
  assert.throws(() => parseCommand('mine NVDA FOO BAR 0.0001'), /Not on the board: FOO, BAR/);
});

// ---------------------------------------------------------------- tiles and calldata

test('tile masks', () => {
  assert.equal(tileMask([0]), 1n);
  assert.equal(tileMask([2, 6]), (1n << 2n) | (1n << 6n));
  assert.equal(tileMask([...Array(30).keys()]), (1n << 30n) - 1n);
  assert.deepEqual(tilesOfMask(tileMask([29, 0, 12])), [0, 12, 29]);
  assert.throws(() => tileMask([30]));
  assert.throws(() => tileMask([-1]));
  assert.equal(TICKERS.length, 30);
  assert.equal(tileOf('hood'), 12);
  assert.equal(tileOf('$BA'), 29);
  assert.equal(tileOf('OFFM'), -1);
});

test('deploy and claim calldata round-trip and are exact', () => {
  const d = encodeDeploy(5n, 100000000000000n);
  assert.equal(d.length, 2 + 8 + 128);
  assert.deepEqual(decodeCall(d), { fn: 'deploy', mask: 5n, amountPerTile: 100000000000000n });
  assert.deepEqual(decodeCall(encodeClaim([3n, 7n, 812n])), { fn: 'claim', ids: [3n, 7n, 812n] });
  assert.deepEqual(decodeCall(SELECTOR.crank), { fn: 'crank' });
  assert.throws(() => decodeCall(d + '00'));
  assert.throws(() => decodeCall(encodeClaim([1n]) + '00'.repeat(32)));
  assert.throws(() => decodeCall('0xa9059cbb' + '00'.repeat(64)), /not deploy, claim or crank/);
  assert.throws(() => decodeCall('0x5e79bb6'));
});

test('calldata matches viem encodeFunctionData on the contract ABI (when viem is installed)', async (t) => {
  let viem;
  try { viem = await import('viem'); } catch { return t.skip('viem is not installed (npm install for this check)'); }
  const { minerAbi } = await import('../../../web/assets/js/abi.js');
  const mask = tileMask([0, 12, 29]);
  assert.equal(encodeDeploy(mask, 123456789n), viem.encodeFunctionData({ abi: minerAbi, functionName: 'deploy', args: [mask, 123456789n] }));
  assert.equal(encodeClaim([1n, 2n, 900n]), viem.encodeFunctionData({ abi: minerAbi, functionName: 'claim', args: [[1n, 2n, 900n]] }));
  assert.equal(encodeClaim([]), viem.encodeFunctionData({ abi: minerAbi, functionName: 'claim', args: [[]] }));
  assert.equal(SELECTOR.crank, viem.encodeFunctionData({ abi: minerAbi, functionName: 'crank' }));
});

test('deploy tx value is tiles x amount; claim tx carries no value', () => {
  const tx = buildDeployTx({ miner: net.miner, chainId: 4663, tiles: [2, 6], amountPerTile: 100000000000000n });
  assert.equal(tx.value, '200000000000000');
  assert.equal(tx.chainId, 4663);
  assert.equal(tx.to, net.miner);
  assert.deepEqual(decodeCall(tx.data), { fn: 'deploy', mask: tileMask([2, 6]), amountPerTile: 100000000000000n });
  assert.throws(() => buildDeployTx({ miner: net.miner, chainId: 4663, tiles: [2, 2], amountPerTile: 1n }), /twice/);
  assert.throws(() => buildDeployTx({ miner: net.miner, chainId: 4663, tiles: [2], amountPerTile: MAX_AMOUNT_PER_TILE + 1n }));
  const c = buildClaimTx({ miner: net.miner, chainId: 4663, ids: [5, 9] });
  assert.equal(c.value, '0');
  assert.deepEqual(decodeCall(c.data).ids, [5n, 9n]);
});

// ---------------------------------------------------------------- links

test('signing links are built and read by the same rules', () => {
  const link = mineLink([2, 6], '0.0001');
  assert.equal(link, 'https://offminer.com/mine?tiles=NVDA,TSLA&eth=0.0001');
  const back = readMineLink(new URL(link).search);
  assert.deepEqual(back, { tiles: [2, 6], eth: '0.0001', unknown: [], badEth: null });
  assert.equal(mineLink([0], '0.001', { site: 'http://127.0.0.1:5180', net: 'local' }), 'http://127.0.0.1:5180/mine?net=local&tiles=AAPL&eth=0.001');
  assert.deepEqual(readMineLink('?tiles=nvda,FOO,nvda,$tsla&eth=abc'), { tiles: [2, 6], eth: null, unknown: ['FOO'], badEth: 'abc' });
  assert.deepEqual(readMineLink('?tiles=AAPL+HOOD'), { tiles: [0, 12], eth: null, unknown: [], badEth: null });
  assert.deepEqual(readMineLink('?eth=0.00001'), { tiles: null, eth: '0.00001', unknown: [], badEth: null });
  assert.deepEqual(readMineLink(''), { tiles: null, eth: null, unknown: [], badEth: null });
  assert.throws(() => mineLink([], '0.1'));
  assert.throws(() => mineLink([1], '-1'));
});

test('reply lines match the agreed wording', () => {
  const p = planDeploy({ board: board(), net, tiles: [0, 12], ethPerTile: '0.0001' });
  assert.equal(deployLine(p), 'AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: offminer.com/mine?tiles=AAPL,HOOD&eth=0.0001');
  const q = planDeploy({ board: board(), net, tiles: [2, 6], ethPerTile: '0.0001' });
  assert.equal(xReply(q), 'NVDA + TSLA, 0.0001 ETH each. Sign it in your wallet: offminer.com/mine?tiles=NVDA,TSLA&eth=0.0001');
  // all 30 tickers fit in one post, even with an 18-decimal amount (X counts the link as 23 characters)
  for (const per of ['0.0001', '0.000100000000000001']) {
    const all = planDeploy({ board: board({ minDeploy: 1n }), net, tiles: [...Array(30).keys()], ethPerTile: per });
    const r = xReply(all);
    assert.ok(xLength(r, all.link) <= X_MAX, r);
    assert.ok(r.startsWith('AAPL + MSFT + NVDA'), r);
  }
  // past 280, the tickers give way to a count
  const big = { tickers: Array(40).fill('GOOGL'), ethPerTile: '0.0001', link: 'https://offminer.com/mine?tiles=GOOGL&eth=0.0001' };
  assert.equal(xReply(big), '40 stocks, 0.0001 ETH each. Sign it in your wallet: offminer.com/mine?tiles=GOOGL&eth=0.0001');
  assert.equal(bare('https://offminer.com/mine#claim'), 'offminer.com/mine#claim');
});

// ---------------------------------------------------------------- picking and planning

test('random picks k distinct tiles', () => {
  const t = pickTiles({ strategy: 'random', count: 5 }, board(), seeded(7));
  assert.equal(t.length, 5);
  assert.equal(new Set(t).size, 5);
  assert.ok(t.every((i) => i >= 0 && i < 30));
  assert.throws(() => pickTiles({ strategy: 'random', count: 0 }, board()));
});

test('least-crowded picks the tiles with the least ETH, then the fewest miners', () => {
  const totals = Array(30).fill(10n);
  totals[4] = 0n; totals[9] = 1n; totals[20] = 2n; totals[21] = 2n;
  const tileMiners = Array(30).fill(3);
  tileMiners[20] = 2; tileMiners[21] = 1;
  const b = board({ totals, tileMiners });
  assert.deepEqual(pickTiles({ strategy: 'least-crowded', count: 4 }, b, seeded(3)), [4, 9, 21, 20]);
  // after the round ends, the deploy lands in a new round: every tile is empty, the pick is random
  const ended = pickTiles({ strategy: 'least-crowded', count: 4 }, { ...b, phase: 'closing' }, seeded(3));
  assert.equal(new Set(ended).size, 4);
});

test('planDeploy: the checks the contract applies', () => {
  const ok = planDeploy({ board: board(), net, tiles: [2, 6], ethPerTile: '0.00010', balance: 10n ** 18n });
  assert.equal(ok.ok, true);
  assert.equal(ok.ethPerTile, '0.0001');
  assert.equal(ok.total, '0.0002');
  assert.equal(ok.tx.value, '200000000000000');
  assert.equal(ok.link, 'https://offminer.com/mine?tiles=NVDA,TSLA&eth=0.0001');
  assert.deepEqual(ok.checks.map((c) => [c.name, c.ok]), [['minDeploy', true], ['round', true], ['value', true], ['balance', true]]);
  assert.deepEqual(ok.warnings, []);

  const low = planDeploy({ board: board(), net, tiles: [2], ethPerTile: '0.00001' });
  assert.equal(low.ok, false);
  assert.equal(low.tx, null);
  assert.match(low.problems[0], /below the minimum of 0.0001/);

  const paused = planDeploy({ board: board({ paused: true }), net, tiles: [2], ethPerTile: '0.0001' });
  assert.equal(paused.ok, false);
  assert.match(paused.problems.join(' '), /paused/);

  const ended = planDeploy({ board: board({ phase: 'closing', secondsLeft: 0, landsIn: 813n, totalDeployed: 5n }), net, tiles: [2], ethPerTile: '0.0001' });
  assert.equal(ended.ok, true);
  assert.match(ended.warnings[0], /lands in round 813/);

  const soon = planDeploy({ board: board({ secondsLeft: 3 }), net, tiles: [2], ethPerTile: '0.0001' });
  assert.match(soon.warnings[0], /closes in 3 s/);

  const poor = planDeploy({ board: board(), net, tiles: [2, 6], ethPerTile: '0.0001', balance: 200000000000000n });
  assert.equal(poor.ok, true);
  assert.match(poor.warnings[0], /not enough/);

  assert.equal(planDeploy({ board: board(), net, tiles: [], ethPerTile: '0.0001' }).ok, false);
  assert.equal(planDeploy({ board: board(), net, tiles: [2], ethPerTile: 'abc' }).ok, false);
  assert.throws(() => normEth('1e-4'));
});

test('planCommand resolves a command against the board', () => {
  const p = planCommand({ text: 'mine least 2 0.0001', board: board({ totals: Array(30).fill(1n).map((v, i) => (i === 7 || i === 8 ? 0n : v)) }), net });
  assert.deepEqual([...p.tiles].sort((a, b) => a - b), [7, 8]);
  assert.equal(p.command.strategy, 'least-crowded');
  assert.throws(() => planCommand({ text: 'mine FOO 0.1', board: board(), net }), CommandError);
});

test('planClaim claims the rounds with something in them, oldest first', () => {
  const info = { claimable: [{ id: 9n, eth: 3n, offm: 5n }, { id: 4n, eth: 1n, offm: 0n }] };
  const p = planClaim({ minerInfo: info, net });
  assert.deepEqual(p.rounds, [4n, 9n]);
  assert.deepEqual(decodeCall(p.tx.data).ids, [4n, 9n]);
  assert.equal(p.link, 'https://offminer.com/mine#claim');
  assert.equal(claimLink(network('local')), 'http://127.0.0.1:5180/mine?net=local#claim');
  const none = planClaim({ minerInfo: { claimable: [] }, net });
  assert.equal(none.ok, false);
  assert.equal(none.tx, null);
});

// ---------------------------------------------------------------- reads

test('the read guard refuses anything that is not a read', async () => {
  const seen = [];
  const req = guardReads(async (a) => (seen.push(a.method), '0x1'));
  assert.equal(await req({ method: 'eth_chainId' }), '0x1');
  for (const m of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'personal_sign', 'anvil_setBalance', 'eth_accounts']) {
    await assert.rejects(req({ method: m, params: [] }), /not a read/);
  }
  assert.deepEqual(seen, ['eth_chainId']);
});

test('findClaimable narrows pending() down to the rounds with something in them', async () => {
  const pay = new Map([[3n, [5n, 7n]], [17n, [2n, 0n]], [40n, [0n, 1n]]]);
  let calls = 0;
  const reader = {
    read: async (fn, [, ids]) => {
      assert.equal(fn, 'pending');
      calls++;
      let e = 0n, o = 0n;
      for (const id of ids) { const p = pay.get(id); if (p) { e += p[0]; o += p[1]; } }
      return [e, o, 0n];
    },
  };
  const ids = Array.from({ length: 64 }, (_, k) => BigInt(64 - k)); // newest first, as getUserRounds returns
  const got = await findClaimable(reader, '0x0000000000000000000000000000000000000001', ids);
  assert.deepEqual(got.map((c) => c.id), [40n, 17n, 3n]);
  assert.deepEqual(got.find((c) => c.id === 3n), { id: 3n, eth: 5n, offm: 7n });
  assert.ok(calls < 64, `${calls} calls`);
});

// ---------------------------------------------------------------- local anvil (OFFMINER_ANVIL=1)

test('reads and plans against the local anvil deployment', { skip: process.env.OFFMINER_ANVIL !== '1' && 'set OFFMINER_ANVIL=1 with anvil and tools/deploy-local.sh' }, async () => {
  const local = network('local');
  const reader = makeReader(local);
  const b = await readBoard(reader);
  assert.ok(b.roundId > 0n);
  assert.ok(['open', 'closing', 'idle'].includes(b.phase));
  assert.equal(b.totals.length, 30);
  await lastStrike(reader, b.settleCursor);
  const p = planDeploy({ board: b, net: local, tiles: [2, 6], ethPerTile: '0.0001' });
  assert.equal(p.ok, true);
  // eth_call of the unsigned transaction from an anvil test account: the contract accepts the calldata and value
  const from = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  await reader.client.call({ account: from, to: p.tx.to, data: p.tx.data, value: BigInt(p.tx.value) });
  // and refuses a value that does not match
  await assert.rejects(reader.client.call({ account: from, to: p.tx.to, data: p.tx.data, value: BigInt(p.tx.value) - 1n }));
  const m = await readMiner(reader, from, { limit: 20 });
  assert.equal(typeof m.rounds, 'bigint');
  if (m.claimable.length) await reader.client.call({ account: from, ...planClaim({ minerInfo: m, net: local }).tx, value: 0n });
});
