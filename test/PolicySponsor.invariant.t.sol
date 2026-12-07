// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ISponsor} from "../src/interfaces/ISponsor.sol";
import {PolicySponsor} from "../src/PolicySponsor.sol";
import {IdentityProbe} from "../src/demo/IdentityProbe.sol";

contract PolicySponsorHandler is Test {
    PolicySponsor public immutable sponsor;
    IdentityProbe public immutable probe;
    address public immutable admin;
    address[] internal _users;

    mapping(address => uint256) public ghostUserCredited;
    mapping(address => uint256) public ghostUserRevoked;
    mapping(address => uint256) public ghostUserConsumed;
    uint256 public ghostGlobalCredited;
    uint256 public ghostGlobalRevoked;

    constructor(PolicySponsor sponsor_, IdentityProbe probe_, address admin_) {
        sponsor = sponsor_;
        probe = probe_;
        admin = admin_;
        _users.push(makeAddr("inv-a"));
        _users.push(makeAddr("inv-b"));
        _users.push(makeAddr("inv-c"));
    }

    function usersList() external view returns (address[] memory) {
        return _users;
    }

    function credit(uint256 amount, uint8 who) external {
        amount = bound(amount, 1, 0.5 ether);
        address user = _users[who % _users.length];
        if (sponsor.globalRemaining() + amount > sponsor.globalCap()) return;
        vm.startPrank(admin);
        sponsor.creditGlobal(amount);
        sponsor.creditUser(user, amount);
        vm.stopPrank();
        ghostGlobalCredited += amount;
        ghostUserCredited[user] += amount;
    }

    function revoke(uint256 amount, uint8 who) external {
        address user = _users[who % _users.length];
        uint256 uq = sponsor.userQuota(user);
        uint256 gr = sponsor.globalRemaining();
        if (uq == 0 && gr == 0) return;
        vm.startPrank(admin);
        if (uq > 0) {
            uint256 uAmt = bound(amount, 1, uq);
            sponsor.debitUser(user, uAmt);
            ghostUserRevoked[user] += uAmt;
        }
        if (gr > 0) {
            uint256 gAmt = bound(amount, 1, gr);
            sponsor.debitGlobal(gAmt);
            ghostGlobalRevoked += gAmt;
        }
        vm.stopPrank();
    }

    function changePeriod(uint32 newPeriod) external {
        uint256 p = bound(newPeriod, 1 hours, 30 days);
        vm.prank(admin);
        sponsor.setPeriodSeconds(p);
    }

    function spend(uint32 gasLimit, uint64 feeGwei, uint8 who, uint64 salt) external {
        gasLimit = uint32(bound(gasLimit, 21_000, sponsor.maxGasLimit()));
        uint256 fee = bound(feeGwei, 1, 20) * 1 gwei;
        address user = _users[who % _users.length];
        uint64 nonce = uint64(uint256(keccak256(abi.encode(user, salt, sponsor.userConsumed(user)))));

        ISponsor.Call[] memory calls = new ISponsor.Call[](1);
        calls[0] = ISponsor.Call({to: address(probe), value: 0, data: abi.encodeCall(IdentityProbe.ping, ())});
        ISponsor.PaymentContext memory ctx = ISponsor.PaymentContext({
            chainId: block.chainid,
            sender: user,
            nonce: nonce,
            gasLimit: gasLimit,
            maxFeePerGas: fee,
            maxPriorityFeePerGas: 1 gwei,
            calls: calls,
            payerData: ""
        });

        uint256 before = sponsor.userConsumed(user);
        vm.prank(user, user);
        bool ok = sponsor.willPay(ctx);
        if (ok) {
            uint256 reserve = uint256(gasLimit) * fee;
            ghostUserConsumed[user] += reserve;
            assertEq(sponsor.userConsumed(user) - before, reserve);
        } else {
            assertEq(sponsor.userConsumed(user), before);
        }
    }
}

contract PolicySponsorInvariantTest is Test {
    PolicySponsor internal sponsor;
    PolicySponsorHandler internal handler;

    function setUp() public {
        address admin = makeAddr("admin");
        vm.chainId(688689);
        vm.warp(1_700_000_000);
        IdentityProbe probe = new IdentityProbe();
        sponsor = new PolicySponsor(admin, address(0xBEEF), address(0));
        vm.startPrank(admin);
        sponsor.setGlobalCap(1_000 ether);
        sponsor.setDefaultPeriodBudget(50 ether);
        sponsor.setGlobalPeriodBudget(50 ether);
        sponsor.setTargetAllowed(address(probe), true);
        sponsor.setSelectorAllowed(address(probe), probe.ping.selector, true);
        vm.stopPrank();

        handler = new PolicySponsorHandler(sponsor, probe, admin);
        bytes4[] memory selectors = new bytes4[](4);
        selectors[0] = handler.credit.selector;
        selectors[1] = handler.spend.selector;
        selectors[2] = handler.revoke.selector;
        selectors[3] = handler.changePeriod.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    function invariant_globalSolvent() public view {
        assertEq(
            sponsor.globalRemaining() + sponsor.totalConsumed() + sponsor.totalGlobalRevoked(),
            sponsor.totalGlobalCredited()
        );
        assertLe(sponsor.globalRemaining(), sponsor.globalCap());
        assertLe(sponsor.totalConsumed() + sponsor.totalGlobalRevoked(), sponsor.totalGlobalCredited());
        assertEq(sponsor.totalGlobalRevoked(), handler.ghostGlobalRevoked());
    }

    function invariant_usersNeverExceedCredits() public view {
        address[] memory users = handler.usersList();
        uint256 period = sponsor.currentPeriod();
        for (uint256 i; i < users.length; ++i) {
            address user = users[i];
            assertLe(sponsor.userConsumed(user) + sponsor.userRevoked(user), sponsor.userCredited(user));
            assertEq(
                sponsor.userQuota(user) + sponsor.userConsumed(user) + sponsor.userRevoked(user),
                sponsor.userCredited(user)
            );
            assertEq(sponsor.userConsumed(user), handler.ghostUserConsumed(user));
            assertEq(sponsor.userCredited(user), handler.ghostUserCredited(user));
            assertEq(sponsor.userRevoked(user), handler.ghostUserRevoked(user));
            assertLe(sponsor.periodSpent(user, period), sponsor.effectivePeriodBudget(user));
        }
        assertLe(sponsor.globalPeriodSpent(period), sponsor.globalPeriodBudget());
        assertEq(sponsor.totalGlobalCredited(), handler.ghostGlobalCredited());
    }
}
