// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {PolicySponsor} from "../src/PolicySponsor.sol";
import {IdentityProbe} from "../src/demo/IdentityProbe.sol";

contract PolicySponsorFuzzTest is Test {
    PolicySponsor internal sponsor;
    IdentityProbe internal probe;
    address internal admin;
    address internal alice;

    function setUp() public {
        admin = makeAddr("admin");
        alice = makeAddr("alice");
        vm.chainId(688689);
        vm.warp(1_700_000_000);
        sponsor = new PolicySponsor(admin, address(0xBEEF), address(0));
        probe = new IdentityProbe();
        vm.startPrank(admin);
        sponsor.setGlobalCap(type(uint128).max);
        sponsor.creditGlobal(type(uint128).max / 2);
        sponsor.creditUser(alice, 100 ether);
        sponsor.setDefaultPeriodBudget(100 ether);
        sponsor.setGlobalPeriodBudget(100 ether);
        sponsor.setTargetAllowed(address(probe), true);
        sponsor.setSelectorAllowed(address(probe), probe.ping.selector, true);
        vm.stopPrank();
    }

    function testFuzz_quotaNeverIncreasesAndStaysSolvent(uint64 gasLimit, uint96 fee, uint64 nonce, uint8 shape) public {
        gasLimit = uint64(bound(gasLimit, 0, 3_000_000));
        fee = uint96(bound(fee, 0, 200 gwei));

        ISponsor.Call[] memory calls;
        if (shape % 5 == 0) calls = new ISponsor.Call[](0);
        else if (shape % 5 == 1) {
            calls = new ISponsor.Call[](2);
            calls[0] = ISponsor.Call({to: address(probe), value: 0, data: abi.encodeCall(IdentityProbe.ping, ())});
            calls[1] = calls[0];
        } else {
            calls = new ISponsor.Call[](1);
            calls[0] = ISponsor.Call({to: address(probe), value: 0, data: abi.encodeCall(IdentityProbe.ping, ())});
        }

        ISponsor.PaymentContext memory ctx = ISponsor.PaymentContext({
            chainId: shape % 11 == 0 ? block.chainid + 1 : block.chainid,
            sender: alice,
            nonce: nonce,
            gasLimit: gasLimit,
            maxFeePerGas: fee,
            maxPriorityFeePerGas: fee,
            calls: calls,
            payerData: shape % 7 == 0 ? bytes(hex"abcdef") : bytes("")
        });

        uint256 quotaBefore = sponsor.userQuota(alice);
        uint256 globalBefore = sponsor.globalRemaining();
        uint256 consumedBefore = sponsor.totalConsumed();

        vm.prank(alice, alice);
        bool ok = sponsor.willPay(ctx);

        if (ok) {
            uint256 reserve = uint256(gasLimit) * uint256(fee);
            assertEq(quotaBefore - sponsor.userQuota(alice), reserve);
            assertEq(globalBefore - sponsor.globalRemaining(), reserve);
            assertEq(sponsor.totalConsumed() - consumedBefore, reserve);
            assertLe(gasLimit, sponsor.maxGasLimit());
            assertLe(uint256(fee), sponsor.maxFeePerGasCap());
            assertLe(uint256(fee), sponsor.maxPriorityFeePerGasCap());
            assertEq(calls.length, 1);
        } else {
            assertEq(sponsor.userQuota(alice), quotaBefore);
            assertEq(sponsor.globalRemaining(), globalBefore);
            assertEq(sponsor.totalConsumed(), consumedBefore);
        }

        assertEq(sponsor.globalRemaining() + sponsor.totalConsumed(), sponsor.totalGlobalCredited());
        assertEq(sponsor.userQuota(alice) + sponsor.userConsumed(alice), sponsor.userCredited(alice));
        assertLe(sponsor.userConsumed(alice), sponsor.userCredited(alice));
        assertLe(sponsor.totalConsumed(), sponsor.totalGlobalCredited());
    }

    function testFuzz_unfundedSenderCannotSpend(address sender, uint64 nonce) public {
        vm.assume(sender != address(0) && sender != alice && sender != admin);
        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: address(probe), value: 0, data: abi.encodeCall(IdentityProbe.ping, ())});
        ISponsor.PaymentContext memory ctx = ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: sender,
            nonce: nonce,
            gasLimit: 100_000,
            maxFeePerGas: 1 gwei,
            maxPriorityFeePerGas: 0,
            calls: calls,
            payerData: ""
        });
        vm.prank(sender, sender);
        assertFalse(sponsor.willPay(ctx));
        assertEq(sponsor.userConsumed(sender), 0);
        assertEq(sponsor.totalConsumed(), 0);
    }
}
