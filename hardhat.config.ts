import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig } from "hardhat/config";

import { MAROO_TESTNET } from "./lib/network.js";

// Maroo testnet supports Cancun opcodes but not Osaka, so pin the EVM version.
const EVM_VERSION = "cancun";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    // Local stand-in for the proxy that Maroo's PCL precompile deploys.
    npmFilesToBuild: ["@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol"],
    profiles: {
      default: {
        version: "0.8.34",
        settings: { evmVersion: EVM_VERSION },
      },
      production: {
        version: "0.8.34",
        settings: { evmVersion: EVM_VERSION, optimizer: { enabled: true, runs: 200 } },
      },
    },
  },
  networks: {
    // Local simulated chain pinned to the same hardfork as Maroo testnet.
    default: { type: "edr-simulated", chainType: "l1", hardfork: EVM_VERSION },
    marooTestnet: {
      type: "http",
      chainType: "l1",
      chainId: MAROO_TESTNET.chainId,
      url: MAROO_TESTNET.rpcUrl,
      // Stored encrypted with: npx hardhat keystore set MAROO_PRIVATE_KEY
      accounts: [configVariable("MAROO_PRIVATE_KEY")],
    },
  },
  chainDescriptors: {
    [MAROO_TESTNET.chainId]: {
      name: "Maroo Testnet",
      blockExplorers: {
        blockscout: {
          name: "Maroo Blockscout",
          url: MAROO_TESTNET.explorerUrl,
          apiUrl: MAROO_TESTNET.explorerApiUrl,
        },
      },
    },
  },
});
