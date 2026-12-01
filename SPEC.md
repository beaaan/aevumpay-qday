# AevumPay — Technical Specification & Live Gate Audit

**Hackathon:** [Aevum Builder Challenge #1 (DoraHacks / QDay)](https://dorahacks.io/hackathon/qday)  
**Verified Live Audit Date:** 2026-12-01 UTC  
**Target Prize Pool:** 1,500 USDT (1st: $800 · 2nd: $500 · 3rd: $200 + fast-track into mainnet builder program)  
**Submission Deadline:** 2026-12-11 08:00 UTC (Demo Day: 2026-12-15 06:00 UTC; target submit by 2026-12-08)

---

## 1. Live Gate Audit (All Checks PASSED)

| Gate | Live Verification Result (2026-12-01 UTC) | Status |
|---|---|---|
| **Competition** | `buidlsCount: 0` (`hackersCount: 666` registered on DoraHacks) | PASS (Ultra-low) |
| **Eligibility** | Global online hackathon (solo or teams of 2–4; Vietnam eligible) | PASS |
| **Capital Required** | **$0** — QDay Aevum Testnet (`44005`) only (`tQDAY` + `tUSD8` via Discord `/faucet` or `https://faucet.qday.info`) | PASS |
| **Mandatory Deliverables** | Public GitHub repo (`mandatoryGitRepoLink: true`), Demo Video (`mandatoryVideoLink: true`), Aevum testnet contract + `tUSD8` end-to-end payment flow + docs | PASS |
| **Live RPC** | `https://rpc-test.qday.info` → HTTP 200, Chain ID `44005` (`0xabe5`), Block `#4,623,290+`, ~`1.02s` block time, ~`1 gwei` gas (`cdk-erigon/2.0-qday-v2.61.19-validium`) | PASS |
| **Live Explorer** | `https://explorer-test.qday.info` — Blockscout v2 API live (`/api/v2/stats`, `13,673+` addresses) | PASS |
| **Live `tUSD8`** | `0x456569838f1d43009A91ebA4263147Afd7233483` (FiatTokenV2 proxy → impl `0xD6bE708F41b07b2F4A7B48889b8e16626e317597`), 6 decimals, `3,227,400 tUSD8` supply, `1,157+` holders, EIP-712 `name: "tUSD8"`, `version: "2"`, `DOMAIN_SEPARATOR: 0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022` | PASS |
| **EIP-3009 & EIP-2612** | Verified on live implementation bytecode: `receiveWithAuthorization` (`0xef55bec6`), `transferWithAuthorization` (`0xe3ee160e`), `cancelAuthorization` (`0x5a049a70`), `authorizationState` (`0xe94a0102`), `permit` (`0xd505accf`) | PASS |
| **EVM Target Constraint** | **Shanghai EVM only** (`evm_version = "shanghai"` — `PUSH0` supported; Cancun `MCOPY`/`TSTORE`/`TLOAD`/`BLOBHASH` rejected on-chain) | VERIFIED |
| **RPC Log Limit** | `eth_getLogs` capped at **1,000 blocks** per request — chunked scanner (`getLogsChunked`) required | VERIFIED |

---

## 2. Protocol-Native Architecture: **AevumPay**

**One-liner:** Post-Quantum-Attested, Gasless `tUSD8` Agentic Treasury & Milestone Escrow Protocol built natively for **QDay Aevum Testnet (`44005`)**.

AevumPay directly addresses all six official DoraHacks QDay tags (**AI**, **Stablecoin**, **Payments**, **Post-Quantum**, **Solidity**, **Foundry**) and the official Aevum Starter Kit guidance (*"use EIP-3009 with a relayer for gasless UX; write budgets, limits, expiry and revoke into your own contract"*):

### A. Smart Contract: `contracts/src/AevumPayVault.sol` (Solidity `0.8.24`, `evm_version = "shanghai"`)
Zero external runtime dependencies beyond minimal audited ERC-20 / EIP-3009 interfaces (no Cancun opcodes, verified by `scripts/check-shanghai.mjs` + WSL Foundry `forge test` unit & live Aevum fork tests):

1. **Dual-Mode `tUSD8` Milestone Escrow (Standard + Gasless EIP-3009):**
   - `createAndFundEscrow(bytes32 escrowId, address beneficiary, uint256 amount, uint64 deadline, bytes32 memoHash, bytes32 pqAttestationHash)` — standard `approve + transferFrom`.
   - `createAndFundEscrowWithAuthorization(...)` — **gasless buyer UX** via `tUSD8.receiveWithAuthorization(...)` using deterministic contract-bound nonce `escrowAuthNonce(escrowId, payer, beneficiary, amount, deadline)` so a relayer can NEVER replay or redirect funds.
   - `releaseEscrow(bytes32 escrowId, bytes32 pqReleaseAttestation)` — payer releases funds to beneficiary with an on-chain receipt + optional ML-DSA-65 attestation commitment.
   - `refundExpiredEscrow(bytes32 escrowId)` — permissionless or payer-triggered refund after `deadline` passes if unreleased.
   - `cancelEscrowByBeneficiary(bytes32 escrowId)` — beneficiary can voluntarily return funds early.

2. **Agentic Spend-Policy Treasury Vaults (Budgets, Per-Tx Caps, Rolling 24h Limits, Expiry & 1-Tx Revoke):**
   - `depositTreasury(uint256 amount)` & `depositTreasuryWithAuthorization(...)` (gasless EIP-3009 treasury top-up bound to `treasuryAuthNonce(owner, depositNonce)`).
   - `withdrawTreasury(uint256 amount)` — owner retains 100% self-custody at any time.
   - `setAgentPolicy(address agent, uint128 perTxCap, uint128 dailyCap, uint64 expiry, address allowedRecipient, bool requirePqAttestation)` — grants scoped `tUSD8` spend permissions to an AI agent or sub-operator.
   - `revokeAgentPolicy(address agent)` — **1-tx instant revocation**.
   - `executeAgentPayment(address owner, bytes32 paymentId, address recipient, uint256 amount, bytes32 memoHash, bytes32 pqAttestationHash)` — agent settles `tUSD8` directly from owner's vault subject to per-tx cap, rolling UTC daily budget (`block.timestamp / 1 days`), expiry, optional recipient lock, and optional mandatory PQ attestation check; emits deterministic `AgentPaymentSettled` receipt.
   - `previewAgentPayment(...)` — pure/view pre-flight clearance simulator returning `(bool allowed, uint8 reasonCode, uint256 remainingDailyBudget, uint256 ownerBalance)`.

3. **Post-Quantum Dual-Attestation Registry (NIST FIPS 204 ML-DSA-65 Readiness):**
   - `registerPQKey(bytes32 pubKeyHash, uint8 algoId)` — anchors `keccak256(mlDsa65PublicKey)` (`algoId = 1` for NIST FIPS 204 `ML-DSA-65`, `algoId = 2` for `ML-DSA-87`) on-chain for any payer or AI agent.
   - `revokePQKey()` — instant key rotation / revocation.
   - Every escrow funding, escrow release, and agent payment anchors `pqAttestationHash = keccak256(mlDsa65Signature)` in storage and events, enabling independent off-chain verification of the full 3,309-byte ML-DSA-65 signature against the on-chain committed public key hash.

### B. Live QDay Aevum React 19 + TypeScript + `viem` Workbench (`src/`)
- **Live Aevum Network & `tUSD8` Telemetry Bar:** Real-time `https://rpc-test.qday.info` (`eth_chainId`, `eth_blockNumber`, `eth_gasPrice`) + Blockscout `/api/v2/stats` (`average_block_time`, `total_addresses`, `total_transactions`) + live `tUSD8` on-chain reads (`totalSupply`, `version`, `DOMAIN_SEPARATOR`, `decimals`) + EIP-6963 browser wallet discovery + wallet setup checker (`tQDAY` & `tUSD8` balances).
- **Tab 1 — Gasless EIP-3009 Escrow Studio:** Configure a `tUSD8` milestone escrow, compute the exact contract-bound `escrowAuthNonce`, build & sign real EIP-712 `ReceiveWithAuthorization` typed data for `tUSD8` on Chain `44005`, attach a **real NIST FIPS 204 ML-DSA-65** post-quantum dual-attestation (via `@noble/post-quantum/ml-dsa`), verify both signatures independently, and execute live or inspect calldata.
- **Tab 2 — Agentic Spend-Policy Guardrail Simulator:** Interactive AI agent treasury vault builder (per-tx cap, rolling 24h cap, expiry, recipient lock, PQ attestation requirement, 1-tx revoke) with deterministic reason-code clearance checks matching `AevumPayVault.previewAgentPayment(...)`.
- **Tab 3 — Post-Quantum (ML-DSA-65 / FIPS 204) Key & Attestation Lab:** Real browser-native NIST FIPS 204 ML-DSA-65 keygen (1,952 B public key), payment intent signing (3,309 B signature), independent verification, tamper-detection test, and `keccak256` on-chain anchor generator aligned with QDay's ECDSA → Hybrid → Native ML-DSA roadmap.
- **Tab 4 — Chunked On-Chain Activity & Receipt Explorer:** Live 1,000-block chunked `eth_getLogs` scanner querying real recent `tUSD8` `Transfer` and `AuthorizationUsed` events from `https://rpc-test.qday.info` with direct links to `https://explorer-test.qday.info`.

---

## 3. Verification & Quality Bar

1. **Solidity + Shanghai Safety:** WSL Foundry `forge build` (`solc 0.8.24`, `evm_version = "shanghai"`) + `node scripts/check-shanghai.mjs` (0 Cancun opcodes).
2. **Foundry Unit + Live Aevum Fork Tests:**
   - Unit tests (`AevumPayVault.t.sol`): escrow standard & EIP-3009 funding, release, expiry refund, replay protection, agent policy budgets/caps/expiry/revoke/PQ enforcement, reentrancy & edge cases.
   - Live Fork tests (`AevumPayVault.fork.t.sol` against `https://rpc-test.qday.info`): real EIP-3009 `receiveWithAuthorization` settlement against the actual deployed `tUSD8` proxy (`0x456569838f1d43009A91ebA4263147Afd7233483`) on Chain `44005`!
3. **TypeScript Tests (`bun test`):** ML-DSA-65 FIPS 204 real cryptographic sign/verify/tamper tests, EIP-712 `tUSD8` domain separator verification against live on-chain `DOMAIN_SEPARATOR`, chunked log windowing tests, and policy clearance engine tests.
4. **Playwright E2E + `<60s` HD Demo Video:** Desktop `1280×720` & mobile `390×844` zero-overflow check against live QDay Aevum RPC + H.264 `1280×720` `demo/aevumpay-demo.mp4` (`ffmpeg`).
5. **Security Hygiene:** Zero secrets/keys committed; `.wallets/`, `.env*`, `*.key`, `*secret*`, `HANDOFF.md`, `demo/` strictly gitignored.
