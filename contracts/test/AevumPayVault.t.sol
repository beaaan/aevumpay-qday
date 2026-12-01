// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TestBase} from "./TestBase.sol";
import {MockTUSD8} from "./MockTUSD8.sol";
import {AevumPayVault} from "../src/AevumPayVault.sol";

contract AevumPayVaultTest is TestBase {
    MockTUSD8 internal token;
    AevumPayVault internal vault;

    uint256 internal constant PAYER_PK = 0xA11CE;
    uint256 internal constant OWNER_PK = 0xB0B;
    address internal payer;
    address internal owner;
    address internal beneficiary = address(0xBEEF);
    address internal agent = address(0xA6E17);
    address internal relayer = address(0xCAFE);
    address internal vendor = address(0xD00D);

    function setUp() public {
        vm.warp(1_764_600_000);
        payer = vm.addr(PAYER_PK);
        owner = vm.addr(OWNER_PK);

        token = new MockTUSD8();
        vault = new AevumPayVault(address(token));

        token.mint(payer, 5_000_000_000); // 5,000 tUSD8
        token.mint(owner, 10_000_000_000); // 10,000 tUSD8
    }

    function _signReceiveAuth(
        uint256 signerPk,
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(
            abi.encode(
                token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), from, to, value, validAfter, validBefore, nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        return vm.sign(signerPk, digest);
    }

    function testStandardEscrowFundAndRelease() public {
        bytes32 escrowId = keccak256("INV-2026-001");
        uint128 amount = 250_000_000; // 250 tUSD8
        uint64 deadline = uint64(block.timestamp + 3 days);
        bytes32 memoHash = keccak256("Milestone 1: Smart Contract Audit");
        bytes32 fundPq = keccak256("ml-dsa-65-fund-sig");
        bytes32 releasePq = keccak256("ml-dsa-65-release-sig");

        vm.startPrank(payer);
        token.approve(address(vault), amount);
        vault.createAndFundEscrow(escrowId, beneficiary, amount, deadline, memoHash, fundPq);
        vm.stopPrank();

        AevumPayVault.Escrow memory esc = vault.getEscrow(escrowId);
        assertEq(esc.payer, payer, "payer mismatch");
        assertEq(esc.beneficiary, beneficiary, "beneficiary mismatch");
        assertEq(uint256(esc.amount), uint256(amount), "amount mismatch");
        assertEq(uint256(esc.status), uint256(AevumPayVault.EscrowStatus.Funded), "status should be Funded");
        assertEq(token.balanceOf(address(vault)), uint256(amount), "vault balance mismatch");

        // Non-payer cannot release
        vm.prank(beneficiary);
        vm.expectRevert(AevumPayVault.UnauthorizedCaller.selector);
        vault.releaseEscrow(escrowId, releasePq);

        // Payer releases
        vm.prank(payer);
        vault.releaseEscrow(escrowId, releasePq);

        esc = vault.getEscrow(escrowId);
        assertEq(uint256(esc.status), uint256(AevumPayVault.EscrowStatus.Released), "status should be Released");
        assertEq(esc.releasePqHash, releasePq, "release PQ hash mismatch");
        assertEq(token.balanceOf(beneficiary), uint256(amount), "beneficiary did not receive funds");
        assertEq(vault.totalVolumeSettled(), uint256(amount), "settled volume mismatch");
    }

    function testGaslessEIP3009EscrowFundingAndTamperRejection() public {
        bytes32 escrowId = keccak256("INV-GASLESS-002");
        uint128 amount = 125_500_000; // 125.5 tUSD8
        uint64 deadline = uint64(block.timestamp + 2 days);
        uint256 validAfter = block.timestamp - 60;
        uint256 validBefore = block.timestamp + 3600;
        bytes32 nonce = vault.escrowAuthNonce(escrowId, payer, beneficiary, amount, deadline);
        (uint8 v, bytes32 r, bytes32 s) =
            _signReceiveAuth(PAYER_PK, payer, address(vault), amount, validAfter, validBefore, nonce);

        // Malicious relayer tries to redirect funds to themselves -> nonce mismatch -> EIP-3009 reverts!
        vm.prank(relayer);
        vm.expectRevert();
        vault.createAndFundEscrowWithAuthorization(
            escrowId, payer, relayer, amount, deadline, keccak256("hijack"), bytes32(0), validAfter, validBefore, v, r, s
        );

        // Honest relayer submits exact signed parameters -> succeeds with 0 gas from payer!
        vm.prank(relayer);
        vault.createAndFundEscrowWithAuthorization(
            escrowId,
            payer,
            beneficiary,
            amount,
            deadline,
            keccak256("Gasless Milestone"),
            keccak256("pq-sig-gasless"),
            validAfter,
            validBefore,
            v,
            r,
            s
        );

        assertEq(token.balanceOf(address(vault)), uint256(amount), "vault should hold gasless tUSD8");
        assertTrue(token.authorizationState(payer, nonce), "EIP-3009 nonce should be consumed");
    }

    function testEscrowExpiryRefundAndBeneficiaryCancel() public {
        bytes32 id1 = keccak256("EXPIRY-1");
        uint128 amount = 50_000_000;
        uint64 deadline = uint64(block.timestamp + 1 days);

        vm.startPrank(payer);
        token.approve(address(vault), amount * 2);
        vault.createAndFundEscrow(id1, beneficiary, amount, deadline, bytes32(0), bytes32(0));
        bytes32 id2 = keccak256("CANCEL-2");
        vault.createAndFundEscrow(id2, beneficiary, amount, deadline, bytes32(0), bytes32(0));
        vm.stopPrank();

        // Refund before deadline reverts
        vm.expectRevert(
            abi.encodeWithSelector(AevumPayVault.EscrowNotExpired.selector, deadline, block.timestamp)
        );
        vault.refundExpiredEscrow(id1);

        // Beneficiary cancels id2 early
        vm.prank(beneficiary);
        vault.cancelEscrowByBeneficiary(id2);
        assertEq(uint256(vault.getEscrow(id2).status), uint256(AevumPayVault.EscrowStatus.Cancelled), "cancelled");

        // Warp past deadline and permissionlessly refund id1
        vm.warp(deadline + 1);
        vm.prank(relayer);
        vault.refundExpiredEscrow(id1);
        assertEq(uint256(vault.getEscrow(id1).status), uint256(AevumPayVault.EscrowStatus.Refunded), "refunded");
        assertEq(token.balanceOf(payer), 5_000_000_000, "payer should be fully refunded");
    }

    function testAgenticSpendPoliciesRollingDailyCapRevokeAndPQEnforcement() public {
        // Gasless EIP-3009 treasury deposit by owner
        uint256 depositAmt = 500_000_000; // 500 tUSD8
        bytes32 depRef = keccak256("DEP-01");
        uint256 validAfter = block.timestamp - 60;
        uint256 validBefore = block.timestamp + 3600;
        bytes32 depNonce = vault.treasuryAuthNonce(owner, depRef, depositAmt);
        (uint8 v, bytes32 r, bytes32 s) =
            _signReceiveAuth(OWNER_PK, owner, address(vault), depositAmt, validAfter, validBefore, depNonce);

        vm.prank(relayer);
        vault.depositTreasuryWithAuthorization(owner, depRef, depositAmt, validAfter, validBefore, v, r, s);
        assertEq(vault.treasuryBalance(owner), depositAmt, "treasury deposit failed");

        // Owner sets agent policy: 100 tUSD8 per-tx, 150 tUSD8 daily, locked to vendor, PQ required
        vm.prank(owner);
        vault.setAgentPolicy(agent, 100_000_000, 150_000_000, uint64(block.timestamp + 7 days), vendor, true);

        bytes32 pay1 = keccak256("PAY-1");
        bytes32 pqAttest = keccak256("ml-dsa-65-agent-attestation-1");

        // 1. Blocked because agent hasn't registered PQ key yet (Reason 7)
        (bool allowed, uint8 code,,) = vault.previewAgentPayment(owner, agent, pay1, vendor, 80_000_000, pqAttest);
        assertEq(allowed, false, "should block without PQ key");
        assertEq(uint256(code), uint256(vault.REASON_PQ_ATTESTATION_REQUIRED()), "expected reason 7");

        // Agent registers ML-DSA-65 public key hash
        uint8 mlDsa65 = vault.PQ_ALGO_ML_DSA_65();
        vm.prank(agent);
        vault.registerPQKey(keccak256("ml-dsa-65-pubkey-1952-bytes"), mlDsa65);

        // 2. Wrong recipient blocked (Reason 3)
        (allowed, code,,) = vault.previewAgentPayment(owner, agent, pay1, beneficiary, 80_000_000, pqAttest);
        assertEq(uint256(code), uint256(vault.REASON_RECIPIENT_NOT_ALLOWED()), "expected reason 3");

        // 3. Exceeds per-tx cap blocked (Reason 4)
        (allowed, code,,) = vault.previewAgentPayment(owner, agent, pay1, vendor, 101_000_000, pqAttest);
        assertEq(uint256(code), uint256(vault.REASON_EXCEEDS_PER_TX_CAP()), "expected reason 4");

        // 4. Valid 90 tUSD8 payment succeeds
        vm.prank(agent);
        vault.executeAgentPayment(owner, pay1, vendor, 90_000_000, keccak256("Compute API"), pqAttest);
        assertEq(token.balanceOf(vendor), 90_000_000, "vendor balance mismatch");
        assertEq(vault.treasuryBalance(owner), 410_000_000, "treasury remaining mismatch");

        // 5. Duplicate paymentId blocked (Reason 8)
        (allowed, code,,) = vault.previewAgentPayment(owner, agent, pay1, vendor, 10_000_000, pqAttest);
        assertEq(uint256(code), uint256(vault.REASON_PAYMENT_ALREADY_SETTLED()), "expected reason 8");

        // 6. Second payment of 70 tUSD8 exceeds 150 daily cap (90 + 70 > 150) -> Reason 5
        bytes32 pay2 = keccak256("PAY-2");
        (allowed, code,,) = vault.previewAgentPayment(owner, agent, pay2, vendor, 70_000_000, pqAttest);
        assertEq(uint256(code), uint256(vault.REASON_EXCEEDS_DAILY_CAP()), "expected reason 5");

        // 7. Next UTC day resets daily cap -> 70 tUSD8 succeeds!
        vm.warp(block.timestamp + 1 days);
        vm.prank(agent);
        vault.executeAgentPayment(owner, pay2, vendor, 70_000_000, keccak256("Day 2 API"), pqAttest);
        assertEq(token.balanceOf(vendor), 160_000_000, "day 2 vendor balance mismatch");

        // 8. 1-tx instant revoke blocks immediately (Reason 1)
        vm.prank(owner);
        vault.revokeAgentPolicy(agent);
        bytes32 pay3 = keccak256("PAY-3");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AevumPayVault.AgentPaymentBlocked.selector, vault.REASON_POLICY_INACTIVE()));
        vault.executeAgentPayment(owner, pay3, vendor, 10_000_000, bytes32(0), pqAttest);

        // 9. Owner withdraws remaining 340 tUSD8 freely
        vm.prank(owner);
        vault.withdrawTreasury(340_000_000);
        assertEq(vault.treasuryBalance(owner), 0, "treasury should be empty");
    }
}
