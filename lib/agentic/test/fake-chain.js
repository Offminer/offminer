// An in-memory stand-in for a node serving OffMiner, for offline tests. It answers eth_call by decoding the call
// with viem (a devDependency) against the contract ABI and encoding the answer from a small game state.
// Returns null when viem is not installed, so tests can skip.
import { minerAbi } from '../../../web/assets/js/abi.js';

export async function fakeChain(over = {}) {
  let viem;
  try { viem = await import('viem'); } catch { return null; }
  const { decodeFunctionData, encodeFunctionResult, toHex } = viem;
  const zeroRound = {
    start: 0n, end: 0n, targetBlock: 0n, miners: 0, winningTile: 0, settled: false, luckyStrike: false, motherlode: false,
    luckyWinner: '0x0000000000000000000000000000000000000000', stockToken: '0x0000000000000000000000000000000000000000',
    totalDeployed: 0n, winningDeployed: 0n, pot: 0n, reward: 0n, motherlodeReward: 0n, stockDrop: 0n,
    entropy: `0x${'00'.repeat(32)}`, seed: `0x${'00'.repeat(32)}`,
  };
  const g = {
    chainId: 4663,
    now: 1_000_020n,
    currentRoundId: 812n,
    settleCursor: 812n,
    minDeploy: 100000000000000n,
    paused: false,
    balance: 10n ** 18n,
    rounds: new Map(), // id -> { round, totals[30], miners[30] }
    stakes: new Map(), // `${id}:${miner}` -> uint256[30]
    claimed: new Set(), // `${id}:${miner}`
    userRounds: new Map(), // miner -> ids (oldest first)
    calls: [],
    ...over,
  };
  const key = (id, m) => `${id}:${String(m).toLowerCase()}`;
  g.setRound = (id, round, totals = Array(30).fill(0n), miners = Array(30).fill(0)) => g.rounds.set(BigInt(id), { round: { ...zeroRound, ...round }, totals, miners });
  g.setStakes = (id, miner, stakes) => g.stakes.set(key(id, miner), stakes);
  g.addUserRound = (miner, id) => { const k = String(miner).toLowerCase(); g.userRounds.set(k, [...(g.userRounds.get(k) || []), BigInt(id)]); };
  const getRound = (id) => g.rounds.get(BigInt(id)) || { round: zeroRound, totals: Array(30).fill(0n), miners: Array(30).fill(0) };
  const share = (id, miner) => {
    const { round: r } = getRound(id);
    if (!r.settled || g.claimed.has(key(id, miner)) || r.winningDeployed === 0n) return null;
    const s = (g.stakes.get(key(id, miner)) || [])[r.winningTile] || 0n;
    if (!s) return [0n, 0n];
    const offm = (r.luckyStrike ? (r.luckyWinner.toLowerCase() === String(miner).toLowerCase() ? r.reward : 0n) : (r.reward * s) / r.winningDeployed) + (r.motherlodeReward * s) / r.winningDeployed;
    return [(r.pot * s) / r.winningDeployed, offm];
  };
  const CONST = { TILES: 30n, LUCKY_ODDS: 4n, MOTHERLODE_ODDS: 625n, WINNERS_BPS: 7000n, MOTHERLODE_BPS: 2000n, BPS: 10000n, INITIAL_REWARD: 50n * 10n ** 18n, HALVING_INTERVAL: 210000n, MAX_FEE_BPS: 1500n };

  const answer = (functionName, args) => {
    if (functionName in CONST) return CONST[functionName];
    switch (functionName) {
      case 'state':
        return {
          currentRoundId: g.currentRoundId, settleCursor: g.settleCursor, minedRounds: 40n, emission: 50n * 10n ** 18n, rolloverPot: 0n,
          motherlodePool: 380n * 10n ** 18n, treasuryEth: 0n, totalStaked: 0n, totalEthDeployed: 0n, totalOffmMined: 0n, offmSupply: 0n,
          minDeploy: g.minDeploy, roundDuration: 60n, feeBps: 1000n, vaultFeeShareBps: 5000n, l2BlockNumber: 5000n, timestamp: g.now, paused: g.paused,
        };
      case 'getRound': { const r = getRound(args[0]); return [r.round, r.totals, r.miners]; }
      case 'getStakes': return g.stakes.get(key(args[0], args[1])) || Array(30).fill(0n);
      case 'claimed': return g.claimed.has(key(args[0], args[1]));
      case 'userRoundCount': return BigInt((g.userRounds.get(String(args[0]).toLowerCase()) || []).length);
      case 'getUserRounds': {
        const all = g.userRounds.get(String(args[0]).toLowerCase()) || [];
        const [, offset, limit] = args;
        return [...all].reverse().slice(Number(offset), Number(offset) + Number(limit));
      }
      case 'pending': {
        let e = 0n, o = 0n, c = 0n;
        for (const id of args[1]) { const s = share(id, args[0]); if (!s) continue; e += s[0]; o += s[1]; c++; }
        return [e, o, c];
      }
      default: throw new Error(`fake chain: ${functionName} is not faked`);
    }
  };

  g.request = async ({ method, params }) => {
    g.calls.push(method);
    if (method === 'eth_chainId') return toHex(g.chainId);
    if (method === 'eth_blockNumber') return '0x1388';
    if (method === 'eth_getBalance') return toHex(g.balance);
    if (method === 'eth_call') {
      const { functionName, args } = decodeFunctionData({ abi: minerAbi, data: params[0].data });
      return encodeFunctionResult({ abi: minerAbi, functionName, result: answer(functionName, args || []) });
    }
    throw new Error(`fake chain: ${method} is not served`);
  };
  return g;
}
