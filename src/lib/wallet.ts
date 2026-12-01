import type { Address } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_EXPLORER_URL, AEVUM_RPC_URL } from "./aevumChain";

export interface EIP1193Provider {
  request: (args: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export interface DiscoveredWallet {
  uuid: string;
  name: string;
  rdns: string;
  icon?: string;
  provider: EIP1193Provider;
}

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export function discoverEip6963Wallets(onUpdate: (wallets: DiscoveredWallet[]) => void): () => void {
  const found = new Map<string, DiscoveredWallet>();

  const emit = () => {
    const list = Array.from(found.values());
    if (list.length === 0 && typeof window !== "undefined" && window.ethereum) {
      list.push({
        uuid: "injected-fallback",
        name: "Browser Wallet",
        rdns: "io.injected.wallet",
        provider: window.ethereum,
      });
    }
    onUpdate(list);
  };

  const handler = (event: Event) => {
    const custom = event as CustomEvent<{
      info?: { uuid?: string; name?: string; rdns?: string; icon?: string };
      provider?: EIP1193Provider;
    }>;
    const info = custom.detail?.info;
    const provider = custom.detail?.provider;
    if (!info?.uuid || !provider) return;
    found.set(info.uuid, {
      uuid: info.uuid,
      name: info.name ?? "EVM Wallet",
      rdns: info.rdns ?? "unknown",
      icon: info.icon,
      provider,
    });
    emit();
  };

  window.addEventListener("eip6963:announceProvider", handler);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  emit();

  return () => {
    window.removeEventListener("eip6963:announceProvider", handler);
  };
}

export async function connectAndSwitchToAevum(provider: EIP1193Provider): Promise<{
  address: Address;
  chainId: number;
}> {
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts || accounts.length === 0) {
    throw new Error("No wallet account authorized");
  }
  const address = accounts[0] as Address;
  const hexChainId = `0x${AEVUM_CHAIN_ID.toString(16)}`;

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: hexChainId }],
    });
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 4902) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: hexChainId,
            chainName: "QDay Aevum Testnet",
            nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
            rpcUrls: [AEVUM_RPC_URL],
            blockExplorerUrls: [AEVUM_EXPLORER_URL],
          },
        ],
      });
    } else {
      throw err;
    }
  }

  const currentChainHex = (await provider.request({ method: "eth_chainId" })) as string;
  return { address, chainId: parseInt(currentChainHex, 16) };
}
