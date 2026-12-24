import { marooTestnet } from "@maroo-chain/viem";
import { defineChain } from "viem";

/**
 * Maroo testnet constants, taken from the official `@maroo-chain/viem` chain
 * definition so they cannot drift. Rebuilt with `defineChain` because the
 * package's chain type does not match the current viem `Chain` type.
 */
const { id, name, nativeCurrency, rpcUrls, blockExplorers } = marooTestnet;

export const MAROO_TESTNET = {
  chainId: id,
  rpcUrl: rpcUrls.default.http[0],
  explorerUrl: blockExplorers.default.url,
  explorerApiUrl: blockExplorers.default.apiUrl,
  chain: defineChain({ id, name, nativeCurrency, rpcUrls, blockExplorers, testnet: true }),
} as const;
