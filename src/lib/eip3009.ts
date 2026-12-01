import {
  encodeAbiParameters,
  encodeFunctionData,
  hashDomain,
  keccak256,
  parseUnits,
  recoverTypedDataAddress,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AEVUM_CHAIN_ID, AEVUM_VAULT_ABI, TUSD8_ADDRESS } from "./aevumChain";

export const TUSD8_EIP712_DOMAIN = {
  name: "tUSD8",
  version: "2",
  chainId: AEVUM_CHAIN_ID,
  verifyingContract: TUSD8_ADDRESS,
} as const;

export const EIP3009_RECEIVE_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export function computeExpectedTUSD8DomainSeparator(): Hex {
  return hashDomain({
    domain: {
      ...TUSD8_EIP712_DOMAIN,
      chainId: BigInt(TUSD8_EIP712_DOMAIN.chainId),
    },
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
    },
  });
}

export function toBytes32Label(label: string): Hex {
  return keccak256(toBytes(label));
}

export function parseTUSD8(humanAmount: string): bigint {
  const cleaned = humanAmount.trim();
  if (!cleaned || Number.isNaN(Number(cleaned)) || Number(cleaned) <= 0) {
    throw new Error("Enter a positive tUSD8 amount");
  }
  return parseUnits(cleaned, 6);
}

/**
 * Exact off-chain mirror of AevumPayVault.escrowAuthNonce(...).
 */
export function computeEscrowAuthNonce(params: {
  chainId?: number;
  vaultAddress: Address;
  escrowId: Hex;
  payer: Address;
  beneficiary: Address;
  amountUnits: bigint;
  deadline: bigint;
}): Hex {
  const encoded = encodeAbiParameters(
    [
      { type: "string" },
      { type: "uint256" },
      { type: "address" },
      { type: "bytes32" },
      { type: "address" },
      { type: "address" },
      { type: "uint128" },
      { type: "uint64" },
    ],
    [
      "AEVUMPAY_ESCROW_V1",
      BigInt(params.chainId ?? AEVUM_CHAIN_ID),
      params.vaultAddress,
      params.escrowId,
      params.payer,
      params.beneficiary,
      params.amountUnits,
      params.deadline,
    ]
  );
  return keccak256(encoded);
}

/**
 * Exact off-chain mirror of AevumPayVault.treasuryAuthNonce(...).
 */
export function computeTreasuryAuthNonce(params: {
  chainId?: number;
  vaultAddress: Address;
  owner: Address;
  depositRef: Hex;
  amountUnits: bigint;
}): Hex {
  const encoded = encodeAbiParameters(
    [
      { type: "string" },
      { type: "uint256" },
      { type: "address" },
      { type: "address" },
      { type: "bytes32" },
      { type: "uint256" },
    ],
    [
      "AEVUMPAY_TREASURY_V1",
      BigInt(params.chainId ?? AEVUM_CHAIN_ID),
      params.vaultAddress,
      params.owner,
      params.depositRef,
      params.amountUnits,
    ]
  );
  return keccak256(encoded);
}

export interface ReceiveAuthorizationMessage {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export function splitCompactSignature(sig: Hex): { v: number; r: Hex; s: Hex } {
  const raw = sig.replace(/^0x/, "");
  if (raw.length !== 130) {
    throw new Error(`Expected 65-byte ECDSA signature, got ${raw.length / 2} bytes`);
  }
  const r = `0x${raw.slice(0, 64)}` as Hex;
  const s = `0x${raw.slice(64, 128)}` as Hex;
  let v = parseInt(raw.slice(128, 130), 16);
  if (v < 27) v += 27;
  return { v, r, s };
}

export async function signGaslessReceiveAuthorization(
  privateKey: Hex,
  message: ReceiveAuthorizationMessage
): Promise<{
  signature: Hex;
  v: number;
  r: Hex;
  s: Hex;
  recoveredSigner: Address;
}> {
  const account = privateKeyToAccount(privateKey);
  const signature = await account.signTypedData({
    domain: TUSD8_EIP712_DOMAIN,
    types: EIP3009_RECEIVE_TYPES,
    primaryType: "ReceiveWithAuthorization",
    message,
  });
  const { v, r, s } = splitCompactSignature(signature);
  const recoveredSigner = await verifyReceiveAuthorizationSignature(message, signature);
  return { signature, v, r, s, recoveredSigner };
}

export async function verifyReceiveAuthorizationSignature(
  message: ReceiveAuthorizationMessage,
  signature: Hex
): Promise<Address> {
  return recoverTypedDataAddress({
    domain: TUSD8_EIP712_DOMAIN,
    types: EIP3009_RECEIVE_TYPES,
    primaryType: "ReceiveWithAuthorization",
    message,
    signature,
  });
}

export function encodeGaslessEscrowCalldata(params: {
  escrowId: Hex;
  payer: Address;
  beneficiary: Address;
  amountUnits: bigint;
  deadline: bigint;
  memoHash: Hex;
  pqAttestationHash: Hex;
  validAfter: bigint;
  validBefore: bigint;
  v: number;
  r: Hex;
  s: Hex;
}): Hex {
  return encodeFunctionData({
    abi: AEVUM_VAULT_ABI,
    functionName: "createAndFundEscrowWithAuthorization",
    args: [
      params.escrowId,
      params.payer,
      params.beneficiary,
      params.amountUnits,
      params.deadline,
      params.memoHash,
      params.pqAttestationHash,
      params.validAfter,
      params.validBefore,
      params.v,
      params.r,
      params.s,
    ],
  });
}
