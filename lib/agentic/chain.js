// Chain reads for the agentic tools: the open round, the last strike, the odds, a miner's rounds and what they can
// claim. Read-only by construction: every request goes through guardReads, which refuses any JSON-RPC method that is
// not a read, so nothing built on this can sign or send.
import { createPublicClient, custom, getAddress } from '../../web/assets/vendor/viem.js';
import { minerAbi } from '../../web/assets/js/abi.js';
import { STOCKS, TILE_COUNT } from './tiles.js';

export const READ_METHODS = new Set(['eth_call', 'eth_chainId', 'eth_blockNumber', 'eth_getBalance']);

/// Wraps a JSON-RPC request function so that only READ_METHODS pass.
export const guardReads = (request) => (args) => {
  if (!args || !READ_METHODS.has(args.method)) return Promise.reject(new Error(`refused: ${args && args.method} is not a read`));
  return request(args);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/// A JSON-RPC request function over HTTP POST, with two quiet retries on network errors, 429 and 5xx.
/// A node error (a revert, a bad call) is an answer and is thrown at once with its code and data.
export function httpRpc(url, { timeout = 9000, fetchImpl = globalThis.fetch } = {}) {
  let id = 0;
  return async ({ method, params }) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: params ?? [] });
    let last;
    for (const wait of [0, 400, 1200]) {
      if (wait) await sleep(wait);
      try {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(timeout) });
        if (r.status === 429 || r.status >= 500) { last = new Error(`the RPC answered HTTP ${r.status}`); continue; }
        if (!r.ok) throw Object.assign(new Error(`the RPC answered HTTP ${r.status}`), { final: true });
        const j = await r.json();
        if (j.error) throw Object.assign(new Error(j.error.message || 'RPC error'), { code: j.error.code, data: j.error.data, final: true });
        return j.result;
      } catch (e) {
        if (e.final) throw e;
        last = e;
      }
    }
    throw last || new Error('the RPC did not answer');
  };
}

/// A reader for one network: { net, client, read(fn, args), balance(addr) }. `request` replaces the HTTP transport
/// (tests, or a node handed in by a host); it is wrapped by guardReads either way.
export function makeReader(net, { request } = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(net.miner || '')) throw new Error(`no OffMiner address for ${net.name}`);
  const req = guardReads(request || httpRpc(net.rpc));
  const client = createPublicClient({ transport: custom({ request: req }, { retryCount: 0 }) });
  const read = (functionName, args = []) => client.readContract({ address: net.miner, abi: minerAbi, functionName, args });
  const balance = (address) => client.getBalance({ address });
  return { net, client, read, balance, request: req };
}

/// Runs fn over items, at most n at a time, keeping order.
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const k = next++;
      out[k] = await fn(items[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/**
 * The open round and the board, from state() and getRound(currentRoundId).
 * phase: 'open' (now < end), 'closing' (ended with ETH in it; the next deploy, claim or crank closes it and opens the
 * next), 'idle' (ended with nothing in it; the next deploy opens a fresh round and starts its clock).
 * landsIn: the round a deploy sent now goes into. secondsLeft: of the open round, 0 otherwise.
 */
export async function readBoard(reader) {
  const s = await reader.read('state');
  const [r, totals, tileMiners] = await reader.read('getRound', [s.currentRoundId]);
  const now = Number(s.timestamp);
  const end = Number(r.end);
  const phase = now < end ? 'open' : r.totalDeployed === 0n ? 'idle' : 'closing';
  return {
    chainId: reader.net.chainId,
    miner: reader.net.miner,
    roundId: s.currentRoundId,
    start: Number(r.start),
    end,
    now,
    phase,
    secondsLeft: phase === 'open' ? end - now : 0,
    landsIn: phase === 'open' ? s.currentRoundId : s.currentRoundId + 1n,
    roundDuration: Number(s.roundDuration),
    minDeploy: s.minDeploy,
    paused: s.paused,
    totals: [...totals],
    tileMiners: tileMiners.map(Number),
    miners: Number(r.miners),
    totalDeployed: r.totalDeployed,
    emission: s.emission,
    motherlodePool: s.motherlodePool,
    rolloverPot: s.rolloverPot,
    settleCursor: s.settleCursor,
    minedRounds: s.minedRounds,
    feeBps: Number(s.feeBps),
    vaultFeeShareBps: Number(s.vaultFeeShareBps),
  };
}

/// The newest settled round that had miners, looking back at most `depth` rounds from the settle cursor; null if none.
export async function lastStrike(reader, settleCursor, { depth = 40 } = {}) {
  const top = Number(settleCursor) - 1;
  for (let hi = top; hi >= 1 && top - hi < depth; hi -= 8) {
    const ids = [];
    for (let id = hi; id > hi - 8 && id >= 1 && top - id < depth; id--) ids.push(id);
    const rounds = await pool(ids, 8, async (id) => (await reader.read('getRound', [BigInt(id)]))[0]);
    const k = rounds.findIndex((r) => r.settled && r.totalDeployed > 0n);
    if (k >= 0) return strikeView(ids[k], rounds[k]);
  }
  return null;
}

export function strikeView(id, r) {
  const st = STOCKS[r.winningTile];
  return {
    roundId: BigInt(id),
    tile: Number(r.winningTile),
    ticker: st.t,
    name: st.n,
    totalDeployed: r.totalDeployed,
    winningDeployed: r.winningDeployed,
    rolledOver: r.winningDeployed === 0n,
    pot: r.pot,
    reward: r.reward,
    motherlodeReward: r.motherlodeReward,
    luckyStrike: r.luckyStrike,
    luckyWinner: r.luckyStrike ? r.luckyWinner : null,
    motherlode: r.motherlode,
  };
}

/// The contract's constants and the live parameters that set the odds and the split.
export async function readOdds(reader) {
  const names = ['TILES', 'LUCKY_ODDS', 'MOTHERLODE_ODDS', 'WINNERS_BPS', 'MOTHERLODE_BPS', 'BPS', 'INITIAL_REWARD', 'HALVING_INTERVAL', 'MAX_FEE_BPS'];
  const [vals, s] = await Promise.all([pool(names, 5, (n) => reader.read(n)), reader.read('state')]);
  const c = Object.fromEntries(names.map((n, k) => [n, vals[k]]));
  return { ...c, state: s };
}

/**
 * Which of `ids` hold something to claim for `miner`, using pending(): a set of rounds whose pending total is zero
 * holds nothing (lost, unsettled or already claimed), so only sets with something in them are split further.
 * Returns [{ id, eth, offm }] in the order of ids.
 */
export async function findClaimable(reader, miner, ids) {
  const out = [];
  const split = async (part) => {
    if (!part.length) return;
    const [eth, offm] = await reader.read('pending', [miner, part]);
    if (eth === 0n && offm === 0n) return;
    if (part.length === 1) return void out.push({ id: part[0], eth, offm });
    const mid = part.length >> 1;
    await Promise.all([split(part.slice(0, mid)), split(part.slice(mid))]);
  };
  for (let k = 0; k < ids.length; k += 50) await split(ids.slice(k, k + 50));
  const order = new Map(ids.map((id, k) => [String(id), k]));
  return out.sort((a, b) => order.get(String(a.id)) - order.get(String(b.id)));
}

/**
 * A miner's rounds: how many, the newest `limit` ids (newest first), the ones with something to claim and the totals
 * pending() reports for them, and the newest `recent` rounds in detail (tiles, stake, the strike, the result).
 */
export async function readMiner(reader, address, { limit = 100, recent = 8 } = {}) {
  const miner = getAddress(address);
  const count = await reader.read('userRoundCount', [miner]);
  const ids = count ? await reader.read('getUserRounds', [miner, 0n, BigInt(limit)]) : [];
  const claimable = await findClaimable(reader, miner, [...ids]);
  const eth = claimable.reduce((a, c) => a + c.eth, 0n);
  const offm = claimable.reduce((a, c) => a + c.offm, 0n);
  const detail = await pool([...ids].slice(0, recent), 6, async (id) => {
    const [[r], stakes] = await Promise.all([reader.read('getRound', [id]), reader.read('getStakes', [id, miner])]);
    const tiles = stakes.map((v, i) => (v > 0n ? i : -1)).filter((i) => i >= 0);
    const put = stakes.reduce((a, b) => a + b, 0n);
    const out = { roundId: id, tiles, put, settled: r.settled, status: r.settled ? 'settled' : r.targetBlock > 0n ? 'deciding' : 'in play' };
    if (r.settled && r.totalDeployed > 0n) {
      out.struck = STOCKS[r.winningTile].t;
      out.won = stakes[r.winningTile] > 0n;
    }
    return out;
  });
  return { miner, rounds: count, scanned: ids.length, claimable, eth, offm, recent: detail };
}

export { TILE_COUNT };
