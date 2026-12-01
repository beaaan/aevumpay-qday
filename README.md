# AevumPay — Post-Quantum-Attested, Gasless `tUSD8` Agentic Treasury & Milestone Escrow

Built for **[Aevum Builder Challenge #1 (DoraHacks / QDay)](https://dorahacks.io/hackathon/qday)** on the **QDay Aevum Testnet (Chain ID `44005`)**.

**AevumPay** is a protocol-native, non-custodial stablecoin payments and agentic treasury workbench engineered for QDay's core thesis: **gasless `tUSD8` human + AI-agent commerce** with a **progressive NIST FIPS 204 post-quantum (ML-DSA-65) migration path**, compiled strictly for QDay Aevum's **Shanghai EVM**.

---

## Why AevumPay?

Modern stablecoin payments and autonomous AI agents face three real production bottlenecks on EVM L2s:
1. **Gas Friction for Payers:** Requiring buyers or treasury operators to hold native gas (`tQDAY`) before funding an invoice kills conversion. AevumPay uses live **`tUSD8` EIP-3009 (`receiveWithAuthorization`)** with deterministic, parameter-bound nonces so payers sign off-chain with **0 `tQDAY` gas** and relayers can never hijack or replay funds.
2. **Unbounded AI Agent Spend Risk:** Giving an AI agent a raw EOA private key exposes the entire treasury. AevumPay embeds **per-tx caps, rolling 24h UTC daily budgets, expiry timestamps, optional payee allowlists, deterministic receipt IDs, and 1-tx instant revocation** directly on-chain in `AevumPayVault.sol`.
3. **Post-Quantum Migration Gap ("Harvest Now, Forge Later"):** QDay is built to migrate from classical ECDSA toward **NIST FIPS 204 ML-DSA-65** (aligned with `qday-io/qday-pqc-sdk`). AevumPay ships **real browser-native ML-DSA-65 cryptography** (`@noble/post-quantum/ml-dsa`, `1,952 B` public keys, `3,309 B` signatures) paired with an on-chain **PQ Identity Registry (`pqKeys`)** and **`pqAttestationHash` anchoring** on every escrow funding, release, and agent payment.

---

## Verified Live QDay Aevum Testnet Configuration

| Parameter | Verified Value |
|---|---|
| **Network** | QDay Aevum Testnet |
| **Chain ID** | `44005` (`0xabe5`) |
| **RPC Endpoint** | `https://rpc-test.qday.info` |
| **Block Explorer** | `https://explorer-test.qday.info` |
| **Testnet Faucet** | `https://faucet.qday.info` (and QDay Discord `/faucet`) |
| **EVM Target** | **Shanghai** (`solc 0.8.24`, `evm_version = "shanghai"` — zero Cancun opcodes) |
| **Live `tUSD8` Proxy** | `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-3009 + EIP-2612) |
| **Live `tUSD8` Implementation** | `0xD6bE708F41b07b2F4A7B48889b8e16626e317597` |
| **Live `tUSD8` EIP-712 Domain** | `name: "tUSD8"`, `version: "2"`, `chainId: 44005`, `DOMAIN_SEPARATOR: 0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022` |
| **RPC `eth_getLogs` Limit** | 1,000 blocks/call — handled automatically by `buildChunkWindows` (`<= 950` blocks/chunk) |

---

## System Architecture

```mermaid
flowchart LR
    Payer["Payer / Treasury Owner\n(MetaMask / Rabby / EIP-6963)"] -->|"1. EIP-712 ReceiveWithAuthorization\n+ ML-DSA-65 FIPS 204 Attestation"| Studio["AevumPay React + viem Workbench\n(@noble/post-quantum/ml-dsa)"]
    Studio -->|"2. Gasless Relayer Tx (0 tQDAY buyer gas)\nor Direct Standard Tx"| Vault["AevumPayVault.sol\n(Shanghai EVM, Chain 44005)"]
    Vault -->|"receiveWithAuthorization(nonce bound to\nchainId, vault, escrowId, payer, beneficiary, amount, deadline)"| TUSD8["Live tUSD8 Proxy\n0x4565...3483"]
    Agent["Delegated AI Agent\n(Registered ML-DSA-65 Key Hash)"] -->|"executeAgentPayment()\nPer-tx cap · 24h rolling cap · Expiry · PQ check"| Vault
    Vault -->|"Milestone Release / Agent Payout\n+ On-chain pqAttestationHash Receipts"| Payee["Beneficiary / Vendor"]
    Studio -->|"Live RPC + Chunked Logs (<=950 blks)"| RPC["https://rpc-test.qday.info\n+ Blockscout API"]
```

### Smart Contract Modules (`contracts/src/AevumPayVault.sol`)
- **Immutable, Ownerless, Non-Payable, Reentrancy-Protected** (standard storage lock — zero EIP-1153 `TSTORE` so it runs cleanly on Aevum's Shanghai EVM; `9,988` bytes runtime bytecode).
- **Module 1 — Post-Quantum Identity Registry:** `registerPQKey(bytes32 pubKeyHash, uint8 algoId)` (`1 = ML-DSA-65`, `2 = ML-DSA-87`) and `revokePQKey()`.
- **Module 2 — Dual-Mode `tUSD8` Milestone Escrow:** `createAndFundEscrow(...)`, gasless `createAndFundEscrowWithAuthorization(...)` with deterministic `escrowAuthNonce(...)`, `releaseEscrow(...)`, `refundExpiredEscrow(...)`, and `cancelEscrowByBeneficiary(...)`.
- **Module 3 — Agentic Spend-Policy Treasury Vaults:** `depositTreasury(...)`, gasless `depositTreasuryWithAuthorization(...)`, `withdrawTreasury(...)`, `setAgentPolicy(...)`, 1-tx `revokeAgentPolicy(...)`, composable `previewAgentPayment(...)` (deterministic reason codes `0..9`), and `executeAgentPayment(...)`.

---

## Quickstart & Verification

### 1. Install Dependencies
```bash
bun install
```

### 2. Compile & Verify Shanghai-Safe Bytecode + Foundry Unit & Live Aevum Fork Tests
```bash
cd contracts
forge build
# Offline unit tests (4/4 pass: standard escrow, gasless EIP-3009 + tamper reject, expiry/cancel, agent caps/rolling day/PQ/revoke)
forge test -vv --no-match-contract AevumPayVaultForkTest

# LIVE QDay Aevum Testnet (Chain 44005) fork test against REAL deployed tUSD8 proxy!
forge test -vv --fork-url https://rpc-test.qday.info --match-contract AevumPayVaultForkTest

# Verify 0 Cancun opcodes (no MCOPY/TSTORE/TLOAD/BLOBHASH/BLOBBASEFEE)
cd ..
bun run check:shanghai
```

### 3. Run TypeScript Cryptography & Policy Tests (`bun test`)
```bash
bun run test
# Verifies:
# - Computed EIP-712 DOMAIN_SEPARATOR === live on-chain tUSD8 DOMAIN_SEPARATOR
# - Real EIP-3009 ReceiveWithAuthorization signing, recovery & tamper rejection
# - Real NIST FIPS 204 ML-DSA-65 keygen (1,952 B pk), signing (3,309 B sig) & 1-byte tamper rejection
# - Aevum <=950-block chunked log windowing
# - All 10 deterministic agent spend-policy reason codes (0..9)
```

### 4. Run Web Workbench Locally
```bash
bun run dev
# Or production build + preview:
bun run build
bun run preview
```

### 5. Deploy `AevumPayVault` to Live QDay Aevum Testnet (`44005`)
```bash
# Fund a fresh test wallet via QDay Discord `/faucet <addr>` or https://faucet.qday.info
DEPLOYER_PRIVATE_KEY=0x<your_testnet_key> bun run deploy:aevum
```

---

## Repository Structure

```text
aevum-qday/
├── contracts/
│   ├── foundry.toml                      # solc 0.8.24, evm_version = "shanghai", optimizer 200
│   ├── src/AevumPayVault.sol             # Dual-mode EIP-3009 Escrow + Agent Policy Vault + PQ Registry
│   └── test/
│       ├── TestBase.sol                  # Zero-submodule Foundry test harness
│       ├── MockTUSD8.sol                 # Faithful EIP-3009 tUSD8 mock for offline unit tests
│       ├── AevumPayVault.t.sol           # Comprehensive unit tests
│       └── AevumPayVault.fork.t.sol      # Live fork tests against real Aevum tUSD8 (Chain 44005)
├── artifacts/
│   └── AevumPayVault.json                # Compiled Shanghai ABI + creation bytecode
├── scripts/
│   ├── check-shanghai.mjs                # Bytecode scanner banning Cancun-only opcodes
│   ├── deploy-aevum.mjs                  # Live QDay Aevum Testnet (44005) deployment script
│   ├── export-artifact.mjs               # Exports Foundry build artifact for frontend/deploy
│   └── verify-e2e-and-record.mjs         # Live Aevum Playwright E2E + HD MP4 capture
├── src/
│   ├── lib/
│   │   ├── aevumChain.ts                 # Live QDay Aevum RPC, tUSD8 reads & chunked log scanner
│   │   ├── eip3009.ts                    # EIP-712 ReceiveWithAuthorization & deterministic nonces
│   │   ├── pqc.ts                        # Real NIST FIPS 204 ML-DSA-65 keygen/sign/verify
│   │   ├── policyEngine.ts               # Deterministic mirror of previewAgentPayment (codes 0..9)
│   │   └── wallet.ts                     # EIP-6963 browser wallet discovery + Aevum chain switch
│   ├── __tests__/aevumpay.test.ts        # Bun test suite (5 suites, 38 assertions)
│   ├── App.tsx                           # Live 4-tab QDay Aevum workbench
│   └── styles.css                        # Responsive obsidian/quantum theme (desktop + mobile)
└── SPEC.md                               # Live gate audit & protocol architecture spec
```

---

## Licenses & Attribution

- **AevumPay** is released under the **MIT License** ([LICENSE](LICENSE)).
- `scripts/check-shanghai.mjs` adapts the Shanghai bytecode validation pattern from [`qday-io/aevum-starter-kit`](https://github.com/qday-io/aevum-starter-kit) (MIT License, © 2026 PQA Labs).
- Third-party dependencies: `viem` (MIT), `@noble/post-quantum` (MIT), `react` / `react-dom` (MIT), `lucide-react` (ISC), `vite` (MIT).
