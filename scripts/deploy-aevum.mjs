#!/usr/bin/env node
/**
 * Deploy AevumPayVault to QDay Aevum Testnet (Chain ID 44005).
 * Reads DEPLOYER_PRIVATE_KEY from environment (never hardcoded).
 * Usage: DEPLOYER_PRIVATE_KEY=0x... bun run deploy:aevum
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, createWalletClient, defineChain, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC_URL = process.env.VITE_AEVUM_RPC_URL || "https://rpc-test.qday.info";
const TUSD8 = process.env.VITE_TUSD8_ADDRESS || "0x456569838f1d43009A91ebA4263147Afd7233483";
const EXPLORER = process.env.VITE_AEVUM_EXPLORER_URL || "https://explorer-test.qday.info";

const aevumTestnet = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: "QDay Aevum Explorer", url: EXPLORER } },
});

const pk = process.env.DEPLOYER_PRIVATE_KEY;
if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) {
  console.error("Missing valid DEPLOYER_PRIVATE_KEY env var (0x + 64 hex chars).");
  console.error("Get free tQDAY + tUSD8 via QDay Discord /faucet or https://faucet.qday.info");
  process.exit(1);
}

const artifact = JSON.parse(readFileSync(join(process.cwd(), "artifacts", "AevumPayVault.json"), "utf8"));
const account = privateKeyToAccount(pk);

const publicClient = createPublicClient({ chain: aevumTestnet, transport: http(RPC_URL) });
const walletClient = createWalletClient({ account, chain: aevumTestnet, transport: http(RPC_URL) });

const [chainId, balance] = await Promise.all([
  publicClient.getChainId(),
  publicClient.getBalance({ address: account.address }),
]);

if (chainId !== 44005) {
  throw new Error(`Expected Aevum chainId 44005, got ${chainId}`);
}
console.log(`Deployer: ${account.address} | Balance: ${formatEther(balance)} tQDAY`);
if (balance === 0n) {
  throw new Error("Deployer has 0 tQDAY. Fund via Discord /faucet or https://faucet.qday.info first.");
}

const hash = await walletClient.deployContract({
  abi: artifact.abi,
  bytecode: artifact.bytecode,
  args: [TUSD8],
});

console.log(`Deployment tx submitted: ${EXPLORER}/tx/${hash}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
console.log(`AevumPayVault deployed at: ${receipt.contractAddress}`);
console.log(`Explorer: ${EXPLORER}/address/${receipt.contractAddress}`);
console.log(`Block: ${receipt.blockNumber} | Gas used: ${receipt.gasUsed}`);
