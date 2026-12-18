// Where OffMiner lives: chain, RPC, contract and the site that serves the signing links.
// The addresses come from web/assets/js/deployments.js, the same file the site and the keeper read.
import deployments from '../../web/assets/js/deployments.js';

export const NETWORKS = {
  robinhood: {
    key: 'robinhood',
    name: 'Robinhood Chain',
    chainId: 4663,
    rpc: 'https://rpc.mainnet.chain.robinhood.com',
    miner: deployments.robinhood?.miner || '',
    offm: deployments.robinhood?.offm || '',
    site: 'https://offminer.com',
    linkNet: undefined,
    explorer: 'https://robinhoodchain.blockscout.com',
  },
  // A local anvil chain (tools/deploy-local.sh). Its links open the local preview with ?net=local.
  local: {
    key: 'local',
    name: 'Local anvil',
    chainId: 31337,
    rpc: 'http://127.0.0.1:8545',
    miner: deployments.local?.miner || '',
    offm: deployments.local?.offm || '',
    site: 'http://127.0.0.1:5180',
    linkNet: 'local',
    explorer: '',
  },
};

/// A network by key, with any field overridden (rpc, miner, site...). Unknown keys fall back to robinhood.
export function network(key = 'robinhood', overrides = {}) {
  const base = NETWORKS[key] || NETWORKS.robinhood;
  const out = { ...base };
  for (const [k, v] of Object.entries(overrides)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out;
}

/// The network the server-side functions use, from env: OFFMINER_NET (robinhood | local), OFFMINER_RPC,
/// OFFMINER_MINER, OFFMINER_SITE.
export function networkFromEnv(env = process.env) {
  return network(env.OFFMINER_NET || 'robinhood', { rpc: env.OFFMINER_RPC, miner: env.OFFMINER_MINER, site: env.OFFMINER_SITE });
}
