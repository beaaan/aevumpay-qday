import { ml_dsa65 } from "@noble/post-quantum/ml-dsa";
import { bytesToHex, encodeFunctionData, keccak256, type Hex } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_VAULT_ABI, TUSD8_ADDRESS } from "./aevumChain";

export const PQ_ALGO_ML_DSA_65 = 1;

export interface MlDsa65Identity {
  algorithm: "ML-DSA-65 (NIST FIPS 204)";
  algoId: number;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeyHex: Hex;
  pubKeyHash: Hex;
  publicKeyBytes: number;
  secretKeyBytes: number;
  registerCalldata: Hex;
}

export interface MlDsa65Attestation {
  intentText: string;
  intentHash: Hex;
  signature: Uint8Array;
  signatureHex: Hex;
  signatureBytes: number;
  attestationHash: Hex;
  verified: boolean;
  signDurationMs: number;
}

export function randomSeed32(): Uint8Array {
  const seed = new Uint8Array(32);
  crypto.getRandomValues(seed);
  return seed;
}

export function generateMlDsa65Identity(seed?: Uint8Array): MlDsa65Identity {
  const entropy = seed ?? randomSeed32();
  const { publicKey, secretKey } = ml_dsa65.keygen(entropy);
  const publicKeyHex = bytesToHex(publicKey);
  const pubKeyHash = keccak256(publicKey);
  const registerCalldata = encodeFunctionData({
    abi: AEVUM_VAULT_ABI,
    functionName: "registerPQKey",
    args: [pubKeyHash, PQ_ALGO_ML_DSA_65],
  });

  return {
    algorithm: "ML-DSA-65 (NIST FIPS 204)",
    algoId: PQ_ALGO_ML_DSA_65,
    publicKey,
    secretKey,
    publicKeyHex,
    pubKeyHash,
    publicKeyBytes: publicKey.length,
    secretKeyBytes: secretKey.length,
    registerCalldata,
  };
}

export function buildCanonicalPaymentIntent(params: {
  action: "ESCROW_FUND" | "ESCROW_RELEASE" | "AGENT_PAYMENT";
  referenceId: string;
  payer: string;
  recipient: string;
  amountTusd8: string;
  memo: string;
  deadlineIso: string;
}): string {
  return JSON.stringify(
    {
      protocol: "AevumPay-v1",
      network: "QDay-Aevum-Testnet",
      chainId: AEVUM_CHAIN_ID,
      token: TUSD8_ADDRESS,
      action: params.action,
      referenceId: params.referenceId,
      payer: params.payer.toLowerCase(),
      recipient: params.recipient.toLowerCase(),
      amountTusd8: params.amountTusd8,
      memo: params.memo,
      deadlineIso: params.deadlineIso,
    },
    null,
    2
  );
}

export function signMlDsa65Intent(identity: MlDsa65Identity, intentText: string): MlDsa65Attestation {
  const msgBytes = new TextEncoder().encode(intentText);
  const t0 = performance.now();
  const signature = ml_dsa65.sign(identity.secretKey, msgBytes);
  const signDurationMs = Number((performance.now() - t0).toFixed(2));
  const verified = ml_dsa65.verify(identity.publicKey, msgBytes, signature);

  return {
    intentText,
    intentHash: keccak256(msgBytes),
    signature,
    signatureHex: bytesToHex(signature),
    signatureBytes: signature.length,
    attestationHash: keccak256(signature),
    verified,
    signDurationMs,
  };
}

export function verifyMlDsa65Intent(
  publicKey: Uint8Array,
  intentText: string,
  signature: Uint8Array
): boolean {
  const msgBytes = new TextEncoder().encode(intentText);
  try {
    return ml_dsa65.verify(publicKey, msgBytes, signature);
  } catch {
    return false;
  }
}
