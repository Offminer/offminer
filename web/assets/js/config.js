// Networks the site can talk to. Robinhood Chain mainnet is the default; ?net=local selects a local
// anvil node (see tools/deploy-local.sh). Contract addresses come from deployments.js.
import deployments from './deployments.js';

const NETWORKS = {
  robinhood: {
    key: 'robinhood',
    id: 4663,
    name: 'Robinhood Chain',
    currency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    // Public endpoints, also offered to wallets when they add the chain: the official one first, a mirror as fallback.
    rpcUrls: ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood.drpc.org'],
    // On the live site the page can also read through /rpc, which vercel.json proxies to the official endpoint.
    // It comes second, so only visitors whose network blocks the official host use it (and the site's request quota).
    proxy: '/rpc',
    explorer: 'https://robinhoodchain.blockscout.com',
  },
  local: {
    key: 'local',
    id: 31337,
    name: 'Local anvil',
    currency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: ['http://127.0.0.1:8545'],
    explorer: '',
    // Anvil's public test accounts, for the ?burner=1 dev wallet. Local only; worthless anywhere else.
    burnerKeys: [
      '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
      '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
      '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
    ],
  },
};

const params = new URLSearchParams(location.search);
// The local anvil network is for development only: offered just when the site itself runs on this machine.
const devHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
let wanted = params.get('net') || localStorage.getItem('offminer:net') || 'robinhood';
if (wanted === 'local' && !devHost) wanted = 'robinhood';
export const NET = NETWORKS[wanted] || NETWORKS.robinhood;
/// Where the page itself reads chain data from, in order of preference.
export const READ_URLS =
  NET.proxy && !devHost ? [NET.rpcUrls[0], new URL(NET.proxy, location.origin).href, ...NET.rpcUrls.slice(1)] : NET.rpcUrls;
if (params.get('net')) localStorage.setItem('offminer:net', NET.key);

export const DEPLOYMENT = deployments[NET.key] || {};
export const MINER = DEPLOYMENT.miner || '';
export const LIVE = /^0x[0-9a-fA-F]{40}$/.test(MINER);

/// Dev wallet for local testing: ?net=local&burner=1 (or burner=2, 3 for other accounts).
export const BURNER = NET.burnerKeys && params.get('burner') ? NET.burnerKeys[(Number(params.get('burner')) || 1) - 1] : null;

export const explorerTx = (hash) => (NET.explorer ? `${NET.explorer}/tx/${hash}` : '');
export const explorerAddr = (a) => (NET.explorer ? `${NET.explorer}/address/${a}` : '');
export { NETWORKS };
