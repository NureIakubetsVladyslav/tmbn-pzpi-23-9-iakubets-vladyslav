require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config({ quiet: true });

const keys = [process.env.DEPLOYER_PRIVATE_KEY].filter(Boolean);

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: { version: "0.8.28", settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun" } },
  networks: {
    localhost: { url: "http://127.0.0.1:8545" },
    sepolia: { url: process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com", chainId: 11155111, accounts: keys },
  },
  gasReporter: { enabled: process.env.REPORT_GAS === "1", outputFile: process.env.GAS_FILE, noColors: true, excludeContracts: ["attack/"] },
  etherscan: { apiKey: process.env.ETHERSCAN_API_KEY || "" },
  sourcify: { enabled: true },
};
