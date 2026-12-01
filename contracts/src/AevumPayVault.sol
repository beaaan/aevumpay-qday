// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal ERC-20 interface for tUSD8 on QDay Aevum Testnet (Chain 44005).
interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice EIP-3009 ReceiveWithAuthorization interface verified live on Aevum tUSD8
///         (proxy 0x456569838f1d43009A91ebA4263147Afd7233483, impl 0xD6bE708F41b07b2F4A7B48889b8e16626e317597).
interface IERC3009Minimal {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title AevumPayVault
/// @notice Post-Quantum-Attested, Gasless tUSD8 Agentic Treasury & Milestone Escrow
///         purpose-built for QDay Aevum Testnet (Shanghai EVM, Chain ID 44005).
/// @dev Strictly Shanghai-EVM compatible (no TSTORE/TLOAD/MCOPY/BLOBHASH).
///      Ownerless, immutable, non-payable, and non-custodial beyond active escrows & owner-withdrawable treasuries.
contract AevumPayVault {
    // -------------------------------------------------------------------------
    // Constants & Immutables
    // -------------------------------------------------------------------------

    uint8 public constant PQ_ALGO_ML_DSA_65 = 1; // NIST FIPS 204 ML-DSA-65
    uint8 public constant PQ_ALGO_ML_DSA_87 = 2; // NIST FIPS 204 ML-DSA-87

    // Deterministic previewAgentPayment reason codes
    uint8 public constant REASON_OK = 0;
    uint8 public constant REASON_POLICY_INACTIVE = 1;
    uint8 public constant REASON_POLICY_EXPIRED = 2;
    uint8 public constant REASON_RECIPIENT_NOT_ALLOWED = 3;
    uint8 public constant REASON_EXCEEDS_PER_TX_CAP = 4;
    uint8 public constant REASON_EXCEEDS_DAILY_CAP = 5;
    uint8 public constant REASON_INSUFFICIENT_BALANCE = 6;
    uint8 public constant REASON_PQ_ATTESTATION_REQUIRED = 7;
    uint8 public constant REASON_PAYMENT_ALREADY_SETTLED = 8;
    uint8 public constant REASON_INVALID_PARAMS = 9;

    address public immutable token;

    // Shanghai-safe reentrancy lock (no EIP-1153 TSTORE)
    uint256 private _locked = 1;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum EscrowStatus {
        None,
        Funded,
        Released,
        Refunded,
        Cancelled
    }

    struct PQKeyRecord {
        bytes32 pubKeyHash;
        uint8 algoId;
        uint64 registeredAt;
        bool active;
    }

    struct Escrow {
        address payer;
        address beneficiary;
        uint128 amount;
        uint64 createdAt;
        uint64 deadline;
        EscrowStatus status;
        bytes32 memoHash;
        bytes32 fundPqHash;
        bytes32 releasePqHash;
    }

    struct AgentPolicy {
        uint128 perTxCap;
        uint128 dailyCap;
        uint128 spentToday;
        uint64 dayIndex;
        uint64 expiry;
        address allowedRecipient; // address(0) = any recipient allowed
        bool requirePqAttestation;
        bool active;
    }

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------

    mapping(address => PQKeyRecord) public pqKeys;
    mapping(bytes32 => Escrow) private _escrows;
    mapping(address => uint256) public treasuryBalance;
    mapping(address => mapping(address => AgentPolicy)) private _agentPolicies;
    mapping(bytes32 => bool) public settledPayments;

    uint256 public totalEscrowsCreated;
    uint256 public totalAgentPayments;
    uint256 public totalVolumeSettled;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event PQKeyRegistered(address indexed account, bytes32 indexed pubKeyHash, uint8 algoId, uint64 registeredAt);
    event PQKeyRevoked(address indexed account, bytes32 indexed previousPubKeyHash);

    event EscrowFunded(
        bytes32 indexed escrowId,
        address indexed payer,
        address indexed beneficiary,
        uint256 amount,
        uint64 deadline,
        bool gasless,
        bytes32 memoHash,
        bytes32 pqAttestationHash
    );
    event EscrowReleased(
        bytes32 indexed escrowId,
        address indexed payer,
        address indexed beneficiary,
        uint256 amount,
        bytes32 pqReleaseAttestation
    );
    event EscrowRefunded(bytes32 indexed escrowId, address indexed payer, uint256 amount);
    event EscrowCancelled(bytes32 indexed escrowId, address indexed payer, address indexed beneficiary, uint256 amount);

    event TreasuryDeposited(address indexed owner, uint256 amount, bool gasless, bytes32 depositRef);
    event TreasuryWithdrawn(address indexed owner, uint256 amount);

    event AgentPolicyUpdated(
        address indexed owner,
        address indexed agent,
        uint128 perTxCap,
        uint128 dailyCap,
        uint64 expiry,
        address allowedRecipient,
        bool requirePqAttestation
    );
    event AgentPolicyRevoked(address indexed owner, address indexed agent);

    event AgentPaymentSettled(
        bytes32 indexed paymentId,
        address indexed owner,
        address indexed agent,
        address recipient,
        uint256 amount,
        bytes32 memoHash,
        bytes32 pqAttestationHash
    );

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error ZeroAmount();
    error Reentrancy();
    error InvalidPQAlgo(uint8 algoId);
    error InvalidPQPubKeyHash();
    error EscrowAlreadyExists(bytes32 escrowId);
    error EscrowNotFunded(bytes32 escrowId);
    error InvalidDeadline(uint64 deadline);
    error UnauthorizedCaller();
    error EscrowNotExpired(uint64 deadline, uint256 currentTime);
    error InvalidPolicyCaps();
    error InsufficientTreasuryBalance(uint256 available, uint256 requested);
    error AgentPaymentBlocked(uint8 reasonCode);
    error TokenTransferFailed();

    // -------------------------------------------------------------------------
    // Modifiers & Constructor
    // -------------------------------------------------------------------------

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        token = token_;
    }

    // -------------------------------------------------------------------------
    // Module 1: Post-Quantum Identity Registry (NIST FIPS 204 ML-DSA-65 / 87)
    // -------------------------------------------------------------------------

    /// @notice Anchor keccak256(mlDsaPublicKey) on-chain to bind post-quantum attestations to msg.sender.
    function registerPQKey(bytes32 pubKeyHash, uint8 algoId) external {
        if (pubKeyHash == bytes32(0)) revert InvalidPQPubKeyHash();
        if (algoId != PQ_ALGO_ML_DSA_65 && algoId != PQ_ALGO_ML_DSA_87) {
            revert InvalidPQAlgo(algoId);
        }
        uint64 ts = uint64(block.timestamp);
        pqKeys[msg.sender] = PQKeyRecord({pubKeyHash: pubKeyHash, algoId: algoId, registeredAt: ts, active: true});
        emit PQKeyRegistered(msg.sender, pubKeyHash, algoId, ts);
    }

    /// @notice Revoke the caller's registered post-quantum key anchor.
    function revokePQKey() external {
        bytes32 prev = pqKeys[msg.sender].pubKeyHash;
        pqKeys[msg.sender].active = false;
        emit PQKeyRevoked(msg.sender, prev);
    }

    // -------------------------------------------------------------------------
    // Module 2: Dual-Mode tUSD8 Milestone Escrow (Standard + Gasless EIP-3009)
    // -------------------------------------------------------------------------

    /// @notice Deterministic EIP-3009 authorization nonce binding every escrow parameter to this contract & chain.
    function escrowAuthNonce(
        bytes32 escrowId,
        address payer,
        address beneficiary,
        uint128 amount,
        uint64 deadline
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode("AEVUMPAY_ESCROW_V1", block.chainid, address(this), escrowId, payer, beneficiary, amount, deadline)
        );
    }

    /// @notice Standard mode: payer approves tUSD8 and funds a milestone escrow.
    function createAndFundEscrow(
        bytes32 escrowId,
        address beneficiary,
        uint128 amount,
        uint64 deadline,
        bytes32 memoHash,
        bytes32 pqAttestationHash
    ) external nonReentrant {
        _createEscrowRecord(escrowId, msg.sender, beneficiary, amount, deadline, memoHash, pqAttestationHash);
        _safeTransferFrom(msg.sender, address(this), amount);
        emit EscrowFunded(escrowId, msg.sender, beneficiary, amount, deadline, false, memoHash, pqAttestationHash);
    }

    /// @notice Gasless EIP-3009 mode: payer signs off-chain; any relayer submits using tUSD8.receiveWithAuthorization.
    function createAndFundEscrowWithAuthorization(
        bytes32 escrowId,
        address payer,
        address beneficiary,
        uint128 amount,
        uint64 deadline,
        bytes32 memoHash,
        bytes32 pqAttestationHash,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        _createEscrowRecord(escrowId, payer, beneficiary, amount, deadline, memoHash, pqAttestationHash);
        bytes32 nonce = escrowAuthNonce(escrowId, payer, beneficiary, amount, deadline);
        IERC3009Minimal(token).receiveWithAuthorization(
            payer, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
        emit EscrowFunded(escrowId, payer, beneficiary, amount, deadline, true, memoHash, pqAttestationHash);
    }

    /// @notice Payer releases funded milestone escrow to beneficiary with optional ML-DSA-65 attestation commitment.
    function releaseEscrow(bytes32 escrowId, bytes32 pqReleaseAttestation) external nonReentrant {
        Escrow storage esc = _escrows[escrowId];
        if (esc.status != EscrowStatus.Funded) revert EscrowNotFunded(escrowId);
        if (msg.sender != esc.payer) revert UnauthorizedCaller();

        esc.status = EscrowStatus.Released;
        esc.releasePqHash = pqReleaseAttestation;
        uint256 amt = esc.amount;
        totalVolumeSettled += amt;

        _safeTransfer(esc.beneficiary, amt);
        emit EscrowReleased(escrowId, esc.payer, esc.beneficiary, amt, pqReleaseAttestation);
    }

    /// @notice Refunds a funded escrow back to the payer after its deadline has elapsed.
    function refundExpiredEscrow(bytes32 escrowId) external nonReentrant {
        Escrow storage esc = _escrows[escrowId];
        if (esc.status != EscrowStatus.Funded) revert EscrowNotFunded(escrowId);
        if (block.timestamp <= esc.deadline) revert EscrowNotExpired(esc.deadline, block.timestamp);

        esc.status = EscrowStatus.Refunded;
        uint256 amt = esc.amount;

        _safeTransfer(esc.payer, amt);
        emit EscrowRefunded(escrowId, esc.payer, amt);
    }

    /// @notice Allows beneficiary to voluntarily cancel and return funds to payer before release.
    function cancelEscrowByBeneficiary(bytes32 escrowId) external nonReentrant {
        Escrow storage esc = _escrows[escrowId];
        if (esc.status != EscrowStatus.Funded) revert EscrowNotFunded(escrowId);
        if (msg.sender != esc.beneficiary) revert UnauthorizedCaller();

        esc.status = EscrowStatus.Cancelled;
        uint256 amt = esc.amount;

        _safeTransfer(esc.payer, amt);
        emit EscrowCancelled(escrowId, esc.payer, esc.beneficiary, amt);
    }

    function getEscrow(bytes32 escrowId) external view returns (Escrow memory) {
        return _escrows[escrowId];
    }

    // -------------------------------------------------------------------------
    // Module 3: Agentic Spend-Policy Treasury Vaults
    // -------------------------------------------------------------------------

    /// @notice Deterministic EIP-3009 nonce for gasless treasury top-ups.
    function treasuryAuthNonce(address owner, bytes32 depositRef, uint256 amount) public view returns (bytes32) {
        return keccak256(abi.encode("AEVUMPAY_TREASURY_V1", block.chainid, address(this), owner, depositRef, amount));
    }

    /// @notice Deposit tUSD8 into caller's self-custodial agentic treasury balance.
    function depositTreasury(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        treasuryBalance[msg.sender] += amount;
        _safeTransferFrom(msg.sender, address(this), amount);
        emit TreasuryDeposited(msg.sender, amount, false, bytes32(0));
    }

    /// @notice Gasless EIP-3009 treasury deposit signed by owner, submitted by any relayer.
    function depositTreasuryWithAuthorization(
        address owner,
        bytes32 depositRef,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (owner == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        treasuryBalance[owner] += amount;
        bytes32 nonce = treasuryAuthNonce(owner, depositRef, amount);
        IERC3009Minimal(token).receiveWithAuthorization(
            owner, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
        emit TreasuryDeposited(owner, amount, true, depositRef);
    }

    /// @notice Owner withdraws tUSD8 from their own treasury balance at any time.
    function withdrawTreasury(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 bal = treasuryBalance[msg.sender];
        if (bal < amount) revert InsufficientTreasuryBalance(bal, amount);
        treasuryBalance[msg.sender] = bal - amount;
        _safeTransfer(msg.sender, amount);
        emit TreasuryWithdrawn(msg.sender, amount);
    }

    /// @notice Grant or update a scoped tUSD8 spend policy for an AI agent or sub-operator.
    function setAgentPolicy(
        address agent,
        uint128 perTxCap,
        uint128 dailyCap,
        uint64 expiry,
        address allowedRecipient,
        bool requirePqAttestation
    ) external {
        if (agent == address(0) || agent == msg.sender) revert ZeroAddress();
        if (perTxCap == 0 || dailyCap == 0 || perTxCap > dailyCap) revert InvalidPolicyCaps();
        if (expiry <= block.timestamp) revert InvalidDeadline(expiry);

        AgentPolicy storage pol = _agentPolicies[msg.sender][agent];
        uint64 today = uint64(block.timestamp / 1 days);
        uint128 carriedSpend = pol.dayIndex == today ? pol.spentToday : 0;

        _agentPolicies[msg.sender][agent] = AgentPolicy({
            perTxCap: perTxCap,
            dailyCap: dailyCap,
            spentToday: carriedSpend,
            dayIndex: today,
            expiry: expiry,
            allowedRecipient: allowedRecipient,
            requirePqAttestation: requirePqAttestation,
            active: true
        });

        emit AgentPolicyUpdated(msg.sender, agent, perTxCap, dailyCap, expiry, allowedRecipient, requirePqAttestation);
    }

    /// @notice 1-transaction instant revocation of an agent's spend authority.
    function revokeAgentPolicy(address agent) external {
        _agentPolicies[msg.sender][agent].active = false;
        emit AgentPolicyRevoked(msg.sender, agent);
    }

    /// @notice Composable pre-flight clearance simulator matching executeAgentPayment rules exactly.
    function previewAgentPayment(
        address owner,
        address agent,
        bytes32 paymentId,
        address recipient,
        uint256 amount,
        bytes32 pqAttestationHash
    )
        public
        view
        returns (bool allowed, uint8 reasonCode, uint256 remainingDailyBudget, uint256 availableBalance)
    {
        AgentPolicy storage pol = _agentPolicies[owner][agent];
        availableBalance = treasuryBalance[owner];

        uint64 today = uint64(block.timestamp / 1 days);
        uint256 spentToday = pol.dayIndex == today ? uint256(pol.spentToday) : 0;
        remainingDailyBudget = uint256(pol.dailyCap) > spentToday ? uint256(pol.dailyCap) - spentToday : 0;

        if (amount == 0 || recipient == address(0) || paymentId == bytes32(0)) {
            return (false, REASON_INVALID_PARAMS, remainingDailyBudget, availableBalance);
        }
        if (settledPayments[paymentId]) {
            return (false, REASON_PAYMENT_ALREADY_SETTLED, remainingDailyBudget, availableBalance);
        }
        if (!pol.active) {
            return (false, REASON_POLICY_INACTIVE, remainingDailyBudget, availableBalance);
        }
        if (block.timestamp > pol.expiry) {
            return (false, REASON_POLICY_EXPIRED, remainingDailyBudget, availableBalance);
        }
        if (pol.allowedRecipient != address(0) && pol.allowedRecipient != recipient) {
            return (false, REASON_RECIPIENT_NOT_ALLOWED, remainingDailyBudget, availableBalance);
        }
        if (amount > pol.perTxCap) {
            return (false, REASON_EXCEEDS_PER_TX_CAP, remainingDailyBudget, availableBalance);
        }
        if (amount > remainingDailyBudget) {
            return (false, REASON_EXCEEDS_DAILY_CAP, remainingDailyBudget, availableBalance);
        }
        if (amount > availableBalance) {
            return (false, REASON_INSUFFICIENT_BALANCE, remainingDailyBudget, availableBalance);
        }
        if (pol.requirePqAttestation && (!pqKeys[agent].active || pqAttestationHash == bytes32(0))) {
            return (false, REASON_PQ_ATTESTATION_REQUIRED, remainingDailyBudget, availableBalance);
        }

        return (true, REASON_OK, remainingDailyBudget - amount, availableBalance - amount);
    }

    /// @notice Delegated AI agent settles a scoped tUSD8 payment from owner's vault.
    function executeAgentPayment(
        address owner,
        bytes32 paymentId,
        address recipient,
        uint256 amount,
        bytes32 memoHash,
        bytes32 pqAttestationHash
    ) external nonReentrant {
        (bool allowed, uint8 reasonCode,,) =
            previewAgentPayment(owner, msg.sender, paymentId, recipient, amount, pqAttestationHash);
        if (!allowed) revert AgentPaymentBlocked(reasonCode);

        AgentPolicy storage pol = _agentPolicies[owner][msg.sender];
        uint64 today = uint64(block.timestamp / 1 days);
        if (pol.dayIndex != today) {
            pol.dayIndex = today;
            pol.spentToday = 0;
        }

        settledPayments[paymentId] = true;
        pol.spentToday += uint128(amount);
        treasuryBalance[owner] -= amount;
        totalAgentPayments += 1;
        totalVolumeSettled += amount;

        _safeTransfer(recipient, amount);
        emit AgentPaymentSettled(paymentId, owner, msg.sender, recipient, amount, memoHash, pqAttestationHash);
    }

    function getAgentPolicy(address owner, address agent) external view returns (AgentPolicy memory) {
        return _agentPolicies[owner][agent];
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _createEscrowRecord(
        bytes32 escrowId,
        address payer,
        address beneficiary,
        uint128 amount,
        uint64 deadline,
        bytes32 memoHash,
        bytes32 pqAttestationHash
    ) internal {
        if (payer == address(0) || beneficiary == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (deadline <= block.timestamp) revert InvalidDeadline(deadline);
        if (_escrows[escrowId].status != EscrowStatus.None) revert EscrowAlreadyExists(escrowId);

        _escrows[escrowId] = Escrow({
            payer: payer,
            beneficiary: beneficiary,
            amount: amount,
            createdAt: uint64(block.timestamp),
            deadline: deadline,
            status: EscrowStatus.Funded,
            memoHash: memoHash,
            fundPqHash: pqAttestationHash,
            releasePqHash: bytes32(0)
        });
        totalEscrowsCreated += 1;
    }

    function _safeTransfer(address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }

    function _safeTransferFrom(address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSelector(IERC20Minimal.transferFrom.selector, from, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }
}
