// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {PolicySponsor} from "../src/PolicySponsor.sol";
import {IdentityProbe} from "../src/demo/IdentityProbe.sol";
import {MockRegistry} from "./mocks/MockRegistry.sol";

contract SequentialCaller {
    function twice(
        PolicySponsor sponsor,
        ISponsor.PaymentContext calldata first,
        ISponsor.PaymentContext calldata second
    ) external returns (bool, bool) {
        return (sponsor.willPay(first), sponsor.willPay(second));
    }
}

contract ContractCaller {
    function go(PolicySponsor sponsor, ISponsor.PaymentContext calldata ctx) external returns (bool) {
        return sponsor.willPay(ctx);
    }
}

contract PolicySponsorTest is Test {
    uint64 internal constant GAS_LIMIT = 200_000;

    PolicySponsor internal sponsor;
    IdentityProbe internal probe;
    MockRegistry internal registry;
    address internal admin;
    address internal alice;
    address internal bob;
    uint256 internal signerKey;
    address internal signer;

    function setUp() public {
        admin = makeAddr("admin");
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        (signer, signerKey) = makeAddrAndKey("signer");
        registry = new MockRegistry();
        vm.chainId(688689);
        vm.warp(1_700_000_000);
        sponsor = new PolicySponsor(admin, address(registry), signer);
        probe = new IdentityProbe();

        vm.startPrank(admin);
        sponsor.setGlobalCap(100 ether);
        sponsor.creditGlobal(50 ether);
        sponsor.creditUser(alice, 10 ether);
        sponsor.creditUser(bob, 10 ether);
        sponsor.setTargetAllowed(address(probe), true);
        sponsor.setSelectorAllowed(address(probe), probe.ping.selector, true);
        sponsor.setSelectorAllowed(address(probe), probe.revertAlways.selector, true);
        vm.stopPrank();
    }

    function test_interfaceId_matchesSpec() public view {
        assertEq(ISponsor.willPay.selector, bytes4(0x1e0cf379));
        assertEq(type(ISponsor).interfaceId, bytes4(0x1e0cf379));
        assertTrue(sponsor.supportsInterface(0x1e0cf379));
        assertTrue(sponsor.supportsInterface(type(IERC165).interfaceId));
        assertTrue(sponsor.supportsInterface(0x01ffc9a7));
        assertFalse(sponsor.supportsInterface(0xffffffff));
    }

    function test_deposit_runsErc165Probes() public {
        vm.deal(admin, 1 ether);
        vm.prank(admin);
        sponsor.depositToRegistry{value: 0.4 ether}();
        assertEq(registry.locked(address(sponsor)), 0.4 ether);
        assertEq(registry.probes(), 3);
        assertEq(address(registry).balance, 0.4 ether);
    }

    function test_willPay_debitsWorstCaseAndRecordsSender() public {
        uint256 reserve = uint256(GAS_LIMIT) * 1 gwei;
        uint256 quotaBefore = sponsor.userQuota(alice);
        uint256 globalBefore = sponsor.globalRemaining();

        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "")));

        assertEq(quotaBefore - sponsor.userQuota(alice), reserve);
        assertEq(globalBefore - sponsor.globalRemaining(), reserve);
        assertEq(sponsor.userConsumed(alice), reserve);
        assertEq(sponsor.totalConsumed(), reserve);
        assertTrue(sponsor.txNonceUsed(alice, 1));
        assertEq(sponsor.globalRemaining() + sponsor.totalConsumed(), sponsor.totalGlobalCredited());

        vm.prank(alice, alice);
        probe.ping();
        assertEq(probe.lastSender(), alice);
        assertEq(probe.lastOrigin(), alice);
        assertEq(probe.calls(), 1);
    }

    function test_appRevert_keepsQuotaDebit() public {
        bytes memory data = abi.encodeCall(IdentityProbe.revertAlways, ());
        uint256 before = sponsor.userQuota(alice);

        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 4, GAS_LIMIT, data)));
        uint256 mid = sponsor.userQuota(alice);
        assertLt(mid, before);

        vm.prank(alice, alice);
        (bool ok,) = address(probe).call(data);
        assertFalse(ok);
        assertEq(sponsor.userQuota(alice), mid);
        assertEq(sponsor.userConsumed(alice), before - mid);
    }

    function test_rejectedWillPay_writesNothing() public {
        uint256 quota = sponsor.userQuota(alice);
        uint256 global = sponsor.globalRemaining();
        ISponsor.PaymentContext memory ctx = _ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "");
        ctx.chainId = 1;

        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.userQuota(alice), quota);
        assertEq(sponsor.globalRemaining(), global);
        assertEq(sponsor.totalConsumed(), 0);
        assertFalse(sponsor.txNonceUsed(alice, 1));
    }

    function test_senderMismatch_andContractCaller_rejected() public {
        ISponsor.PaymentContext memory ctx = _ctx(bob, 1, GAS_LIMIT, probe.ping.selector, "");
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(ctx));

        ContractCaller caller = new ContractCaller();
        ISponsor.PaymentContext memory asCaller = _ctx(address(caller), 1, GAS_LIMIT, probe.ping.selector, "");
        vm.deal(address(caller), 0);
        vm.prank(address(caller), alice);
        assertFalse(caller.go(sponsor, asCaller));
        assertEq(sponsor.userConsumed(address(caller)), 0);
    }

    function test_callIsolation_rejectsExtraCallsUnknownSelectorAndValue() public {
        ISponsor.PaymentContext memory ctx = _ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "");
        ISponsor.Call[] memory two = new ISponsor.Call[](2);
        two[0] = ctx.calls[0];
        two[1] = ctx.calls[0];
        ctx.calls = two;
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(ctx));

        ISponsor.PaymentContext memory unknown = _ctx(alice, 1, GAS_LIMIT, bytes4(0xdeadbeef), "");
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(unknown));

        ISponsor.PaymentContext memory valued = _ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "");
        valued.calls[0].value = 1;
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(valued));

        ISponsor.PaymentContext memory emptyCalls = _ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "");
        emptyCalls.calls = new ISponsor.Call[](0);
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(emptyCalls));
    }

    function test_feeAndGasCaps() public {
        ISponsor.PaymentContext memory highFee = _ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "");
        highFee.maxFeePerGas = sponsor.maxFeePerGasCap() + 1;
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(highFee));

        ISponsor.PaymentContext memory priority = _ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "");
        priority.maxPriorityFeePerGas = priority.maxFeePerGas + 1;
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(priority));

        ISponsor.PaymentContext memory gas_ = _ctx(alice, 1, sponsor.maxGasLimit() + 1, probe.ping.selector, "");
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(gas_));
    }

    function test_pauseAndBreaker_blockWithoutDebit() public {
        vm.prank(admin);
        sponsor.setPaused(true);
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "")));
        assertEq(sponsor.totalConsumed(), 0);

        vm.prank(admin);
        sponsor.setPaused(false);
        vm.prank(admin);
        sponsor.tripBreaker("manual");
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "")));

        vm.prank(admin);
        sponsor.resetBreaker();
        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "")));
    }

    function test_sameNonce_cannotDebitTwice() public {
        SequentialCaller seq = new SequentialCaller();
        vm.prank(admin);
        sponsor.creditUser(address(seq), 10 ether);
        ISponsor.PaymentContext memory first = _ctx(address(seq), 9, GAS_LIMIT, probe.ping.selector, "");
        ISponsor.PaymentContext memory second = _ctx(address(seq), 9, GAS_LIMIT, probe.ping.selector, "");
        vm.prank(address(seq), address(seq));
        (bool a, bool b) = seq.twice(sponsor, first, second);
        assertTrue(a);
        assertFalse(b);
        assertEq(sponsor.userConsumed(address(seq)), uint256(GAS_LIMIT) * 1 gwei);
    }

    function test_microPool_allowsOnlyOne() public {
        PolicySponsor tiny = new PolicySponsor(admin, address(registry), signer);
        uint256 reserve = uint256(GAS_LIMIT) * 1 gwei;
        vm.startPrank(admin);
        tiny.setGlobalCap(reserve);
        tiny.creditGlobal(reserve);
        tiny.creditUser(alice, reserve);
        tiny.creditUser(bob, reserve);
        tiny.setGlobalPeriodBudget(reserve);
        tiny.setDefaultPeriodBudget(reserve);
        tiny.setTargetAllowed(address(probe), true);
        tiny.setSelectorAllowed(address(probe), probe.ping.selector, true);
        vm.stopPrank();

        vm.prank(alice, alice);
        assertTrue(tiny.willPay(_ctxOn(tiny, alice, 1)));
        vm.prank(bob, bob);
        assertFalse(tiny.willPay(_ctxOn(tiny, bob, 1)));
        assertEq(tiny.globalRemaining(), 0);
        assertEq(tiny.userConsumed(bob), 0);
        assertEq(tiny.totalConsumed(), reserve);
    }

    function test_periodBudget_stopsSecondDebit() public {
        uint256 reserve = uint256(GAS_LIMIT) * 1 gwei;
        vm.prank(admin);
        sponsor.setUserPeriodBudget(alice, reserve);
        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "")));
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(_ctx(alice, 2, GAS_LIMIT, probe.ping.selector, "")));
        uint256 period = block.timestamp / sponsor.periodSeconds();
        assertEq(sponsor.periodSpent(alice, period), reserve);
    }

    function test_zeroQuotaUser_rejected() public {
        address carol = makeAddr("carol");
        vm.prank(carol, carol);
        assertFalse(sponsor.willPay(_ctx(carol, 1, GAS_LIMIT, probe.ping.selector, "")));
        assertEq(sponsor.userConsumed(carol), 0);
    }

    function test_frozenQuota_rejectsFurtherCredit() public {
        vm.startPrank(admin);
        sponsor.freezeQuota(alice, true);
        vm.expectRevert(abi.encodeWithSelector(PolicySponsor.Frozen.selector, alice));
        sponsor.creditUser(alice, 1);
        vm.stopPrank();
        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, "")));
    }

    function test_voucher_bindsCalldataAndReplay() public {
        vm.prank(admin);
        sponsor.setVoucherMode(PolicySponsor.VoucherMode.Required);

        bytes memory data = abi.encodeCall(IdentityProbe.ping, ());
        ISponsor.PaymentContext memory ctx = _ctx(alice, 3, GAS_LIMIT, data);
        ctx.payerData = _voucher(alice, 11, data, block.timestamp + 1 hours);

        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(ctx));
        assertTrue(sponsor.voucherUsed(alice, 11));

        ctx.nonce = 4;
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.userConsumed(alice), uint256(GAS_LIMIT) * 1 gwei);

        ISponsor.PaymentContext memory other = _ctx(alice, 5, GAS_LIMIT, data);
        other.payerData = _voucher(alice, 12, abi.encodeCall(IdentityProbe.revertAlways, ()), block.timestamp + 1 hours);
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(other));
    }

    function test_voucher_expiredOrBadSigner_rejected() public {
        vm.prank(admin);
        sponsor.setVoucherMode(PolicySponsor.VoucherMode.Required);
        bytes memory data = abi.encodeCall(IdentityProbe.ping, ());
        ISponsor.PaymentContext memory ctx = _ctx(alice, 3, GAS_LIMIT, data);
        ctx.payerData = _voucher(alice, 1, data, block.timestamp - 1);
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(ctx));

        ctx.payerData = hex"1234";
        vm.prank(alice, alice);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.totalConsumed(), 0);
    }

    function test_preview_matchesWillPay_withoutWriting() public {
        ISponsor.PaymentContext memory ctx = _ctx(alice, 8, GAS_LIMIT, probe.ping.selector, "");
        vm.prank(alice, alice);
        (bool ok, uint256 reserve) = sponsor.preview(ctx);
        assertTrue(ok);
        assertEq(reserve, uint256(GAS_LIMIT) * 1 gwei);
        assertEq(sponsor.totalConsumed(), 0);

        vm.prank(alice, alice);
        assertTrue(sponsor.willPay(ctx));
        assertEq(sponsor.totalConsumed(), reserve);
    }

    function test_voucherDigestFixture() public view {
        PolicySponsor.Voucher memory voucher = PolicySponsor.Voucher({
            sender: address(0x1111111111111111111111111111111111111111),
            target: address(0x2222222222222222222222222222222222222222),
            selector: bytes4(0x12345678),
            dataHash: keccak256("ping"),
            maxGasLimit: 200_000,
            maxFeePerGas: 1 gwei,
            maxPriorityFeePerGas: 1 gwei,
            maxValue: 0,
            nonce: 7,
            expiry: 1_700_003_600
        });
        console2.log("sponsor");
        console2.logAddress(address(sponsor));
        console2.log("typehash");
        console2.logBytes32(sponsor.VOUCHER_TYPEHASH());
        console2.log("domain");
        console2.logBytes32(sponsor.domainSeparator());
        console2.log("digest");
        console2.logBytes32(sponsor.hashVoucher(voucher));
    }

    function test_accountingIdentity() public {
        vm.prank(alice, alice);
        sponsor.willPay(_ctx(alice, 1, GAS_LIMIT, probe.ping.selector, ""));
        assertEq(sponsor.globalRemaining() + sponsor.totalConsumed(), sponsor.totalGlobalCredited());
        assertEq(sponsor.userQuota(alice) + sponsor.userConsumed(alice), sponsor.userCredited(alice));
    }

    function _ctx(address sender, uint64 nonce, uint64 gasLimit, bytes4 selector, bytes memory tail)
        internal
        view
        returns (ISponsor.PaymentContext memory ctx)
    {
        return _ctx(sender, nonce, gasLimit, abi.encodePacked(selector, tail));
    }

    function _ctx(address sender, uint64 nonce, uint64 gasLimit, bytes memory data)
        internal
        view
        returns (ISponsor.PaymentContext memory ctx)
    {
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: address(probe), value: 0, data: data});
        ctx = ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: sender,
            nonce: nonce,
            gasLimit: gasLimit,
            maxFeePerGas: 1 gwei,
            maxPriorityFeePerGas: 1 gwei,
            calls: calls,
            payerData: ""
        });
    }

    function _ctxOn(PolicySponsor, address sender, uint64 nonce)
        internal
        view
        returns (ISponsor.PaymentContext memory)
    {
        return _ctx(sender, nonce, GAS_LIMIT, probe.ping.selector, "");
    }

    function _voucher(address sender, uint256 nonce, bytes memory data, uint256 expiry) internal view returns (bytes memory) {
        PolicySponsor.Voucher memory voucher = PolicySponsor.Voucher({
            sender: sender,
            target: address(probe),
            selector: bytes4(data),
            dataHash: keccak256(data),
            maxGasLimit: GAS_LIMIT,
            maxFeePerGas: 1 gwei,
            maxPriorityFeePerGas: 1 gwei,
            maxValue: 0,
            nonce: nonce,
            expiry: expiry
        });
        bytes32 digest = sponsor.hashVoucher(voucher);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);
        return abi.encode(voucher, abi.encodePacked(r, s, v));
    }
}
