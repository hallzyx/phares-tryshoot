// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ISponsor} from "./interfaces/ISponsor.sol";
import {ISponsorRegistry} from "./interfaces/ISponsorRegistry.sol";

/// @title PolicySponsor
/// @notice Reusable Pharos `willPay` payer. Quotas are reserved inside `willPay`, so an accepted
///         sponsorship still consumes quota when the application body reverts (the protocol keeps
///         this frame). A `false` return writes nothing, matching the protocol's rollback of a
///         failed authorization frame.
/// @dev Quota is denominated in worst-case wei: `gasLimit * maxFeePerGas`. The vault is later
///      charged `gasUsed * effectiveGasPrice`, which is at most that product when `maxFeePerGas`
///      is at least the base fee. This contract does not custody the vault; `SponsorRegistry.lock`
///      does. Admins must keep `globalCap` inside what the vault can actually settle.
contract PolicySponsor is ISponsor, AccessControl, EIP712 {
    bytes32 public constant POLICY_ROLE = keccak256("POLICY_ROLE");
    bytes32 public constant QUOTA_ROLE = keccak256("QUOTA_ROLE");

    bytes32 public constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address sender,address target,bytes4 selector,bytes32 dataHash,uint64 maxGasLimit,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,uint256 maxValue,uint256 nonce,uint256 expiry)"
    );

    enum VoucherMode {
        Off,
        Optional,
        Required
    }

    struct Voucher {
        address sender;
        address target;
        bytes4 selector;
        bytes32 dataHash;
        uint64 maxGasLimit;
        uint256 maxFeePerGas;
        uint256 maxPriorityFeePerGas;
        uint256 maxValue;
        uint256 nonce;
        uint256 expiry;
    }

    struct Decision {
        bool ok;
        address sender;
        uint64 nonce;
        address target;
        bytes4 selector;
        uint256 value;
        uint256 reserve;
        bool useVoucher;
        uint256 voucherNonce;
    }

    error ZeroAddress();
    error Frozen(address user);
    error CapExceeded();
    error PeriodInvalid();
    error RegistryUnset();
    error NothingToDeposit();

    event TargetAllowed(address indexed target, bool allowed);
    event SelectorAllowed(address indexed target, bytes4 indexed selector, bool allowed);
    event SignerSet(address indexed signer, bool allowed);
    event GlobalCapSet(uint256 cap);
    event GlobalCredited(address indexed admin, uint256 amount, uint256 remaining);
    event UserCredited(address indexed user, uint256 amount, uint256 remaining);
    event QuotaFrozen(address indexed user, bool frozen);
    event Sponsored(
        address indexed sender,
        uint64 indexed nonce,
        address indexed target,
        bytes4 selector,
        uint256 reserveWei,
        uint256 value
    );
    event PausedSet(address indexed by, bool paused);
    event BreakerTripped(address indexed by, string reason);
    event BreakerReset(address indexed by);
    event Deposited(address indexed registry, uint256 amount);

    address public immutable registry;

    uint64 public maxGasLimit;
    uint256 public maxFeePerGasCap;
    uint256 public maxPriorityFeePerGasCap;
    uint256 public maxValue;
    uint256 public maxDataLength;
    uint256 public maxPayerDataLength;
    uint256 public periodSeconds;
    uint256 public defaultPeriodBudget;
    uint256 public globalPeriodBudget;
    uint256 public globalCap;
    uint256 public globalRemaining;
    uint256 public totalGlobalCredited;
    uint256 public totalConsumed;
    VoucherMode public voucherMode;
    bool public paused;
    bool public breakerTripped;
    string public breakerReason;

    mapping(address => bool) public targetAllowed;
    mapping(address => mapping(bytes4 => bool)) public selectorAllowed;
    mapping(address => bool) public signers;
    mapping(address => uint256) public userQuota;
    mapping(address => uint256) public userCredited;
    mapping(address => uint256) public userConsumed;
    mapping(address => uint256) public userPeriodBudget;
    mapping(address => bool) public quotaFrozen;
    mapping(address => mapping(uint256 => uint256)) public periodSpent;
    mapping(uint256 => uint256) public globalPeriodSpent;
    mapping(address => mapping(uint64 => bool)) public txNonceUsed;
    mapping(address => mapping(uint256 => bool)) public voucherUsed;

    bool private _entered;

    constructor(address admin, address registry_, address initialSigner) EIP712("PolicySponsor", "1") {
        if (admin == address(0)) revert ZeroAddress();
        registry = registry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(POLICY_ROLE, admin);
        _grantRole(QUOTA_ROLE, admin);
        if (initialSigner != address(0)) {
            signers[initialSigner] = true;
            emit SignerSet(initialSigner, true);
        }
        maxGasLimit = 1_500_000;
        maxFeePerGasCap = 100 gwei;
        maxPriorityFeePerGasCap = 20 gwei;
        maxValue = 0;
        maxDataLength = 4096;
        maxPayerDataLength = 1024;
        periodSeconds = 1 days;
        defaultPeriodBudget = 1 ether;
        globalPeriodBudget = 10 ether;
        voucherMode = VoucherMode.Optional;
    }

    receive() external payable {}

    /// @inheritdoc ISponsor
    function willPay(PaymentContext calldata ctx) external override returns (bool willing) {
        if (_entered) return false;
        _entered = true;
        Decision memory decision = _evaluate(ctx);
        if (decision.ok) {
            _consume(decision);
            emit Sponsored(decision.sender, decision.nonce, decision.target, decision.selector, decision.reserve, decision.value);
            willing = true;
        }
        _entered = false;
    }

    /// @notice Same decision as `willPay` without writing. `eth_call` it `from` the sender.
    function preview(PaymentContext calldata ctx) external view returns (bool ok, uint256 reserve) {
        Decision memory decision = _evaluate(ctx);
        return (decision.ok, decision.reserve);
    }

    function effectivePeriodBudget(address user) public view returns (uint256) {
        uint256 custom = userPeriodBudget[user];
        return custom == 0 ? defaultPeriodBudget : custom;
    }

    function hashVoucher(Voucher calldata voucher) external view returns (bytes32) {
        return _hashTypedDataV4(_structHash(voucher));
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function depositToRegistry() external payable onlyRole(QUOTA_ROLE) {
        if (registry == address(0)) revert RegistryUnset();
        if (msg.value == 0) revert NothingToDeposit();
        ISponsorRegistry(registry).lock{value: msg.value}();
        emit Deposited(registry, msg.value);
    }

    function setTargetAllowed(address target, bool allowed) external onlyRole(POLICY_ROLE) {
        if (target == address(0)) revert ZeroAddress();
        targetAllowed[target] = allowed;
        emit TargetAllowed(target, allowed);
    }

    function setSelectorAllowed(address target, bytes4 selector, bool allowed) external onlyRole(POLICY_ROLE) {
        if (target == address(0)) revert ZeroAddress();
        selectorAllowed[target][selector] = allowed;
        emit SelectorAllowed(target, selector, allowed);
    }

    function setSigner(address signer, bool allowed) external onlyRole(POLICY_ROLE) {
        if (signer == address(0)) revert ZeroAddress();
        signers[signer] = allowed;
        emit SignerSet(signer, allowed);
    }

    function setVoucherMode(VoucherMode mode) external onlyRole(POLICY_ROLE) {
        voucherMode = mode;
    }

    function setCaps(
        uint64 gasLimitCap,
        uint256 feeCap,
        uint256 priorityCap,
        uint256 valueCap,
        uint256 dataCap,
        uint256 payerDataCap
    ) external onlyRole(POLICY_ROLE) {
        if (gasLimitCap == 0 || feeCap == 0 || dataCap == 0 || payerDataCap == 0) revert CapExceeded();
        if (priorityCap > feeCap) revert CapExceeded();
        maxGasLimit = gasLimitCap;
        maxFeePerGasCap = feeCap;
        maxPriorityFeePerGasCap = priorityCap;
        maxValue = valueCap;
        maxDataLength = dataCap;
        maxPayerDataLength = payerDataCap;
    }

    function setPeriodSeconds(uint256 periodSeconds_) external onlyRole(POLICY_ROLE) {
        if (periodSeconds_ == 0 || periodSeconds_ > 365 days) revert PeriodInvalid();
        periodSeconds = periodSeconds_;
    }

    function setDefaultPeriodBudget(uint256 budget) external onlyRole(QUOTA_ROLE) {
        defaultPeriodBudget = budget;
    }

    function setUserPeriodBudget(address user, uint256 budget) external onlyRole(QUOTA_ROLE) {
        if (user == address(0)) revert ZeroAddress();
        userPeriodBudget[user] = budget;
    }

    function setGlobalPeriodBudget(uint256 budget) external onlyRole(QUOTA_ROLE) {
        globalPeriodBudget = budget;
    }

    function setGlobalCap(uint256 cap) external onlyRole(QUOTA_ROLE) {
        if (cap < globalRemaining) revert CapExceeded();
        globalCap = cap;
        emit GlobalCapSet(cap);
    }

    function creditGlobal(uint256 amount) external onlyRole(QUOTA_ROLE) {
        uint256 next = globalRemaining + amount;
        if (next > globalCap) revert CapExceeded();
        globalRemaining = next;
        totalGlobalCredited += amount;
        emit GlobalCredited(msg.sender, amount, next);
    }

    function creditUser(address user, uint256 amount) external onlyRole(QUOTA_ROLE) {
        if (user == address(0)) revert ZeroAddress();
        if (quotaFrozen[user]) revert Frozen(user);
        userQuota[user] += amount;
        userCredited[user] += amount;
        emit UserCredited(user, amount, userQuota[user]);
    }

    function freezeQuota(address user, bool frozen) external onlyRole(QUOTA_ROLE) {
        if (user == address(0)) revert ZeroAddress();
        quotaFrozen[user] = frozen;
        emit QuotaFrozen(user, frozen);
    }

    function setPaused(bool next) external onlyRole(POLICY_ROLE) {
        paused = next;
        emit PausedSet(msg.sender, next);
    }

    function tripBreaker(string calldata reason) external onlyRole(POLICY_ROLE) {
        breakerTripped = true;
        breakerReason = reason;
        emit BreakerTripped(msg.sender, reason);
    }

    function resetBreaker() external onlyRole(POLICY_ROLE) {
        breakerTripped = false;
        breakerReason = "";
        emit BreakerReset(msg.sender);
    }

    function supportsInterface(bytes4 interfaceId) public view override(AccessControl) returns (bool) {
        return interfaceId == type(ISponsor).interfaceId || AccessControl.supportsInterface(interfaceId);
    }

    function _consume(Decision memory decision) private {
        userQuota[decision.sender] -= decision.reserve;
        userConsumed[decision.sender] += decision.reserve;
        globalRemaining -= decision.reserve;
        totalConsumed += decision.reserve;
        uint256 period = block.timestamp / periodSeconds;
        periodSpent[decision.sender][period] += decision.reserve;
        globalPeriodSpent[period] += decision.reserve;
        txNonceUsed[decision.sender][decision.nonce] = true;
        if (decision.useVoucher) voucherUsed[decision.sender][decision.voucherNonce] = true;
    }

    function _evaluate(PaymentContext calldata ctx) private view returns (Decision memory decision) {
        decision.sender = ctx.sender;
        decision.nonce = ctx.nonce;
        if (paused || breakerTripped) return decision;
        if (msg.sender != ctx.sender || tx.origin != msg.sender || ctx.sender == address(0)) return decision;
        if (ctx.chainId != block.chainid) return decision;
        if (ctx.calls.length != 1) return decision;
        if (ctx.payerData.length > maxPayerDataLength) return decision;

        Call calldata call_ = ctx.calls[0];
        if (call_.data.length > maxDataLength) return decision;
        if (call_.value > maxValue) return decision;
        if (!targetAllowed[call_.to]) return decision;

        bytes4 selector = call_.data.length >= 4 ? bytes4(call_.data) : bytes4(0);
        if (!selectorAllowed[call_.to][selector]) return decision;

        if (ctx.gasLimit == 0 || ctx.gasLimit > maxGasLimit) return decision;
        if (ctx.maxFeePerGas == 0 || ctx.maxFeePerGas > maxFeePerGasCap) return decision;
        if (ctx.maxPriorityFeePerGas > ctx.maxFeePerGas) return decision;
        if (ctx.maxPriorityFeePerGas > maxPriorityFeePerGasCap) return decision;
        if (txNonceUsed[ctx.sender][ctx.nonce]) return decision;
        if (ctx.maxFeePerGas > type(uint256).max / ctx.gasLimit) return decision;

        uint256 reserve = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
        if (userQuota[ctx.sender] < reserve || globalRemaining < reserve) return decision;

        uint256 period = block.timestamp / periodSeconds;
        uint256 userBudget = effectivePeriodBudget(ctx.sender);
        if (periodSpent[ctx.sender][period] + reserve > userBudget) return decision;
        if (globalPeriodSpent[period] + reserve > globalPeriodBudget) return decision;

        bool useVoucher = false;
        uint256 voucherNonce = 0;
        if (voucherMode == VoucherMode.Required || (voucherMode == VoucherMode.Optional && ctx.payerData.length != 0)) {
            (bool voucherOk, uint256 nonce) = _voucherOk(ctx, call_, selector);
            if (!voucherOk) return decision;
            useVoucher = true;
            voucherNonce = nonce;
        }

        decision.ok = true;
        decision.target = call_.to;
        decision.selector = selector;
        decision.value = call_.value;
        decision.reserve = reserve;
        decision.useVoucher = useVoucher;
        decision.voucherNonce = voucherNonce;
    }

    function _voucherOk(PaymentContext calldata ctx, Call calldata call_, bytes4 selector)
        private
        view
        returns (bool ok, uint256 nonce)
    {
        (bool decoded, Voucher memory voucher, bytes memory signature) = _decodeVoucher(ctx.payerData);
        if (!decoded || signature.length != 65) return (false, 0);
        if (voucher.sender != ctx.sender || voucher.target != call_.to || voucher.selector != selector) return (false, 0);
        if (voucher.dataHash != keccak256(call_.data)) return (false, 0);
        if (ctx.gasLimit > voucher.maxGasLimit) return (false, 0);
        if (ctx.maxFeePerGas > voucher.maxFeePerGas || ctx.maxPriorityFeePerGas > voucher.maxPriorityFeePerGas) {
            return (false, 0);
        }
        if (call_.value > voucher.maxValue) return (false, 0);
        if (voucher.expiry < block.timestamp) return (false, 0);
        if (voucherUsed[ctx.sender][voucher.nonce]) return (false, 0);

        bytes32 digest = _hashTypedDataV4(_structHash(voucher));
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || !signers[recovered]) return (false, 0);
        return (true, voucher.nonce);
    }

    function _decodeVoucher(bytes calldata data)
        private
        view
        returns (bool ok, Voucher memory voucher, bytes memory signature)
    {
        if (data.length == 0) return (false, voucher, signature);
        try this.externalDecodeVoucher(data) returns (Voucher memory decoded, bytes memory sig) {
            return (true, decoded, sig);
        } catch {
            return (false, voucher, signature);
        }
    }

    /// @notice Public only so `willPay` can catch a malformed `payerData` without reverting the frame.
    function externalDecodeVoucher(bytes calldata data) external pure returns (Voucher memory voucher, bytes memory signature) {
        return abi.decode(data, (Voucher, bytes));
    }

    function _structHash(Voucher memory voucher) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                VOUCHER_TYPEHASH,
                voucher.sender,
                voucher.target,
                voucher.selector,
                voucher.dataHash,
                voucher.maxGasLimit,
                voucher.maxFeePerGas,
                voucher.maxPriorityFeePerGas,
                voucher.maxValue,
                voucher.nonce,
                voucher.expiry
            )
        );
    }
}
