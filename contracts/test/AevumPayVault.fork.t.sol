// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TestBase} from "./TestBase.sol";
import {AevumPayVault} from "../src/AevumPayVault.sol";

interface ILiveTUSD8 {
    function decimals() external view returns (uint8);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function RECEIVE_WITH_AUTHORIZATION_TYPEHASH() external view returns (bytes32);
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @notice Live fork test against QDay Aevum Testnet (Chain ID 44005) and the real deployed tUSD8 proxy.
///         Run with: forge test --fork-url https://rpc-test.qday.info --match-contract AevumPayVaultForkTest -vv
contract AevumPayVaultForkTest is TestBase {
    address internal constant LIVE_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    // Top live EOA holder of tUSD8 on Aevum Testnet (used strictly inside local Foundry fork)
    address internal constant LIVE_TUSD8_WHALE = 0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05;

    uint256 internal constant PAYER_PK = 0x51A7E;
    address internal payer;
    address internal beneficiary = address(0xBEEF0001);
    address internal agent = address(0xA6E17001);
    address internal relayer = address(0xCAFE0001);

    ILiveTUSD8 internal tusd8 = ILiveTUSD8(LIVE_TUSD8);
    AevumPayVault internal vault;

    function setUp() public {
        if (block.chainid != 44005) return;
        payer = vm.addr(PAYER_PK);
        vault = new AevumPayVault(LIVE_TUSD8);

        vm.prank(LIVE_TUSD8_WHALE);
        bool ok = tusd8.transfer(payer, 100_000_000);
        assertTrue(ok, "fork whale funding failed");
    }

    function _signLiveReceiveAuth(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(
            abi.encode(
                tusd8.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), from, to, value, validAfter, validBefore, nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", tusd8.DOMAIN_SEPARATOR(), structHash));
        return vm.sign(PAYER_PK, digest);
    }

    function testForkLiveTUSD8GaslessEscrow() public {
        if (block.chainid != 44005) return;

        assertEq(uint256(tusd8.decimals()), 6, "live tUSD8 must be 6 decimals");
        assertEq(
            tusd8.DOMAIN_SEPARATOR(),
            0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022,
            "live tUSD8 DOMAIN_SEPARATOR mismatch"
        );

        bytes32 escrowId = keccak256("AEVUM-FORK-ESCROW-001");
        uint128 escrowAmt = 25_000_000; // 25 tUSD8
        uint64 deadline = uint64(block.timestamp + 2 days);
        uint256 validAfter = block.timestamp - 60;
        uint256 validBefore = block.timestamp + 3600;
        bytes32 nonce = vault.escrowAuthNonce(escrowId, payer, beneficiary, escrowAmt, deadline);

        (uint8 v, bytes32 r, bytes32 s) =
            _signLiveReceiveAuth(payer, address(vault), escrowAmt, validAfter, validBefore, nonce);

        vm.prank(relayer);
        vault.createAndFundEscrowWithAuthorization(
            escrowId,
            payer,
            beneficiary,
            escrowAmt,
            deadline,
            keccak256("QDay Fork Milestone #1"),
            keccak256("ml-dsa-65-live-fork-sig"),
            validAfter,
            validBefore,
            v,
            r,
            s
        );

        assertTrue(tusd8.authorizationState(payer, nonce), "live tUSD8 EIP-3009 nonce not marked used");
        assertEq(tusd8.balanceOf(address(vault)), uint256(escrowAmt), "vault live tUSD8 balance mismatch");

        vm.prank(payer);
        vault.releaseEscrow(escrowId, keccak256("ml-dsa-65-release-sig"));
        assertEq(tusd8.balanceOf(beneficiary), uint256(escrowAmt), "beneficiary live tUSD8 payout failed");
    }

    function testForkLiveTUSD8GaslessTreasuryAndAgentPayment() public {
        if (block.chainid != 44005) return;

        uint256 depAmt = 50_000_000; // 50 tUSD8
        bytes32 depRef = keccak256("FORK-DEP-1");
        uint256 validAfter = block.timestamp - 60;
        uint256 validBefore = block.timestamp + 3600;
        bytes32 depNonce = vault.treasuryAuthNonce(payer, depRef, depAmt);

        (uint8 dv, bytes32 dr, bytes32 ds) =
            _signLiveReceiveAuth(payer, address(vault), depAmt, validAfter, validBefore, depNonce);

        vm.prank(relayer);
        vault.depositTreasuryWithAuthorization(payer, depRef, depAmt, validAfter, validBefore, dv, dr, ds);
        assertEq(vault.treasuryBalance(payer), depAmt, "live fork treasury deposit mismatch");

        vm.prank(payer);
        vault.setAgentPolicy(agent, 20_000_000, 40_000_000, uint64(block.timestamp + 3 days), address(0), true);

        uint8 mlDsa65 = vault.PQ_ALGO_ML_DSA_65();
        vm.prank(agent);
        vault.registerPQKey(keccak256("agent-ml-dsa-65-pubkey"), mlDsa65);

        vm.prank(agent);
        vault.executeAgentPayment(
            payer,
            keccak256("FORK-AGENT-PAY-1"),
            beneficiary,
            15_000_000,
            keccak256("Autonomous API Invoice"),
            keccak256("agent-ml-dsa-65-sig")
        );

        assertEq(tusd8.balanceOf(beneficiary), 15_000_000, "agent live tUSD8 payout mismatch");
        assertEq(vault.treasuryBalance(payer), 35_000_000, "remaining owner treasury mismatch");
    }
}
