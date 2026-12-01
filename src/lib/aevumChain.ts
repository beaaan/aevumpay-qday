import {
  createPublicClient,
  defineChain,
  formatEther,
  formatUnits,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";

export const AEVUM_CHAIN_ID = 44005;
export const AEVUM_RPC_URL =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_AEVUM_RPC_URL) ||
  "https://rpc-test.qday.info";
export const AEVUM_EXPLORER_URL =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_AEVUM_EXPLORER_URL) ||
  "https://explorer-test.qday.info";
export const AEVUM_FAUCET_URL = "https://faucet.qday.info/en";

export const TUSD8_ADDRESS =
  ((typeof import.meta !== "undefined" && import.meta.env?.VITE_TUSD8_ADDRESS) ||
    "0x456569838f1d43009A91ebA4263147Afd7233483") as Address;
export const TUSD8_IMPL_ADDRESS = "0xD6bE708F41b07b2F4A7B48889b8e16626e317597" as Address;
export const QDAY_FAUCET_CONTRACT = "0xE5074CBbd046AFb491EB8692abD6cF7ECCC6dEE5" as Address;
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;

export const DEFAULT_VAULT_PREVIEW_ADDRESS =
  ((typeof import.meta !== "undefined" && import.meta.env?.VITE_VAULT_ADDRESS) ||
    "0x0000000000000000000000000000000000044005") as Address;

export const MAX_AEVUM_LOG_SPAN = 950n; // Aevum public RPC hard limit is 1,000 blocks per eth_getLogs call

export const aevumTestnet = defineChain({
  id: AEVUM_CHAIN_ID,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: {
    default: { http: [AEVUM_RPC_URL] },
  },
  blockExplorers: {
    default: { name: "QDay Aevum Explorer", url: AEVUM_EXPLORER_URL },
  },
  contracts: {
    multicall3: { address: MULTICALL3_ADDRESS },
  },
  testnet: true,
});

export const TUSD8_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function version() view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);

export const AEVUM_VAULT_ABI = parseAbi([
  "function token() view returns (address)",
  "function registerPQKey(bytes32 pubKeyHash, uint8 algoId)",
  "function revokePQKey()",
  "function escrowAuthNonce(bytes32 escrowId, address payer, address beneficiary, uint128 amount, uint64 deadline) view returns (bytes32)",
  "function createAndFundEscrow(bytes32 escrowId, address beneficiary, uint128 amount, uint64 deadline, bytes32 memoHash, bytes32 pqAttestationHash)",
  "function createAndFundEscrowWithAuthorization(bytes32 escrowId, address payer, address beneficiary, uint128 amount, uint64 deadline, bytes32 memoHash, bytes32 pqAttestationHash, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function releaseEscrow(bytes32 escrowId, bytes32 pqReleaseAttestation)",
  "function refundExpiredEscrow(bytes32 escrowId)",
  "function treasuryAuthNonce(address owner, bytes32 depositRef, uint256 amount) view returns (bytes32)",
  "function depositTreasury(uint256 amount)",
  "function depositTreasuryWithAuthorization(address owner, bytes32 depositRef, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function withdrawTreasury(uint256 amount)",
  "function setAgentPolicy(address agent, uint128 perTxCap, uint128 dailyCap, uint64 expiry, address allowedRecipient, bool requirePqAttestation)",
  "function revokeAgentPolicy(address agent)",
  "function executeAgentPayment(address owner, bytes32 paymentId, address recipient, uint256 amount, bytes32 memoHash, bytes32 pqAttestationHash)",
  "function previewAgentPayment(address owner, address agent, bytes32 paymentId, address recipient, uint256 amount, bytes32 pqAttestationHash) view returns (bool allowed, uint8 reasonCode, uint256 remainingDailyBudget, uint256 availableBalance)",
]);

export const aevumClient = createPublicClient({
  chain: aevumTestnet,
  transport: http(AEVUM_RPC_URL, { timeout: 12_000 }),
});

export interface LiveNetworkSnapshot {
  chainId: number;
  blockNumber: bigint;
  gasPriceGwei: string;
  avgBlockTimeMs: number | null;
  totalAddresses: string | null;
  totalTransactions: string | null;
  tusd8Name: string;
  tusd8Symbol: string;
  tusd8Decimals: number;
  tusd8Version: string;
  tusd8TotalSupplyFormatted: string;
  tusd8DomainSeparator: Hex;
  fetchedAtIso: string;
}

export interface WalletSetupSnapshot {
  address: Address;
  tqdayBalanceFormatted: string;
  tusd8BalanceFormatted: string;
  hasGas: boolean;
  hasTusd8: boolean;
}

export interface OnChainActivityItem {
  kind: "Transfer" | "AuthorizationUsed";
  txHash: Hex;
  blockNumber: bigint;
  from: string;
  toOrNonce: string;
  amountFormatted?: string;
  timestampIso?: string;
}

export interface ChunkWindow {
  fromBlock: bigint;
  toBlock: bigint;
}

/**
 * Splits a block range into Aevum-safe windows <= MAX_AEVUM_LOG_SPAN (950 blocks)
 * to stay strictly below QDay Aevum RPC's 1,000-block eth_getLogs ceiling.
 */
export function buildChunkWindows(
  latestBlock: bigint,
  totalSpanBlocks: bigint,
  chunkSize: bigint = MAX_AEVUM_LOG_SPAN
): ChunkWindow[] {
  if (totalSpanBlocks <= 0n || chunkSize <= 0n) return [];
  const startBlock = latestBlock > totalSpanBlocks ? latestBlock - totalSpanBlocks : 0n;
  const windows: ChunkWindow[] = [];
  let cursorTo = latestBlock;
  while (cursorTo >= startBlock) {
    const candidateFrom = cursorTo >= chunkSize ? cursorTo - chunkSize + 1n : 0n;
    const fromBlock = candidateFrom < startBlock ? startBlock : candidateFrom;
    windows.push({ fromBlock, toBlock: cursorTo });
    if (fromBlock === 0n || fromBlock <= startBlock) break;
    cursorTo = fromBlock - 1n;
  }
  return windows;
}

export async function fetchLiveNetworkSnapshot(): Promise<LiveNetworkSnapshot> {
  const [
    chainId,
    blockNumber,
    gasPrice,
    tusd8Name,
    tusd8Symbol,
    tusd8Decimals,
    tusd8Version,
    tusd8TotalSupply,
    tusd8DomainSeparator,
    statsRes,
  ] = await Promise.all([
    aevumClient.getChainId(),
    aevumClient.getBlockNumber(),
    aevumClient.getGasPrice(),
    aevumClient.readContract({ address: TUSD8_ADDRESS, abi: TUSD8_ABI, functionName: "name" }),
    aevumClient.readContract({ address: TUSD8_ADDRESS, abi: TUSD8_ABI, functionName: "symbol" }),
    aevumClient.readContract({ address: TUSD8_ADDRESS, abi: TUSD8_ABI, functionName: "decimals" }),
    aevumClient.readContract({ address: TUSD8_ADDRESS, abi: TUSD8_ABI, functionName: "version" }),
    aevumClient.readContract({ address: TUSD8_ADDRESS, abi: TUSD8_ABI, functionName: "totalSupply" }),
    aevumClient.readContract({ address: TUSD8_ADDRESS, abi: TUSD8_ABI, functionName: "DOMAIN_SEPARATOR" }),
    fetch(`${AEVUM_EXPLORER_URL}/api/v2/stats`, { signal: AbortSignal.timeout(8000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  return {
    chainId,
    blockNumber,
    gasPriceGwei: Number(formatUnits(gasPrice, 9)).toFixed(3),
    avgBlockTimeMs: typeof statsRes?.average_block_time === "number" ? statsRes.average_block_time : null,
    totalAddresses: statsRes?.total_addresses ? String(statsRes.total_addresses) : null,
    totalTransactions: statsRes?.total_transactions ? String(statsRes.total_transactions) : null,
    tusd8Name,
    tusd8Symbol,
    tusd8Decimals,
    tusd8Version,
    tusd8TotalSupplyFormatted: Number(formatUnits(tusd8TotalSupply, tusd8Decimals)).toLocaleString("en-US", {
      maximumFractionDigits: 2,
    }),
    tusd8DomainSeparator,
    fetchedAtIso: new Date().toISOString(),
  };
}

export async function fetchWalletSetup(address: Address): Promise<WalletSetupSnapshot> {
  const [nativeBal, tusd8Bal] = await Promise.all([
    aevumClient.getBalance({ address }),
    aevumClient.readContract({
      address: TUSD8_ADDRESS,
      abi: TUSD8_ABI,
      functionName: "balanceOf",
      args: [address],
    }),
  ]);

  return {
    address,
    tqdayBalanceFormatted: Number(formatEther(nativeBal)).toFixed(4),
    tusd8BalanceFormatted: Number(formatUnits(tusd8Bal, 6)).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    hasGas: nativeBal > 0n,
    hasTusd8: tusd8Bal > 0n,
  };
}

/**
 * Fetches live tUSD8 on-chain activity from QDay Aevum using chunked eth_getLogs (<=950 blocks per chunk),
 * supplemented with live Blockscout token-transfer history if the latest ~2,850 blocks are quiet.
 */
export async function fetchRecentTUSD8Activity(chunksToScan = 3): Promise<{
  items: OnChainActivityItem[];
  scannedBlocks: number;
  source: "rpc-chunked-logs" | "blockscout-live-api";
}> {
  const latest = await aevumClient.getBlockNumber();
  const span = BigInt(chunksToScan) * MAX_AEVUM_LOG_SPAN;
  const windows = buildChunkWindows(latest, span, MAX_AEVUM_LOG_SPAN);

  const items: OnChainActivityItem[] = [];
  for (const w of windows) {
    const [transferLogs, authLogs] = await Promise.all([
      aevumClient.getLogs({
        address: TUSD8_ADDRESS,
        event: {
          type: "event",
          name: "Transfer",
          inputs: [
            { type: "address", name: "from", indexed: true },
            { type: "address", name: "to", indexed: true },
            { type: "uint256", name: "value", indexed: false },
          ],
        },
        fromBlock: w.fromBlock,
        toBlock: w.toBlock,
      }),
      aevumClient.getLogs({
        address: TUSD8_ADDRESS,
        event: {
          type: "event",
          name: "AuthorizationUsed",
          inputs: [
            { type: "address", name: "authorizer", indexed: true },
            { type: "bytes32", name: "nonce", indexed: true },
          ],
        },
        fromBlock: w.fromBlock,
        toBlock: w.toBlock,
      }),
    ]);

    for (const log of transferLogs) {
      items.push({
        kind: "Transfer",
        txHash: log.transactionHash,
        blockNumber: log.blockNumber,
        from: log.args.from ?? "0x",
        toOrNonce: log.args.to ?? "0x",
        amountFormatted: Number(formatUnits(log.args.value ?? 0n, 6)).toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        }),
      });
    }
    for (const log of authLogs) {
      items.push({
        kind: "AuthorizationUsed",
        txHash: log.transactionHash,
        blockNumber: log.blockNumber,
        from: log.args.authorizer ?? "0x",
        toOrNonce: log.args.nonce ?? "0x",
      });
    }
    if (items.length >= 12) break;
  }

  if (items.length > 0) {
    items.sort((a, b) => Number(b.blockNumber - a.blockNumber));
    return { items: items.slice(0, 12), scannedBlocks: Number(span), source: "rpc-chunked-logs" };
  }

  // Fallback to live Blockscout v2 token transfers API (still 100% live Aevum Chain 44005 data)
  const res = await fetch(`${AEVUM_EXPLORER_URL}/api/v2/tokens/${TUSD8_ADDRESS}/transfers`, {
    signal: AbortSignal.timeout(8000),
  });
  if (res.ok) {
    const json = await res.json();
    const mapped: OnChainActivityItem[] = (json.items ?? []).slice(0, 12).map((t: Record<string, unknown>) => {
      const fromObj = t.from as { hash?: string } | undefined;
      const toObj = t.to as { hash?: string } | undefined;
      const totalObj = t.total as { value?: string } | undefined;
      const rawVal = BigInt(totalObj?.value ?? "0");
      return {
        kind: "Transfer",
        txHash: (t.tx_hash as Hex) ?? "0x",
        blockNumber: BigInt(String(t.block_number ?? "0")),
        from: fromObj?.hash ?? "0x",
        toOrNonce: toObj?.hash ?? "0x",
        amountFormatted: Number(formatUnits(rawVal, 6)).toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        }),
        timestampIso: typeof t.timestamp === "string" ? t.timestamp : undefined,
      };
    });
    return { items: mapped, scannedBlocks: Number(span), source: "blockscout-live-api" };
  }

  return { items: [], scannedBlocks: Number(span), source: "rpc-chunked-logs" };
}
