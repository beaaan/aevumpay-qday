export const POLICY_REASON_CODES = {
  OK: 0,
  POLICY_INACTIVE: 1,
  POLICY_EXPIRED: 2,
  RECIPIENT_NOT_ALLOWED: 3,
  EXCEEDS_PER_TX_CAP: 4,
  EXCEEDS_DAILY_CAP: 5,
  INSUFFICIENT_BALANCE: 6,
  PQ_ATTESTATION_REQUIRED: 7,
  PAYMENT_ALREADY_SETTLED: 8,
  INVALID_PARAMS: 9,
} as const;

export type PolicyReasonCode = (typeof POLICY_REASON_CODES)[keyof typeof POLICY_REASON_CODES];

export const REASON_LABELS: Record<PolicyReasonCode, { badge: string; detail: string }> = {
  0: { badge: "CLEARED", detail: "All on-chain spend caps, expiry, recipient, and PQ checks passed." },
  1: { badge: "REVOKED / INACTIVE", detail: "Agent policy is inactive or was revoked in 1 tx by treasury owner." },
  2: { badge: "POLICY EXPIRED", detail: "Current timestamp exceeds policy sunset expiry." },
  3: { badge: "RECIPIENT BLOCKED", detail: "Target payee does not match the policy's locked recipient allowlist." },
  4: { badge: "PER-TX CAP EXCEEDED", detail: "Requested tUSD8 amount exceeds single-transaction ceiling." },
  5: { badge: "DAILY CAP EXCEEDED", detail: "Requested tUSD8 amount exceeds remaining rolling 24h UTC budget." },
  6: { badge: "INSUFFICIENT VAULT", detail: "Owner's tUSD8 treasury balance is below the requested payment." },
  7: {
    badge: "PQ ATTESTATION REQUIRED",
    detail: "Policy mandates an active ML-DSA-65 public key anchor + non-zero signature commitment.",
  },
  8: { badge: "DUPLICATE PAYMENT ID", detail: "Payment receipt ID was already settled on-chain (replay blocked)." },
  9: { badge: "INVALID PARAMETERS", detail: "Amount, recipient address, or payment ID must be non-zero." },
};

export interface PolicySimulationInput {
  policyActive: boolean;
  perTxCapTusd8: number;
  dailyCapTusd8: number;
  spentTodayTusd8: number;
  treasuryBalanceTusd8: number;
  expiryUnix: number;
  nowUnix: number;
  allowedRecipient: string; // "" or 0x000...000 = open
  requirePqAttestation: boolean;
  agentHasActivePqKey: boolean;
  pqAttestationHash: string;
  paymentAlreadySettled: boolean;
  recipient: string;
  amountTusd8: number;
  paymentId: string;
}

export interface PolicySimulationResult {
  allowed: boolean;
  reasonCode: PolicyReasonCode;
  badge: string;
  detail: string;
  remainingDailyAfter: number;
  treasuryAfter: number;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO_BYTES32 = "0x0000000000000000000000000000000000000000000000000000000000000000";

/**
 * Exact deterministic TypeScript mirror of AevumPayVault.previewAgentPayment(...).
 */
export function evaluateAgentPolicy(input: PolicySimulationInput): PolicySimulationResult {
  const remainingDaily = Math.max(0, input.dailyCapTusd8 - input.spentTodayTusd8);
  const avail = Math.max(0, input.treasuryBalanceTusd8);

  const fail = (code: PolicyReasonCode): PolicySimulationResult => ({
    allowed: false,
    reasonCode: code,
    badge: REASON_LABELS[code].badge,
    detail: REASON_LABELS[code].detail,
    remainingDailyAfter: remainingDaily,
    treasuryAfter: avail,
  });

  if (
    !(input.amountTusd8 > 0) ||
    !input.recipient ||
    input.recipient.toLowerCase() === ZERO_ADDRESS ||
    !input.paymentId.trim()
  ) {
    return fail(POLICY_REASON_CODES.INVALID_PARAMS);
  }
  if (input.paymentAlreadySettled) {
    return fail(POLICY_REASON_CODES.PAYMENT_ALREADY_SETTLED);
  }
  if (!input.policyActive) {
    return fail(POLICY_REASON_CODES.POLICY_INACTIVE);
  }
  if (input.nowUnix > input.expiryUnix) {
    return fail(POLICY_REASON_CODES.POLICY_EXPIRED);
  }
  const lockedRecipient = input.allowedRecipient.trim().toLowerCase();
  if (lockedRecipient && lockedRecipient !== ZERO_ADDRESS && lockedRecipient !== input.recipient.trim().toLowerCase()) {
    return fail(POLICY_REASON_CODES.RECIPIENT_NOT_ALLOWED);
  }
  if (input.amountTusd8 > input.perTxCapTusd8) {
    return fail(POLICY_REASON_CODES.EXCEEDS_PER_TX_CAP);
  }
  if (input.amountTusd8 > remainingDaily) {
    return fail(POLICY_REASON_CODES.EXCEEDS_DAILY_CAP);
  }
  if (input.amountTusd8 > avail) {
    return fail(POLICY_REASON_CODES.INSUFFICIENT_BALANCE);
  }
  const hasAttest = Boolean(input.pqAttestationHash && input.pqAttestationHash !== ZERO_BYTES32);
  if (input.requirePqAttestation && (!input.agentHasActivePqKey || !hasAttest)) {
    return fail(POLICY_REASON_CODES.PQ_ATTESTATION_REQUIRED);
  }

  return {
    allowed: true,
    reasonCode: POLICY_REASON_CODES.OK,
    badge: REASON_LABELS[0].badge,
    detail: REASON_LABELS[0].detail,
    remainingDailyAfter: Number((remainingDaily - input.amountTusd8).toFixed(6)),
    treasuryAfter: Number((avail - input.amountTusd8).toFixed(6)),
  };
}
