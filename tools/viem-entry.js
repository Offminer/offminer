// The slice of viem the site uses, bundled once into web/assets/vendor/viem.js (npm run build:vendor).
export {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  fallback,
  defineChain,
  formatEther,
  parseEther,
  formatUnits,
  parseUnits,
  getAddress,
  isAddress,
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
} from 'viem';
export { privateKeyToAccount } from 'viem/accounts';
