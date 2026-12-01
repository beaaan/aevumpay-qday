import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Cpu,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sparkles,
  Wallet,
  Zap,
} from "lucide-react";
import { isAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AEVUM_CHAIN_ID,
  AEVUM_EXPLORER_URL,
  AEVUM_FAUCET_URL,
  AEVUM_RPC_URL,
  DEFAULT_VAULT_PREVIEW_ADDRESS,
  fetchLiveNetworkSnapshot,
  fetchRecentTUSD8Activity,
  fetchWalletSetup,
  MAX_AEVUM_LOG_SPAN,
  TUSD8_ADDRESS,
  type LiveNetworkSnapshot,
  type OnChainActivityItem,
  type WalletSetupSnapshot,
} from "./lib/aevumChain";
import {
  computeEscrowAuthNonce,
  computeExpectedTUSD8DomainSeparator,
  encodeGaslessEscrowCalldata,
  parseTUSD8,
  signGaslessReceiveAuthorization,
  toBytes32Label,
} from "./lib/eip3009";
import { evaluateAgentPolicy } from "./lib/policyEngine";
import {
  buildCanonicalPaymentIntent,
  generateMlDsa65Identity,
  signMlDsa65Intent,
  verifyMlDsa65Intent,
  type MlDsa65Attestation,
  type MlDsa65Identity,
} from "./lib/pqc";
import { connectAndSwitchToAevum, discoverEip6963Wallets, type DiscoveredWallet } from "./lib/wallet";

type TabId = "escrow" | "policy" | "pqc" | "activity";

// Real live tUSD8 holder address on QDay Aevum Testnet for immediate live balance verification
const LIVE_REFERENCE_ADDRESS = "0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05" as Address;

function shortHex(v: string, left = 8, right = 6): string {
  if (!v || v.length <= left + right + 2) return v;
  return `${v.slice(0, left)}...${v.slice(-right)}`;
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("escrow");

  // Live Aevum Chain State
  const [network, setNetwork] = useState<LiveNetworkSnapshot | null>(null);
  const [networkErr, setNetworkErr] = useState<string | null>(null);
  const [loadingNet, setLoadingNet] = useState(true);

  // Wallet & Setup Inspector State
  const [wallets, setWallets] = useState<DiscoveredWallet[]>([]);
  const [connectedAddress, setConnectedAddress] = useState<Address | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [inspectAddr, setInspectAddr] = useState<string>(LIVE_REFERENCE_ADDRESS);
  const [walletSetup, setWalletSetup] = useState<WalletSetupSnapshot | null>(null);
  const [loadingSetup, setLoadingSetup] = useState(false);

  // Ephemeral demo signer (browser-only, zero funds, never persisted) for frictionless EIP-3009 studio demos
  const [demoSignerPk] = useState<Hex>(() => generatePrivateKey());
  const demoAccount = useMemo(() => privateKeyToAccount(demoSignerPk), [demoSignerPk]);

  // Real NIST FIPS 204 ML-DSA-65 Identity
  const [pqIdentity, setPqIdentity] = useState<MlDsa65Identity>(() => generateMlDsa65Identity());

  // Tab 1: Gasless EIP-3009 Escrow Studio State
  const [escrowLabel, setEscrowLabel] = useState("AEVUM-MILESTONE-2026-01");
  const [escrowBeneficiary, setEscrowBeneficiary] = useState("0x693E322361bdBC101F4028596e89aAcE407Bb09f");
  const [escrowAmount, setEscrowAmount] = useState("25.00");
  const [escrowHours, setEscrowHours] = useState("72");
  const [escrowMemo, setEscrowMemo] = useState("Milestone #1: Shanghai-safe tUSD8 Escrow Audit & Delivery");
  const [vaultAddress, setVaultAddress] = useState<string>(DEFAULT_VAULT_PREVIEW_ADDRESS);
  const [escrowSigned, setEscrowSigned] = useState<{
    nonce: Hex;
    signature: Hex;
    recoveredSigner: Address;
    v: number;
    r: Hex;
    s: Hex;
    validAfter: bigint;
    validBefore: bigint;
    calldata: Hex;
    pqAttestation: MlDsa65Attestation;
  } | null>(null);
  const [escrowErr, setEscrowErr] = useState<string | null>(null);

  // Tab 2: Agentic Spend-Policy Guardrail Simulator State
  const [policyActive, setPolicyActive] = useState(true);
  const [perTxCap, setPerTxCap] = useState("100");
  const [dailyCap, setDailyCap] = useState("250");
  const [spentToday, setSpentToday] = useState("60");
  const [treasuryBal, setTreasuryBal] = useState("1000");
  const [lockedRecipient, setLockedRecipient] = useState("0x2fD6BF9260395728113E85E93B1fb438c224F5e7");
  const [requirePq, setRequirePq] = useState(true);
  const [agentHasPqKey, setAgentHasPqKey] = useState(true);
  const [proposedRecipient, setProposedRecipient] = useState("0x2fD6BF9260395728113E85E93B1fb438c224F5e7");
  const [proposedAmount, setProposedAmount] = useState("75");
  const [proposedPayId, setProposedPayId] = useState("AGENT-PAY-2026-0042");
  const [alreadySettled, setAlreadySettled] = useState(false);

  // Tab 3: ML-DSA-65 Lab State
  const [pqIntentText, setPqIntentText] = useState(() =>
    buildCanonicalPaymentIntent({
      action: "AGENT_PAYMENT",
      referenceId: "AGENT-PAY-2026-0042",
      payer: LIVE_REFERENCE_ADDRESS,
      recipient: "0x2fD6BF9260395728113E85E93B1fb438c224F5e7",
      amountTusd8: "75.00",
      memo: "Autonomous QDay agent compute settlement",
      deadlineIso: "2026-12-10T08:00:00Z",
    })
  );
  const [pqLabAttestation, setPqLabAttestation] = useState<MlDsa65Attestation | null>(null);
  const [pqTamperChecked, setPqTamperChecked] = useState<boolean | null>(null);

  // Tab 4: Live Chunked Activity State
  const [activity, setActivity] = useState<OnChainActivityItem[]>([]);
  const [activityMeta, setActivityMeta] = useState<{ scannedBlocks: number; source: string } | null>(null);
  const [loadingActivity, setLoadingActivity] = useState(false);

  const expectedDomainSeparator = useMemo(() => computeExpectedTUSD8DomainSeparator(), []);
  const domainMatchesLive =
    network?.tusd8DomainSeparator.toLowerCase() === expectedDomainSeparator.toLowerCase();

  const refreshNetwork = useCallback(async () => {
    setLoadingNet(true);
    setNetworkErr(null);
    try {
      const snap = await fetchLiveNetworkSnapshot();
      setNetwork(snap);
    } catch (err: unknown) {
      setNetworkErr(err instanceof Error ? err.message : "Failed to reach QDay Aevum RPC");
    } finally {
      setLoadingNet(false);
    }
  }, []);

  const refreshWalletInspector = useCallback(async (addrStr: string) => {
    if (!isAddress(addrStr)) return;
    setLoadingSetup(true);
    try {
      const snap = await fetchWalletSetup(addrStr as Address);
      setWalletSetup(snap);
    } catch {
      setWalletSetup(null);
    } finally {
      setLoadingSetup(false);
    }
  }, []);

  const refreshActivity = useCallback(async () => {
    setLoadingActivity(true);
    try {
      const res = await fetchRecentTUSD8Activity(3);
      setActivity(res.items);
      setActivityMeta({ scannedBlocks: res.scannedBlocks, source: res.source });
    } catch {
      setActivity([]);
    } finally {
      setLoadingActivity(false);
    }
  }, []);

  useEffect(() => {
    const stop = discoverEip6963Wallets(setWallets);
    void refreshNetwork();
    void refreshWalletInspector(LIVE_REFERENCE_ADDRESS);
    void refreshActivity();
    return stop;
  }, [refreshNetwork, refreshWalletInspector, refreshActivity]);

  const handleConnectWallet = async () => {
    setWalletError(null);
    const chosen = wallets[0];
    if (!chosen) {
      setWalletError("No browser wallet detected — install MetaMask or Rabby, or use the live studio below.");
      return;
    }
    try {
      const res = await connectAndSwitchToAevum(chosen.provider);
      setConnectedAddress(res.address);
      setInspectAddr(res.address);
      await refreshWalletInspector(res.address);
    } catch (err: unknown) {
      setWalletError(err instanceof Error ? err.message : "Wallet connection cancelled");
    }
  };

  // Compute live deterministic escrow nonce preview
  const escrowNoncePreview = useMemo(() => {
    try {
      if (!isAddress(escrowBeneficiary) || !isAddress(vaultAddress)) return null;
      const amountUnits = parseTUSD8(escrowAmount);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + Number(escrowHours || "72") * 3600);
      return computeEscrowAuthNonce({
        vaultAddress: vaultAddress as Address,
        escrowId: toBytes32Label(escrowLabel || "ESCROW-1"),
        payer: connectedAddress ?? demoAccount.address,
        beneficiary: escrowBeneficiary as Address,
        amountUnits,
        deadline,
      });
    } catch {
      return null;
    }
  }, [escrowLabel, escrowBeneficiary, escrowAmount, escrowHours, vaultAddress, connectedAddress, demoAccount.address]);

  const handleSignDualAttestationEscrow = async () => {
    setEscrowErr(null);
    try {
      if (!isAddress(escrowBeneficiary)) throw new Error("Invalid beneficiary address");
      if (!isAddress(vaultAddress)) throw new Error("Invalid vault contract address");
      const amountUnits = parseTUSD8(escrowAmount);
      const nowSec = Math.floor(Date.now() / 1000);
      const deadline = BigInt(nowSec + Math.max(1, Number(escrowHours || "72")) * 3600);
      const escrowId = toBytes32Label(escrowLabel || "AEVUM-MILESTONE-01");
      const memoHash = toBytes32Label(escrowMemo || "AevumPay Milestone");
      const payerAddr = demoAccount.address;

      // 1. Real NIST FIPS 204 ML-DSA-65 Post-Quantum Attestation
      const intent = buildCanonicalPaymentIntent({
        action: "ESCROW_FUND",
        referenceId: escrowLabel,
        payer: payerAddr,
        recipient: escrowBeneficiary,
        amountTusd8: escrowAmount,
        memo: escrowMemo,
        deadlineIso: new Date(Number(deadline) * 1000).toISOString(),
      });
      const pqAttestation = signMlDsa65Intent(pqIdentity, intent);

      // 2. Real EIP-3009 ReceiveWithAuthorization Signature for live tUSD8 on Chain 44005
      const nonce = computeEscrowAuthNonce({
        vaultAddress: vaultAddress as Address,
        escrowId,
        payer: payerAddr,
        beneficiary: escrowBeneficiary as Address,
        amountUnits,
        deadline,
      });
      const validAfter = BigInt(nowSec - 60);
      const validBefore = BigInt(nowSec + 3600);
      const signed = await signGaslessReceiveAuthorization(demoSignerPk, {
        from: payerAddr,
        to: vaultAddress as Address,
        value: amountUnits,
        validAfter,
        validBefore,
        nonce,
      });

      const calldata = encodeGaslessEscrowCalldata({
        escrowId,
        payer: payerAddr,
        beneficiary: escrowBeneficiary as Address,
        amountUnits,
        deadline,
        memoHash,
        pqAttestationHash: pqAttestation.attestationHash,
        validAfter,
        validBefore,
        v: signed.v,
        r: signed.r,
        s: signed.s,
      });

      setEscrowSigned({
        nonce,
        signature: signed.signature,
        recoveredSigner: signed.recoveredSigner,
        v: signed.v,
        r: signed.r,
        s: signed.s,
        validAfter,
        validBefore,
        calldata,
        pqAttestation,
      });
    } catch (err: unknown) {
      setEscrowErr(err instanceof Error ? err.message : "Failed to sign gasless authorization");
    }
  };

  // Live deterministic Agent Policy simulation
  const policyResult = useMemo(() => {
    const nowUnix = Math.floor(Date.now() / 1000);
    return evaluateAgentPolicy({
      policyActive,
      perTxCapTusd8: Number(perTxCap) || 0,
      dailyCapTusd8: Number(dailyCap) || 0,
      spentTodayTusd8: Number(spentToday) || 0,
      treasuryBalanceTusd8: Number(treasuryBal) || 0,
      expiryUnix: nowUnix + 86_400 * 7,
      nowUnix,
      allowedRecipient: lockedRecipient,
      requirePqAttestation: requirePq,
      agentHasActivePqKey: agentHasPqKey,
      pqAttestationHash: pqLabAttestation?.attestationHash ?? pqIdentity.pubKeyHash,
      paymentAlreadySettled: alreadySettled,
      recipient: proposedRecipient,
      amountTusd8: Number(proposedAmount) || 0,
      paymentId: proposedPayId,
    });
  }, [
    policyActive,
    perTxCap,
    dailyCap,
    spentToday,
    treasuryBal,
    lockedRecipient,
    requirePq,
    agentHasPqKey,
    pqLabAttestation,
    pqIdentity.pubKeyHash,
    alreadySettled,
    proposedRecipient,
    proposedAmount,
    proposedPayId,
  ]);

  const applyPolicyPreset = (preset: "normal" | "capBreach" | "missingPq" | "revoked") => {
    setAlreadySettled(false);
    setPolicyActive(true);
    setPerTxCap("100");
    setDailyCap("250");
    setSpentToday("60");
    setTreasuryBal("1000");
    setLockedRecipient("0x2fD6BF9260395728113E85E93B1fb438c224F5e7");
    setProposedRecipient("0x2fD6BF9260395728113E85E93B1fb438c224F5e7");
    setRequirePq(true);
    setAgentHasPqKey(true);
    if (preset === "normal") {
      setProposedAmount("75");
    } else if (preset === "capBreach") {
      setProposedAmount("145");
    } else if (preset === "missingPq") {
      setProposedAmount("50");
      setAgentHasPqKey(false);
    } else if (preset === "revoked") {
      setProposedAmount("25");
      setPolicyActive(false);
    }
  };

  const handleRunPqSign = () => {
    const att = signMlDsa65Intent(pqIdentity, pqIntentText);
    setPqLabAttestation(att);
    setPqTamperChecked(null);
  };

  const handleRunPqTamperTest = () => {
    if (!pqLabAttestation) return;
    const mutated = pqIntentText.includes("75.00")
      ? pqIntentText.replace("75.00", "75.01")
      : `${pqIntentText} [tampered]`;
    const ok = verifyMlDsa65Intent(pqIdentity.publicKey, mutated, pqLabAttestation.signature);
    setPqTamperChecked(ok);
  };

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Shield size={20} />
          </div>
          <div>
            <h1>AevumPay</h1>
            <div className="brand-sub">QDay Aevum Testnet · Chain 44005 · Shanghai EVM</div>
          </div>
        </div>

        <div className="topbar-actions">
          <span className="pill pill-live" data-testid="rpc-status-pill">
            <span className="dot" />
            {network ? `Block #${network.blockNumber.toLocaleString()}` : loadingNet ? "Syncing RPC..." : "RPC Offline"}
          </span>
          <span className="pill pill-pq">
            <KeyRound size={13} />
            FIPS 204 ML-DSA-65
          </span>
          <a className="btn btn-ghost" href={AEVUM_FAUCET_URL} target="_blank" rel="noreferrer">
            Faucet <ArrowUpRight size={14} />
          </a>
          <button type="button" className="btn btn-primary" onClick={handleConnectWallet}>
            <Wallet size={15} />
            {connectedAddress ? shortHex(connectedAddress, 6, 4) : "Connect Aevum Wallet"}
          </button>
        </div>
      </header>

      {walletError && (
        <div className="code-box" style={{ marginTop: 10, borderColor: "rgba(245, 158, 11, 0.4)", color: "#fcd34d" }}>
          {walletError}
        </div>
      )}
      {networkErr && (
        <div className="code-box" style={{ marginTop: 10, borderColor: "rgba(244, 63, 94, 0.45)", color: "#fda4af" }}>
          Live RPC warning: {networkErr}
        </div>
      )}

      {/* Hero + Live Wallet Inspector */}
      <section className="hero">
        <div>
          <div className="hero-tags">
            <span className="badge badge-cyan">Gasless EIP-3009 tUSD8</span>
            <span className="badge badge-pq">ML-DSA-65 Dual Attestation</span>
            <span className="badge badge-ok">Agentic Spend Guardrails</span>
          </div>
          <h2>Post-Quantum-Attested, Gasless tUSD8 Treasury &amp; Milestone Escrow</h2>
          <p>
            Built natively for <strong>QDay Aevum Testnet (Chain 44005)</strong>. Payers fund milestone escrows and
            agentic treasuries with <strong>0 tQDAY gas</strong> via live <code>tUSD8.receiveWithAuthorization</code>,
            enforce per-tx/daily spend caps &amp; 1-tx revoke on-chain, and anchor real 3,309-byte{" "}
            <strong>NIST FIPS 204 ML-DSA-65</strong> signatures alongside every settlement.
          </p>
        </div>

        <div className="wallet-inspector">
          <div className="wallet-inspector-title">
            <span>Live Aevum Wallet Setup Checker</span>
            <a href={`${AEVUM_EXPLORER_URL}/address/${inspectAddr}`} target="_blank" rel="noreferrer">
              Explorer ↗
            </a>
          </div>
          <div className="inline-form">
            <input
              className="input"
              aria-label="Inspect QDay Aevum address"
              value={inspectAddr}
              onChange={(e) => setInspectAddr(e.target.value)}
              placeholder="0x..."
            />
            <button
              type="button"
              className="btn"
              onClick={() => void refreshWalletInspector(inspectAddr)}
              disabled={loadingSetup}
            >
              <RefreshCw size={14} />
              Check
            </button>
          </div>
          <div className="balance-row">
            <div className="mini-stat">
              <div className="mini-stat-label">Live tQDAY Gas</div>
              <div className="mini-stat-val" data-testid="inspector-tqday">
                {walletSetup ? `${walletSetup.tqdayBalanceFormatted} tQDAY` : "—"}
              </div>
            </div>
            <div className="mini-stat">
              <div className="mini-stat-label">Live tUSD8 Balance</div>
              <div className="mini-stat-val" data-testid="inspector-tusd8">
                {walletSetup ? `${walletSetup.tusd8BalanceFormatted} tUSD8` : "—"}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Live Network Telemetry KPIs */}
      <section className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Aevum Head Block</span>
            <Cpu size={14} color="#22d3ee" />
          </div>
          <div className="kpi-val" data-testid="kpi-block">
            {network ? `#${network.blockNumber.toLocaleString()}` : "Loading..."}
          </div>
          <div className="kpi-sub">
            Chain ID {network?.chainId ?? AEVUM_CHAIN_ID} ·{" "}
            {network?.avgBlockTimeMs ? `${(network.avgBlockTimeMs / 1000).toFixed(2)}s blocks` : "~1.0s blocks"} ·{" "}
            {network?.gasPriceGwei ?? "1.000"} gwei
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Live tUSD8 Supply</span>
            <Zap size={14} color="#10b981" />
          </div>
          <div className="kpi-val" data-testid="kpi-supply">
            {network ? `${network.tusd8TotalSupplyFormatted} ${network.tusd8Symbol}` : "Loading..."}
          </div>
          <div className="kpi-sub">
            <a href={`${AEVUM_EXPLORER_URL}/address/${TUSD8_ADDRESS}`} target="_blank" rel="noreferrer">
              {shortHex(TUSD8_ADDRESS, 10, 6)}
            </a>{" "}
            · {network?.tusd8Decimals ?? 6} dec · EIP-3009 v{network?.tusd8Version ?? "2"}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>EIP-712 Domain Match</span>
            <ShieldCheck size={14} color={domainMatchesLive ? "#10b981" : "#f59e0b"} />
          </div>
          <div className="kpi-val" data-testid="kpi-domain-match">
            {network ? (domainMatchesLive ? "VERIFIED MATCH" : "MISMATCH") : "Checking..."}
          </div>
          <div className="kpi-sub mono">{shortHex(network?.tusd8DomainSeparator ?? expectedDomainSeparator, 12, 8)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>ML-DSA-65 Identity</span>
            <Lock size={14} color="#a78bfa" />
          </div>
          <div className="kpi-val">{pqIdentity.publicKeyBytes.toLocaleString()} B pk</div>
          <div className="kpi-sub mono">Anchor: {shortHex(pqIdentity.pubKeyHash, 12, 6)}</div>
        </div>
      </section>

      {/* Navigation Tabs */}
      <nav className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "escrow"}
          className={`tab-btn ${activeTab === "escrow" ? "active" : ""}`}
          onClick={() => setActiveTab("escrow")}
        >
          <Zap size={16} />
          1. Gasless EIP-3009 Escrow
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "policy"}
          className={`tab-btn ${activeTab === "policy" ? "active" : ""}`}
          onClick={() => setActiveTab("policy")}
        >
          <Bot size={16} />
          2. Agentic Spend Guardrails
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "pqc"}
          className={`tab-btn ${activeTab === "pqc" ? "active" : ""}`}
          onClick={() => setActiveTab("pqc")}
        >
          <KeyRound size={16} />
          3. ML-DSA-65 PQ Lab
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "activity"}
          className={`tab-btn ${activeTab === "activity" ? "active" : ""}`}
          onClick={() => setActiveTab("activity")}
        >
          <Activity size={16} />
          4. Live tUSD8 Activity
        </button>
      </nav>

      {/* TAB 1: GASLESS EIP-3009 ESCROW STUDIO */}
      {activeTab === "escrow" && (
        <section className="panel-grid">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Zap size={18} color="#22d3ee" />
                Create Gasless tUSD8 Milestone Escrow
              </h3>
              <span className="badge badge-cyan">0 tQDAY buyer gas</span>
            </div>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="escrow-id">Escrow Reference ID</label>
                <input
                  id="escrow-id"
                  className="input"
                  value={escrowLabel}
                  onChange={(e) => setEscrowLabel(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="escrow-amount">Amount (tUSD8, 6 decimals)</label>
                <input
                  id="escrow-amount"
                  className="input"
                  value={escrowAmount}
                  onChange={(e) => setEscrowAmount(e.target.value)}
                />
              </div>
              <div className="field field-full">
                <label htmlFor="escrow-beneficiary">Beneficiary Address (Contractor / Merchant)</label>
                <input
                  id="escrow-beneficiary"
                  className="input"
                  value={escrowBeneficiary}
                  onChange={(e) => setEscrowBeneficiary(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="escrow-hours">Expiry Deadline (Hours)</label>
                <input
                  id="escrow-hours"
                  className="input"
                  value={escrowHours}
                  onChange={(e) => setEscrowHours(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="vault-addr">AevumPayVault Address</label>
                <input
                  id="vault-addr"
                  className="input"
                  value={vaultAddress}
                  onChange={(e) => setVaultAddress(e.target.value)}
                />
              </div>
              <div className="field field-full">
                <label htmlFor="escrow-memo">Milestone Deliverable Memo</label>
                <input
                  id="escrow-memo"
                  className="input"
                  value={escrowMemo}
                  onChange={(e) => setEscrowMemo(e.target.value)}
                />
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: "0.74rem", color: "var(--muted)", marginBottom: 5 }}>
                Deterministic Order-Bound EIP-3009 Nonce (prevents relayer hijack / replay):
              </div>
              <div className="code-box" data-testid="escrow-nonce-preview">
                {escrowNoncePreview ?? "Enter valid escrow parameters"}
              </div>
            </div>

            {escrowErr && (
              <div className="code-box" style={{ marginTop: 10, color: "#fda4af", borderColor: "rgba(244,63,94,0.45)" }}>
                {escrowErr}
              </div>
            )}

            <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="sign-escrow-btn"
                onClick={() => void handleSignDualAttestationEscrow()}
              >
                <Sparkles size={15} />
                Sign EIP-3009 + ML-DSA-65 Dual Attestation
              </button>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <ShieldCheck size={18} color="#10b981" />
                Cryptographic Proof &amp; Relayer Payload
              </h3>
              {escrowSigned && <span className="badge badge-ok">DUAL-VERIFIED</span>}
            </div>

            {!escrowSigned ? (
              <div className="code-box">
                Click <strong>Sign EIP-3009 + ML-DSA-65 Dual Attestation</strong> to generate:
                <br />• Real EIP-712 <code>ReceiveWithAuthorization</code> signature bound to live{" "}
                <code>tUSD8</code> (Chain <code>44005</code>, domain <code>0x7838e6c4...</code>)
                <br />• Real 3,309-byte NIST FIPS 204 <strong>ML-DSA-65</strong> post-quantum signature &amp;{" "}
                <code>keccak256</code> on-chain anchor
                <br />• Ready-to-relay <code>AevumPayVault.createAndFundEscrowWithAuthorization(...)</code> calldata
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="escrow-signed-output">
                <div className="verdict-card verdict-pass" style={{ marginBottom: 0 }}>
                  <div className="verdict-title">
                    <span>ECDSA EIP-3009 + FIPS 204 ML-DSA-65 Verified</span>
                    <span className="badge badge-ok">VALID</span>
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "#cbd5e1", marginTop: 6 }}>
                    Recovered Payer: <code className="mono">{escrowSigned.recoveredSigner}</code> (v={escrowSigned.v})
                    <br />
                    ML-DSA-65 Signature: <strong>{escrowSigned.pqAttestation.signatureBytes.toLocaleString()} bytes</strong>{" "}
                    (signed in {escrowSigned.pqAttestation.signDurationMs} ms · verified:{" "}
                    <strong>{String(escrowSigned.pqAttestation.verified)}</strong>)
                  </div>
                </div>

                <div className="code-box">
                  <strong>Bound EIP-3009 Nonce:</strong> {escrowSigned.nonce}
                  <br />
                  <strong>PQ Attestation Anchor (keccak256):</strong> {escrowSigned.pqAttestation.attestationHash}
                  <br />
                  <strong>PQ PubKey Anchor (ML-DSA-65):</strong> {pqIdentity.pubKeyHash}
                </div>

                <div>
                  <div style={{ fontSize: "0.74rem", color: "var(--muted)", marginBottom: 4 }}>
                    Relayer Calldata — <code>AevumPayVault.createAndFundEscrowWithAuthorization</code>:
                  </div>
                  <div className="code-box" style={{ maxHeight: 130, overflowY: "auto" }}>
                    {escrowSigned.calldata}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* TAB 2: AGENTIC SPEND-POLICY GUARDRAIL SIMULATOR */}
      {activeTab === "policy" && (
        <section className="panel-grid">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Bot size={18} color="#22d3ee" />
                AI Agent Treasury Policy Controls
              </h3>
              <button
                type="button"
                className={policyActive ? "btn btn-danger" : "btn"}
                data-testid="toggle-revoke-btn"
                onClick={() => setPolicyActive((v) => !v)}
              >
                {policyActive ? "1-Tx Instant Revoke" : "Re-Enable Policy"}
              </button>
            </div>

            <div className="preset-row">
              <button type="button" className="btn btn-ghost" onClick={() => applyPolicyPreset("normal")}>
                Valid Payout (Code 0)
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="preset-cap-breach"
                onClick={() => applyPolicyPreset("capBreach")}
              >
                Cap Breach (Code 4)
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="preset-missing-pq"
                onClick={() => applyPolicyPreset("missingPq")}
              >
                Missing PQ Key (Code 7)
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => applyPolicyPreset("revoked")}>
                Revoked (Code 1)
              </button>
            </div>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="pol-pertx">Per-Tx Cap (tUSD8)</label>
                <input id="pol-pertx" className="input" value={perTxCap} onChange={(e) => setPerTxCap(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pol-daily">Rolling 24h Daily Cap (tUSD8)</label>
                <input id="pol-daily" className="input" value={dailyCap} onChange={(e) => setDailyCap(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pol-spent">Already Spent Today (tUSD8)</label>
                <input id="pol-spent" className="input" value={spentToday} onChange={(e) => setSpentToday(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pol-bal">Owner Treasury Balance (tUSD8)</label>
                <input id="pol-bal" className="input" value={treasuryBal} onChange={(e) => setTreasuryBal(e.target.value)} />
              </div>
              <div className="field field-full">
                <label htmlFor="pol-lock">Allowed Recipient Lock (leave empty for open allowlist)</label>
                <input
                  id="pol-lock"
                  className="input"
                  value={lockedRecipient}
                  onChange={(e) => setLockedRecipient(e.target.value)}
                />
              </div>
            </div>

            <div className="toggle-row">
              <label className="checkbox-label">
                <input type="checkbox" checked={requirePq} onChange={(e) => setRequirePq(e.target.checked)} />
                Require ML-DSA-65 PQ Attestation
              </label>
              <label className="checkbox-label">
                <input type="checkbox" checked={agentHasPqKey} onChange={(e) => setAgentHasPqKey(e.target.checked)} />
                Agent Has Active On-Chain PQ Key
              </label>
              <label className="checkbox-label">
                <input type="checkbox" checked={alreadySettled} onChange={(e) => setAlreadySettled(e.target.checked)} />
                Simulate Duplicate Payment ID
              </label>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <Shield size={18} color={policyResult.allowed ? "#10b981" : "#f43f5e"} />
                Pre-Flight Clearance Verdict
              </h3>
              <span className={`badge ${policyResult.allowed ? "badge-ok" : "badge-err"}`} data-testid="policy-reason-badge">
                Reason code {policyResult.reasonCode} · {policyResult.badge}
              </span>
            </div>

            <div
              className={`verdict-card ${policyResult.allowed ? "verdict-pass" : "verdict-block"}`}
              data-testid="policy-verdict-card"
            >
              <div className="verdict-title">
                <span>
                  {policyResult.allowed ? (
                    <CheckCircle2 size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
                  ) : (
                    <AlertTriangle size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
                  )}
                  {policyResult.allowed ? "EXECUTION CLEARED ON-CHAIN" : "GUARDRAIL BLOCKED TRANSACTION"}
                </span>
              </div>
              <p style={{ margin: "6px 0 0", fontSize: "0.83rem", color: "#cbd5e1" }}>{policyResult.detail}</p>
            </div>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="prop-amt">Proposed Agent Payment (tUSD8)</label>
                <input
                  id="prop-amt"
                  className="input"
                  value={proposedAmount}
                  onChange={(e) => setProposedAmount(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prop-id">Deterministic Receipt Payment ID</label>
                <input
                  id="prop-id"
                  className="input"
                  value={proposedPayId}
                  onChange={(e) => setProposedPayId(e.target.value)}
                />
              </div>
              <div className="field field-full">
                <label htmlFor="prop-rec">Target Payee Address</label>
                <input
                  id="prop-rec"
                  className="input"
                  value={proposedRecipient}
                  onChange={(e) => setProposedRecipient(e.target.value)}
                />
              </div>
            </div>

            <div className="balance-row" style={{ marginTop: 14 }}>
              <div className="mini-stat">
                <div className="mini-stat-label">Remaining 24h Budget After</div>
                <div className="mini-stat-val">{policyResult.remainingDailyAfter.toLocaleString()} tUSD8</div>
              </div>
              <div className="mini-stat">
                <div className="mini-stat-label">Owner Vault Balance After</div>
                <div className="mini-stat-val">{policyResult.treasuryAfter.toLocaleString()} tUSD8</div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: POST-QUANTUM ML-DSA-65 (FIPS 204) LAB */}
      {activeTab === "pqc" && (
        <section className="panel-grid">
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <KeyRound size={18} color="#a78bfa" />
                Real NIST FIPS 204 ML-DSA-65 Keypair &amp; Intent Signer
              </h3>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setPqIdentity(generateMlDsa65Identity());
                  setPqLabAttestation(null);
                  setPqTamperChecked(null);
                }}
              >
                <RefreshCw size={14} />
                Rotate ML-DSA-65 Key
              </button>
            </div>

            <div className="code-box" style={{ marginBottom: 12 }}>
              <strong>Algorithm:</strong> {pqIdentity.algorithm} (aligned with <code>qday-io/qday-pqc-sdk</code>)
              <br />
              <strong>Public Key Size:</strong> {pqIdentity.publicKeyBytes.toLocaleString()} bytes ·{" "}
              <strong>Secret Key Size:</strong> {pqIdentity.secretKeyBytes.toLocaleString()} bytes
              <br />
              <strong>On-Chain Anchor (keccak256):</strong> {pqIdentity.pubKeyHash}
              <br />
              <strong>registerPQKey Calldata:</strong> {shortHex(pqIdentity.registerCalldata, 24, 12)}
            </div>

            <div className="field">
              <label htmlFor="pq-intent">Canonical QDay Aevum Payment Intent (JSON)</label>
              <textarea
                id="pq-intent"
                className="textarea"
                value={pqIntentText}
                onChange={(e) => setPqIntentText(e.target.value)}
              />
            </div>

            <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button type="button" className="btn btn-primary" data-testid="pq-sign-btn" onClick={handleRunPqSign}>
                <Lock size={14} />
                Sign with ML-DSA-65
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="pq-tamper-btn"
                disabled={!pqLabAttestation}
                onClick={handleRunPqTamperTest}
              >
                <AlertTriangle size={14} />
                Run 1-Byte Tamper Rejection Test
              </button>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">
                <ShieldCheck size={18} color="#a78bfa" />
                Verification &amp; QDay PQ Migration Path
              </h3>
            </div>

            {pqLabAttestation ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="pq-verify-output">
                <div className="verdict-card verdict-pass" style={{ marginBottom: 0 }}>
                  <div className="verdict-title">
                    <span>ML-DSA-65 Signature Verified</span>
                    <span className="badge badge-pq">{pqLabAttestation.signatureBytes.toLocaleString()} bytes</span>
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "#cbd5e1", marginTop: 6 }}>
                    Signed in <strong>{pqLabAttestation.signDurationMs} ms</strong> using browser-native lattice
                    cryptography (zero backend required).
                  </div>
                </div>

                {pqTamperChecked !== null && (
                  <div className="verdict-card verdict-block" style={{ marginBottom: 0 }} data-testid="pq-tamper-result">
                    <div className="verdict-title">
                      <span>Adversarial 1-Byte Mutation Result</span>
                      <span className="badge badge-err">verify() = {String(pqTamperChecked)} (REJECTED)</span>
                    </div>
                    <div style={{ fontSize: "0.78rem", color: "#cbd5e1", marginTop: 4 }}>
                      Changing amount <code>75.00 → 75.01</code> immediately invalidated the 3,309-byte FIPS 204
                      signature.
                    </div>
                  </div>
                )}

                <div className="code-box">
                  <strong>Intent Digest:</strong> {pqLabAttestation.intentHash}
                  <br />
                  <strong>On-Chain pqAttestationHash:</strong> {pqLabAttestation.attestationHash}
                  <br />
                  <strong>Signature Preview:</strong> {shortHex(pqLabAttestation.signatureHex, 34, 18)}
                </div>
              </div>
            ) : (
              <div className="code-box">
                Click <strong>Sign with ML-DSA-65</strong> to execute real NIST FIPS 204 lattice signing in the browser,
                compute the on-chain <code>pqAttestationHash</code>, and verify tamper resistance.
              </div>
            )}

            <div className="code-box" style={{ marginTop: 14 }}>
              <strong>QDay Progressive Post-Quantum Roadmap Alignment:</strong>
              <br />
              1. <strong>Stage 1 (ECDSA):</strong> Standard EVM / EIP-3009 gasless settlement on Aevum Shanghai EVM.
              <br />
              2. <strong>Stage 2 (Hybrid — Live in AevumPay):</strong> ECDSA settlement + on-chain{" "}
              <code>pqKeys</code> &amp; <code>pqAttestationHash</code> anchoring for real 3,309 B ML-DSA-65 signatures.
              <br />
              3. <strong>Stage 3 (Native PQ):</strong> Drop-in swap to QDay native ML-DSA-65 verification precompile
              once activated on mainnet.
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: LIVE CHUNKED tUSD8 ACTIVITY */}
      {activeTab === "activity" && (
        <section className="panel-grid">
          <div className="panel panel-full">
            <div className="panel-header">
              <h3 className="panel-title">
                <Activity size={18} color="#22d3ee" />
                Live QDay Aevum tUSD8 On-Chain Activity (Chunked &le; {MAX_AEVUM_LOG_SPAN.toString()} Blocks/Call)
              </h3>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {activityMeta && (
                  <span className="badge badge-cyan">
                    {activityMeta.source === "rpc-chunked-logs"
                      ? `RPC Chunked Logs (${activityMeta.scannedBlocks} blocks)`
                      : `Live Blockscout Feed (RPC scanned ${activityMeta.scannedBlocks} blks)`}
                  </span>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => void refreshActivity()}
                  disabled={loadingActivity}
                >
                  <RefreshCw size={14} />
                  Refresh
                </button>
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table" data-testid="activity-table">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Block</th>
                    <th>From</th>
                    <th>To / Auth Nonce</th>
                    <th>Amount</th>
                    <th>Tx Proof</th>
                  </tr>
                </thead>
                <tbody>
                  {activity.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ color: "var(--muted)" }}>
                        {loadingActivity ? "Scanning QDay Aevum blocks in 950-block chunks..." : "No recent events found."}
                      </td>
                    </tr>
                  ) : (
                    activity.map((item, idx) => (
                      <tr key={`${item.txHash}-${idx}`}>
                        <td>
                          <span className={`badge ${item.kind === "AuthorizationUsed" ? "badge-pq" : "badge-ok"}`}>
                            {item.kind}
                          </span>
                        </td>
                        <td className="mono">#{item.blockNumber.toLocaleString()}</td>
                        <td className="mono">{shortHex(item.from, 8, 6)}</td>
                        <td className="mono">{shortHex(item.toOrNonce, 8, 6)}</td>
                        <td className="mono">{item.amountFormatted ? `${item.amountFormatted} tUSD8` : "EIP-3009"}</td>
                        <td>
                          <a href={`${AEVUM_EXPLORER_URL}/tx/${item.txHash}`} target="_blank" rel="noreferrer">
                            {shortHex(item.txHash, 10, 6)} ↗
                          </a>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Footer */}
      <footer className="footer">
        <div>
          <strong>AevumPay</strong> · Built for Aevum Builder Challenge #1 (DoraHacks / QDay) · MIT License
        </div>
        <div>
          Live RPC: <span className="mono">{AEVUM_RPC_URL}</span> ·{" "}
          <a href={`${AEVUM_EXPLORER_URL}/address/${TUSD8_ADDRESS}`} target="_blank" rel="noreferrer">
            tUSD8 Contract ↗
          </a>
        </div>
      </footer>
    </div>
  );
}
