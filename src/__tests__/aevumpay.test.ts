import { describe, expect, test } from "bun:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildChunkWindows, MAX_AEVUM_LOG_SPAN } from "../lib/aevumChain";
import {
  computeEscrowAuthNonce,
  computeExpectedTUSD8DomainSeparator,
  encodeGaslessEscrowCalldata,
  signGaslessReceiveAuthorization,
  toBytes32Label,
  verifyReceiveAuthorizationSignature,
} from "../lib/eip3009";
import { evaluateAgentPolicy, POLICY_REASON_CODES } from "../lib/policyEngine";
import { buildCanonicalPaymentIntent, generateMlDsa65Identity, signMlDsa65Intent, verifyMlDsa65Intent } from "../lib/pqc";

const TEST_EPHEMERAL_PK = generatePrivateKey();

describe("QDay Aevum tUSD8 EIP-3009 Cryptography", () => {
  test("EIP-712 DOMAIN_SEPARATOR matches live on-chain tUSD8 proxy (Chain 44005)", () => {
    const computed = computeExpectedTUSD8DomainSeparator();
    // Exact DOMAIN_SEPARATOR read from live 0x456569838f1d43009A91ebA4263147Afd7233483 on Chain 44005
    expect(computed).toBe("0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022");
  });

  test("Gasless EIP-3009 escrow authorization signs, recovers signer, binds parameters, and encodes calldata", async () => {
    const account = privateKeyToAccount(TEST_EPHEMERAL_PK);
    const vault = "0x0000000000000000000000000000000000044005" as const;
    const beneficiary = "0x000000000000000000000000000000000000beef" as const;
    const escrowId = toBytes32Label("AEVUM-INV-2026-01");
    const amountUnits = 42_500_000n; // 42.5 tUSD8
    const deadline = 1_765_000_000n;

    const nonce = computeEscrowAuthNonce({
      vaultAddress: vault,
      escrowId,
      payer: account.address,
      beneficiary,
      amountUnits,
      deadline,
    });
    const tamperedNonce = computeEscrowAuthNonce({
      vaultAddress: vault,
      escrowId,
      payer: account.address,
      beneficiary: "0x000000000000000000000000000000000000cafe",
      amountUnits,
      deadline,
    });
    expect(nonce).not.toBe(tamperedNonce);

    const msg = {
      from: account.address,
      to: vault,
      value: amountUnits,
      validAfter: 1_764_599_900n,
      validBefore: 1_764_610_000n,
      nonce,
    };

    const signed = await signGaslessReceiveAuthorization(TEST_EPHEMERAL_PK, msg);
    expect(signed.recoveredSigner.toLowerCase()).toBe(account.address.toLowerCase());
    expect(signed.v === 27 || signed.v === 28).toBe(true);

    // Tampered amount recovers a completely different address
    const tamperedRecovery = await verifyReceiveAuthorizationSignature({ ...msg, value: amountUnits + 1n }, signed.signature);
    expect(tamperedRecovery.toLowerCase()).not.toBe(account.address.toLowerCase());

    const calldata = encodeGaslessEscrowCalldata({
      escrowId,
      payer: account.address,
      beneficiary,
      amountUnits,
      deadline,
      memoHash: toBytes32Label("Deliverable #1"),
      pqAttestationHash: toBytes32Label("pq-anchor"),
      validAfter: msg.validAfter,
      validBefore: msg.validBefore,
      v: signed.v,
      r: signed.r,
      s: signed.s,
    });
    expect(calldata.startsWith("0x")).toBe(true);
    expect(calldata.length).toBeGreaterThan(200);
  });
});

describe("NIST FIPS 204 ML-DSA-65 Post-Quantum Attestation", () => {
  test("Generates real 1952B pubkey, 3309B signature, verifies intact intent, and rejects 1-byte tamper", () => {
    const seed = new Uint8Array(32).fill(42);
    const id = generateMlDsa65Identity(seed);
    expect(id.publicKeyBytes).toBe(1952);
    expect(id.secretKeyBytes).toBe(4032);
    expect(id.pubKeyHash.length).toBe(66);
    expect(id.registerCalldata.startsWith("0x")).toBe(true);

    const intent = buildCanonicalPaymentIntent({
      action: "ESCROW_FUND",
      referenceId: "AEVUM-PQ-001",
      payer: "0x1111111111111111111111111111111111111111",
      recipient: "0x2222222222222222222222222222222222222222",
      amountTusd8: "125.00",
      memo: "Quantum-safe audit milestone",
      deadlineIso: "2026-12-10T00:00:00Z",
    });

    const att = signMlDsa65Intent(id, intent);
    expect(att.signatureBytes).toBe(3309);
    expect(att.verified).toBe(true);
    expect(att.attestationHash.length).toBe(66);

    // Tamper intent by 1 character -> MUST fail FIPS 204 verification
    const tamperedIntent = intent.replace("125.00", "125.01");
    expect(verifyMlDsa65Intent(id.publicKey, tamperedIntent, att.signature)).toBe(false);

    // Tamper 1 bit of signature -> MUST fail FIPS 204 verification
    const tamperedSig = new Uint8Array(att.signature);
    tamperedSig[100] ^= 0x01;
    expect(verifyMlDsa65Intent(id.publicKey, intent, tamperedSig)).toBe(false);
  });
});

describe("Aevum Chunked Log Windowing & Agentic Spend-Policy Guardrails", () => {
  test("buildChunkWindows strictly enforces Aevum 1,000-block RPC log ceiling", () => {
    const windows = buildChunkWindows(4_623_300n, 2_850n);
    expect(windows.length).toBe(4);
    for (const w of windows) {
      expect(w.toBlock - w.fromBlock + 1n <= MAX_AEVUM_LOG_SPAN).toBe(true);
      expect(w.toBlock >= w.fromBlock).toBe(true);
    }
  });

  test("evaluateAgentPolicy enforces all deterministic reason codes (0..9)", () => {
    const base = {
      policyActive: true,
      perTxCapTusd8: 100,
      dailyCapTusd8: 150,
      spentTodayTusd8: 40,
      treasuryBalanceTusd8: 500,
      expiryUnix: 1_800_000_000,
      nowUnix: 1_764_600_000,
      allowedRecipient: "0x000000000000000000000000000000000000d00d",
      requirePqAttestation: true,
      agentHasActivePqKey: true,
      pqAttestationHash: toBytes32Label("valid-ml-dsa-65-sig"),
      paymentAlreadySettled: false,
      recipient: "0x000000000000000000000000000000000000d00d",
      amountTusd8: 80,
      paymentId: "PAY-001",
    };

    const ok = evaluateAgentPolicy(base);
    expect(ok.allowed).toBe(true);
    expect(ok.reasonCode).toBe(POLICY_REASON_CODES.OK);
    expect(ok.remainingDailyAfter).toBe(30);
    expect(ok.treasuryAfter).toBe(420);

    expect(evaluateAgentPolicy({ ...base, policyActive: false }).reasonCode).toBe(POLICY_REASON_CODES.POLICY_INACTIVE);
    expect(evaluateAgentPolicy({ ...base, nowUnix: 1_800_000_001 }).reasonCode).toBe(POLICY_REASON_CODES.POLICY_EXPIRED);
    expect(evaluateAgentPolicy({ ...base, recipient: "0x000000000000000000000000000000000000bEEF" }).reasonCode).toBe(
      POLICY_REASON_CODES.RECIPIENT_NOT_ALLOWED
    );
    expect(evaluateAgentPolicy({ ...base, amountTusd8: 105 }).reasonCode).toBe(POLICY_REASON_CODES.EXCEEDS_PER_TX_CAP);
    expect(evaluateAgentPolicy({ ...base, amountTusd8: 100, spentTodayTusd8: 60 }).reasonCode).toBe(
      POLICY_REASON_CODES.EXCEEDS_DAILY_CAP
    );
    expect(evaluateAgentPolicy({ ...base, treasuryBalanceTusd8: 50 }).reasonCode).toBe(
      POLICY_REASON_CODES.INSUFFICIENT_BALANCE
    );
    expect(evaluateAgentPolicy({ ...base, agentHasActivePqKey: false }).reasonCode).toBe(
      POLICY_REASON_CODES.PQ_ATTESTATION_REQUIRED
    );
    expect(evaluateAgentPolicy({ ...base, paymentAlreadySettled: true }).reasonCode).toBe(
      POLICY_REASON_CODES.PAYMENT_ALREADY_SETTLED
    );
    expect(evaluateAgentPolicy({ ...base, amountTusd8: 0 }).reasonCode).toBe(POLICY_REASON_CODES.INVALID_PARAMS);
  });
});
