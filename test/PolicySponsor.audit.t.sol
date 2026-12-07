// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {PolicySponsor} from "../src/PolicySponsor.sol";
import {IdentityProbe} from "../src/demo/IdentityProbe.sol";
import {MockRegistry} from "./mocks/MockRegistry.sol";

contract ReenteringReceiver {
    PolicySponsor internal sponsor;
    bool public reentered;

    constructor(PolicySponsor sponsor_) {
        sponsor = sponsor_;
    }

    receive() external payable {
        if (!reentered) {
            reentered = true;
            try sponsor.withdrawNative(payable(address(this)), 1) {
                revert("reentrancy succeeded");
            } catch {}
        }
    }
}

contract PolicySponsorAuditTest is Test {
    uint256 internal constant SECP256K1_N =
        0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

    PolicySponsor internal sponsor;
    IdentityProbe internal probe;
    MockRegistry internal registry;
    address internal admin;
    address internal policyOp;
    address internal quotaOp;
    address internal alice;
    address internal bob;
    uint256 internal signerKey;
    address internal signer;

    function setUp() public {
        admin = makeAddr("admin");
        policyOp = makeAddr("policyOp");
        quotaOp = makeAddr("quotaOp");
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        (signer, signerKey) = makeAddrAndKey("signer");

        vm.chainId(688689);
        vm.warp(1_700_000_000);
        registry = new MockRegistry();
        sponsor = new PolicySponsor(admin, address(registry), signer);
        probe = new IdentityProbe();

        vm.startPrank(admin);
        sponsor.grantRole(sponsor.POLICY_ROLE(), policyOp);
        sponsor.grantRole(sponsor.QUOTA_ROLE(), quotaOp);
        sponsor.setGlobalCap(100 ether);
        sponsor.creditGlobal(50 ether);
        sponsor.creditUser(alice, 10 ether);
        sponsor.creditUser(bob, 10 ether);
        sponsor.setTargetAllowed(address(probe), true);
        sponsor.setSelectorAllowed(address(probe), probe.ping.selector, true);
        vm.stopPrank();
    }

    /// @notice I-01: DEFAULT_ADMIN_ROLE transfer requires a delay and acceptance; direct grant is blocked.
    function test_I01_defaultAdminTransferRequiresDelayAndAcceptance() public {
        address newAdmin = makeAddr("newAdmin");
        bytes32 adminRole = sponsor.DEFAULT_ADMIN_ROLE();

        vm.expectRevert(IAccessControlDefaultAdminRules.AccessControlEnforcedDefaultAdminRules.selector);
        vm.prank(admin);
        sponsor.grantRole(adminRole, newAdmin);

        vm.prank(admin);
        sponsor.beginDefaultAdminTransfer(newAdmin);

        (, uint48 acceptSchedule) = sponsor.pendingDefaultAdmin();
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlEnforcedDefaultAdminDelay.selector, acceptSchedule
            )
        );
        vm.prank(newAdmin);
        sponsor.acceptDefaultAdminTransfer();

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(newAdmin);
        sponsor.acceptDefaultAdminTransfer();

        assertEq(sponsor.defaultAdmin(), newAdmin);
        assertFalse(sponsor.hasRole(adminRole, admin));
        assertTrue(sponsor.hasRole(adminRole, newAdmin));
    }

    /// @notice H-01: Vault deposit, maxGasPrice config, withdraw, claim, and native rescue all work
    ///         under DEFAULT_ADMIN_ROLE and cannot be called by QUOTA_ROLE or POLICY_ROLE.
    function test_H01_registryLifecycleAndNativeRescue() public {
        vm.deal(quotaOp, 2 ether);
        vm.prank(quotaOp);
        sponsor.depositToRegistry{value: 1 ether}();
        assertEq(registry.locked(address(sponsor)), 1 ether);

        // QUOTA_ROLE and POLICY_ROLE cannot withdraw or set registry maxGasPrice
        bytes32 adminRole = sponsor.DEFAULT_ADMIN_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quotaOp, adminRole)
        );
        vm.prank(quotaOp);
        sponsor.requestRegistryWithdraw(0.5 ether);

        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, policyOp, adminRole)
        );
        vm.prank(policyOp);
        sponsor.withdrawNative(payable(policyOp), 0.1 ether);

        // Admin configures vault maxGasPrice, withdraws, claims, and rescues PHRS
        vm.startPrank(admin);
        sponsor.setRegistryMaxGasPrice(2 gwei);
        assertEq(registry.maxGasPrice(address(sponsor)), 2 gwei);

        sponsor.requestRegistryWithdraw(0.6 ether);
        assertEq(registry.locked(address(sponsor)), 0.4 ether);
        assertEq(registry.pendingWithdrawal(address(sponsor)), 0.6 ether);

        uint256 claimed = sponsor.claimFromRegistry();
        assertEq(claimed, 0.6 ether);
        assertEq(address(sponsor).balance, 0.6 ether);

        // Re-lock part of contract balance and rescue the remainder
        sponsor.depositBalanceToRegistry(0.2 ether);
        assertEq(registry.locked(address(sponsor)), 0.6 ether);
        assertEq(address(sponsor).balance, 0.4 ether);

        address payable treasury = payable(makeAddr("treasury"));
        sponsor.withdrawNative(treasury, 0.4 ether);
        assertEq(treasury.balance, 0.4 ether);
        assertEq(address(sponsor).balance, 0);
        vm.stopPrank();
    }

    function test_H01_withdrawNative_blocksReentrancy() public {
        ReenteringReceiver attacker = new ReenteringReceiver(sponsor);
        vm.deal(address(sponsor), 1 ether);
        vm.prank(admin);
        sponsor.withdrawNative(payable(address(attacker)), 0.5 ether);
        assertTrue(attacker.reentered());
        assertEq(address(attacker).balance, 0.5 ether);
        assertEq(address(sponsor).balance, 0.5 ether);
    }

    /// @notice H-02: setPeriodSeconds requires QUOTA_ROLE, advances periodEpoch, and carries global
    ///         period spend so changing periodSeconds cannot reset global budget or collide buckets.
    function test_H02_setPeriodSeconds_roleSeparationAndCarryOver() public {
        uint256 reserve = uint256(200_000) * 1 gwei;
        vm.prank(quotaOp);
        sponsor.setGlobalPeriodBudget(reserve);

        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, 200_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // POLICY_ROLE cannot call setPeriodSeconds to bypass QUOTA_ROLE period budget
        bytes32 quotaRole = sponsor.QUOTA_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, policyOp, quotaRole)
        );
        vm.prank(policyOp);
        sponsor.setPeriodSeconds(12 hours);

        // Even when QUOTA_ROLE changes periodSeconds, carried global spend still blocks overspending
        vm.prank(quotaOp);
        sponsor.setPeriodSeconds(12 hours);
        assertEq(sponsor.periodEpoch(), 1);
        assertEq(sponsor.globalPeriodSpent(0), reserve);

        vm.prank(bob, bob);
        assertFalse(sponsor.willPay(_ctx(bob, 1, 200_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // After advancing one full new period (12 hours), spend resets cleanly in bucket 1
        vm.warp(block.timestamp + 12 hours);
        assertEq(sponsor.currentPeriod(), 1);
        vm.prank(bob, bob);
        assertTrue(sponsor.willPay(_ctx(bob, 1, 200_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));
    }

    /// @notice H-03: Per-selector gas cap, maxReservePerTx, and userBlocked prevent pool griefing.
    function test_H03_selectorGasCap_maxReserve_andUserBlocked() public {
        vm.startPrank(policyOp);
        sponsor.setSelectorGasCap(address(probe), probe.ping.selector, 100_000);
        sponsor.setMaxReservePerTx(0.001 ether);
        vm.stopPrank();

        // Exceeding per-selector gas cap (100k) is rejected even though global maxGasLimit is 1.5M
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 1, 100_001, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // Exceeding maxReservePerTx (0.001 ether) is rejected (100_000 * 20 gwei = 0.002 ether)
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 2, 100_000, 20 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // Within both caps succeeds (100_000 * 10 gwei = 0.001 ether)
        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 3, 100_000, 10 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // Blocking alice stops only alice without disrupting bob
        vm.prank(policyOp);
        sponsor.setUserBlocked(alice, true);

        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 4, 100_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));
        vm.prank(bob, bob);
        assertTrue(sponsor.willPay(_ctx(bob, 1, 100_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));
    }

    /// @notice M-01: Empty calldata requires explicit emptyCalldataAllowed; 1-3 byte calldata is
    ///         always rejected; bytes4(0) selector does not unlock empty or short calldata.
    function test_M01_shortAndEmptyCalldataIsolation() public {
        vm.prank(policyOp);
        sponsor.setSelectorAllowed(address(probe), bytes4(0), true);

        // Empty calldata rejected until emptyCalldataAllowed is explicitly enabled
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 1, 100_000, 1 gwei, "")));

        // 1, 2, and 3-byte calldata rejected even with both bytes4(0) and emptyCalldataAllowed
        vm.prank(policyOp);
        sponsor.setEmptyCalldataAllowed(address(probe), true);

        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 2, 100_000, 1 gwei, hex"aa")));
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 3, 100_000, 1 gwei, hex"aabb")));
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 4, 100_000, 1 gwei, hex"aabbcc")));

        // 0-byte calldata succeeds once emptyCalldataAllowed is true
        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 5, 100_000, 1 gwei, "")));
    }

    /// @notice M-02: Setting a user's period budget to 0 actually enforces 0 instead of inheriting default.
    function test_M02_zeroUserPeriodBudgetEnforced() public {
        vm.prank(quotaOp);
        sponsor.setUserPeriodBudget(alice, 0);
        assertEq(sponsor.effectivePeriodBudget(alice), 0);

        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 1, 100_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // Clearing restores defaultPeriodBudget
        vm.prank(quotaOp);
        sponsor.clearUserPeriodBudget(alice);
        assertEq(sponsor.effectivePeriodBudget(alice), sponsor.defaultPeriodBudget());
        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, 100_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));
    }

    /// @notice M-03: QUOTA_ROLE can freeze a user's quota, but only DEFAULT_ADMIN_ROLE can unfreeze.
    function test_M03_unfreezeRequiresDefaultAdmin() public {
        vm.prank(quotaOp);
        sponsor.freezeQuota(alice, true);

        bytes32 adminRole = sponsor.DEFAULT_ADMIN_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quotaOp, adminRole)
        );
        vm.prank(quotaOp);
        sponsor.freezeQuota(alice, false);

        vm.prank(admin);
        sponsor.freezeQuota(alice, false);
        assertFalse(sponsor.quotaFrozen(alice));
    }

    /// @notice M-04: VoucherMode.Off rejects non-empty payerData; revokeVoucher invalidates outstanding vouchers;
    ///         high-s malleable voucher signatures and cross-contract replays are rejected.
    function test_M04_voucherOff_revocation_andMalleability() public {
        bytes memory data = abi.encodeCall(IdentityProbe.ping, ());

        vm.prank(policyOp);
        sponsor.setVoucherMode(PolicySponsor.VoucherMode.Off);

        ISponsor.PaymentContext memory withGarbage = _ctx(alice, 1, 100_000, 1 gwei, data);
        withGarbage.payerData = hex"deadbeef";
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(withGarbage));

        // Switch to Required and test revocation + high-s malleability
        vm.prank(policyOp);
        sponsor.setVoucherMode(PolicySponsor.VoucherMode.Required);

        PolicySponsor.Voucher memory v = PolicySponsor.Voucher({
            sender: alice,
            target: address(probe),
            selector: probe.ping.selector,
            dataHash: keccak256(data),
            maxGasLimit: 200_000,
            maxFeePerGas: 1 gwei,
            maxPriorityFeePerGas: 1 gwei,
            maxValue: 0,
            nonce: 42,
            expiry: block.timestamp + 1 hours
        });
        bytes32 digest = sponsor.hashVoucher(v);
        (uint8 vByte, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);

        // Malleable high-s signature MUST be rejected by ECDSA.tryRecover
        uint256 highS = SECP256K1_N - uint256(s);
        uint8 flippedV = vByte == 27 ? 28 : 27;
        ISponsor.PaymentContext memory malleableCtx = _ctx(alice, 2, 100_000, 1 gwei, data);
        malleableCtx.payerData = abi.encode(v, abi.encodePacked(r, bytes32(highS), flippedV));
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(malleableCtx));

        // Revoking nonce 42 prevents the genuine low-s voucher from working
        vm.prank(policyOp);
        sponsor.revokeVoucher(alice, 42);

        ISponsor.PaymentContext memory revokedCtx = _ctx(alice, 3, 100_000, 1 gwei, data);
        revokedCtx.payerData = abi.encode(v, abi.encodePacked(r, s, vByte));
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(revokedCtx));

        // Cross-contract replay: voucher signed for `sponsor` rejected on a second PolicySponsor instance
        PolicySponsor second = new PolicySponsor(admin, address(registry), signer);
        vm.startPrank(admin);
        second.setGlobalCap(10 ether);
        second.creditGlobal(10 ether);
        second.creditUser(alice, 10 ether);
        second.setTargetAllowed(address(probe), true);
        second.setSelectorAllowed(address(probe), probe.ping.selector, true);
        second.setVoucherMode(PolicySponsor.VoucherMode.Required);
        vm.stopPrank();

        vm.prank(alice, alice);
        assertFalse(second.willPay(revokedCtx));
    }

    /// @notice M-06: debitGlobal and debitUser allow lowering globalCap and revoking over-credits while
    ///         preserving exact conservation laws and respecting quotaFrozen.
    function test_M06_debitGlobalAndUserPreservesAccounting() public {
        vm.prank(quotaOp);
        sponsor.debitGlobal(40 ether);
        assertEq(sponsor.globalRemaining(), 10 ether);
        assertEq(sponsor.totalGlobalRevoked(), 40 ether);

        // Now globalCap can be lowered to 10 ether
        vm.prank(quotaOp);
        sponsor.setGlobalCap(10 ether);
        assertEq(sponsor.globalCap(), 10 ether);

        // debitUser works on unfrozen user, blocked for QUOTA_ROLE on frozen user
        vm.prank(quotaOp);
        sponsor.debitUser(bob, 4 ether);
        assertEq(sponsor.userQuota(bob), 6 ether);
        assertEq(sponsor.userRevoked(bob), 4 ether);

        vm.prank(quotaOp);
        sponsor.freezeQuota(alice, true);
        bytes32 adminRole = sponsor.DEFAULT_ADMIN_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quotaOp, adminRole)
        );
        vm.prank(quotaOp);
        sponsor.debitUser(alice, 1 ether);

        assertEq(
            sponsor.globalRemaining() + sponsor.totalConsumed() + sponsor.totalGlobalRevoked(),
            sponsor.totalGlobalCredited()
        );
        assertEq(sponsor.userQuota(bob) + sponsor.userConsumed(bob) + sponsor.userRevoked(bob), sponsor.userCredited(bob));
    }

    /// @notice L-01 & Contract Creation: maxFeePerGas < block.basefee and to == address(0) are rejected.
    function test_L01_basefeeAndContractCreationRejected() public {
        vm.fee(2 gwei);
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 1, 100_000, 1 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, 100_000, 2 gwei, abi.encodeCall(IdentityProbe.ping, ()))));

        // Contract creation (call_.to == address(0)) is always rejected
        ISponsor.PaymentContext memory createCtx = _ctx(alice, 2, 100_000, 2 gwei, hex"6000");
        createCtx.calls[0].to = address(0);
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(createCtx));
    }

    /// @notice L-03: Constructor rejects zero registry address.
    function test_L03_constructorRejectsZeroRegistry() public {
        vm.expectRevert(PolicySponsor.ZeroAddress.selector);
        new PolicySponsor(admin, address(0), signer);
    }

    function _ctx(address sender, uint64 nonce, uint64 gasLimit, uint256 maxFee, bytes memory data)
        internal
        view
        returns (ISponsor.PaymentContext memory)
    {
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: address(probe), value: 0, data: data});
        return ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: sender,
            nonce: nonce,
            gasLimit: gasLimit,
            maxFeePerGas: maxFee,
            maxPriorityFeePerGas: maxFee,
            calls: calls,
            payerData: ""
        });
    }
}
