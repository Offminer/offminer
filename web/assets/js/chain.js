// Chain access: a read client, wallet discovery (EIP-6963 plus window.ethereum), network switching,
// and contract reads and writes shared by every page.
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  fallback,
  defineChain,
  privateKeyToAccount,
  BaseError,
  ContractFunctionRevertedError,
} from '../vendor/viem.js';
import { minerAbi, tokenAbi } from './abi.js';
import { NET, MINER, LIVE, BURNER, READ_URLS, explorerTx } from './config.js';

export const chain = defineChain({
  id: NET.id,
  name: NET.name,
  nativeCurrency: NET.currency,
  rpcUrls: { default: { http: NET.rpcUrls } },
  blockExplorers: NET.explorer ? { default: { name: 'Blockscout', url: NET.explorer } } : undefined,
});

export const pub = createPublicClient({
  chain,
  transport: fallback(READ_URLS.map((u) => http(u, { batch: { wait: 16 }, retryCount: 1, timeout: 12_000 }))),
});

// Event history spans many blocks. Free public RPCs cap eth_getLogs at about 100 blocks, so logs are read only from
// the official endpoint, then from this site's /rpc proxy of that same endpoint.
const LOG_URLS = [
  NET.rpcUrls[0],
  NET.proxy && (['localhost', '127.0.0.1'].includes(location.hostname) ? 'https://offminer.com/rpc' : new URL(NET.proxy, location.origin).href),
].filter(Boolean);
export const logs = createPublicClient({ chain, transport: fallback(LOG_URLS.map((u) => http(u, { retryCount: 1, timeout: 20_000 }))) });

export { LIVE, MINER };

// ------------------------------------------------------------------ reads

export const read = (functionName, args = []) => pub.readContract({ address: MINER, abi: minerAbi, functionName, args });

let offmAddress = null;
export async function offmToken() {
  if (!offmAddress) offmAddress = await read('offm');
  return offmAddress;
}
export const readToken = async (functionName, args = []) =>
  pub.readContract({ address: await offmToken(), abi: tokenAbi, functionName, args });

// ------------------------------------------------------------------ wallet

const listeners = new Set();
export const wallet = { address: null, chainId: null, provider: null, name: null, client: null, burner: false };
const emit = () => listeners.forEach((fn) => fn(wallet));
export const onWallet = (fn) => (listeners.add(fn), fn(wallet), () => listeners.delete(fn));

// EIP-6963: wallets announce themselves; keep every one so the picker can list them.
const announced = new Map();
addEventListener('eip6963:announceProvider', (e) => {
  const { info, provider } = e.detail || {};
  if (info?.uuid && provider) announced.set(info.uuid, { info, provider });
});
dispatchEvent(new Event('eip6963:requestProvider'));

export function availableWallets() {
  const list = [...announced.values()].map(({ info, provider }) => ({ name: info.name, icon: info.icon, provider }));
  if (!list.length && window.ethereum) list.push({ name: 'Browser wallet', icon: null, provider: window.ethereum });
  return list;
}

function bind(provider, name) {
  wallet.provider = provider;
  wallet.name = name;
  wallet.client = createWalletClient({ chain, transport: custom(provider) });
  provider.on?.('accountsChanged', (accs) => {
    wallet.address = accs?.[0] || null;
    if (!wallet.address) localStorage.removeItem('offminer:wallet');
    emit();
  });
  provider.on?.('chainChanged', (id) => {
    wallet.chainId = Number(id);
    emit();
  });
}

export async function connect(choice) {
  if (BURNER) return connectBurner();
  const options = availableWallets();
  const pick = choice || options[0];
  if (!pick) throw new Error('No wallet found. Install a browser wallet such as Rabby, MetaMask or Coinbase Wallet.');
  bind(pick.provider, pick.name);
  const accounts = await pick.provider.request({ method: 'eth_requestAccounts' });
  wallet.address = accounts?.[0] || null;
  wallet.chainId = Number(await pick.provider.request({ method: 'eth_chainId' }));
  localStorage.setItem('offminer:wallet', pick.name);
  emit();
  return wallet;
}

function connectBurner() {
  const account = privateKeyToAccount(BURNER);
  wallet.address = account.address;
  wallet.chainId = NET.id;
  wallet.name = 'Local test account';
  wallet.burner = true;
  wallet.client = createWalletClient({ account, chain, transport: http(NET.rpcUrls[0]) });
  emit();
  return wallet;
}

export function disconnect() {
  localStorage.removeItem('offminer:wallet');
  Object.assign(wallet, { address: null, chainId: null, provider: null, name: null, client: null, burner: false });
  emit();
}

/// Reconnects silently if the visitor connected before and the wallet still grants access.
export async function restore() {
  if (BURNER) return connectBurner();
  const last = localStorage.getItem('offminer:wallet');
  if (!last) return;
  await new Promise((r) => setTimeout(r, 120)); // give EIP-6963 wallets a moment to announce
  const pick = availableWallets().find((w) => w.name === last) || availableWallets()[0];
  if (!pick) return;
  try {
    const accounts = await pick.provider.request({ method: 'eth_accounts' });
    if (!accounts?.length) return;
    bind(pick.provider, pick.name);
    wallet.address = accounts[0];
    wallet.chainId = Number(await pick.provider.request({ method: 'eth_chainId' }));
    emit();
  } catch {}
}

export const onRightChain = () => wallet.chainId === NET.id;

export async function switchChain() {
  if (wallet.burner || !wallet.provider) return;
  const hex = `0x${NET.id.toString(16)}`;
  try {
    await wallet.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
    await wallet.provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: hex,
          chainName: NET.name,
          nativeCurrency: NET.currency,
          rpcUrls: NET.rpcUrls,
          blockExplorerUrls: NET.explorer ? [NET.explorer] : [],
        },
      ],
    });
  }
  wallet.chainId = NET.id;
  emit();
}

// ------------------------------------------------------------------ writes

/// Simulates, sends and waits for a contract call. Returns the receipt. Throws a readable Error.
export async function write({ address = MINER, abi = minerAbi, functionName, args = [], value }) {
  if (!wallet.address) await connect();
  if (!onRightChain()) await switchChain();
  try {
    const { request } = await pub.simulateContract({ address, abi, functionName, args, value, account: wallet.address });
    const hash = await wallet.client.writeContract({ ...request, account: wallet.burner ? wallet.client.account : wallet.address });
    const receipt = await pub.waitForTransactionReceipt({ hash, pollingInterval: 500 });
    if (receipt.status !== 'success') throw new Error('The transaction reverted.');
    return { hash, receipt, url: explorerTx(hash) };
  } catch (e) {
    throw new Error(explain(e));
  }
}

const REASONS = {
  Paused: 'Mining is paused right now.',
  BadTiles: 'Pick at least one tile.',
  BadAmount: 'That amount is below the minimum per tile.',
  BadValue: 'The ETH sent does not match tiles × amount.',
  NotSettled: 'That round has not been settled yet. Try again in a few seconds.',
  NothingToClaim: 'There is nothing to claim yet.',
  EthTransferFailed: 'The ETH transfer failed.',
  TokenTransferFailed: 'The token transfer failed.',
  InsufficientBalance: 'Not enough OFFM in your wallet.',
  InsufficientAllowance: 'Approve OFFM for the Vault first.',
};

export function explain(e) {
  if (e instanceof BaseError) {
    const revert = e.walk((err) => err instanceof ContractFunctionRevertedError);
    const name = revert?.data?.errorName;
    if (name && REASONS[name]) return REASONS[name];
    if (e.walk((err) => err?.code === 4001 || /rejected|denied/i.test(err?.message || ''))) return 'You rejected the request in your wallet.';
    if (/insufficient funds/i.test(e.message)) return 'Not enough ETH on Robinhood Chain for this and gas.';
    return e.shortMessage || e.message;
  }
  if (e?.code === 4001) return 'You rejected the request in your wallet.';
  return e?.message || String(e);
}

export const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
