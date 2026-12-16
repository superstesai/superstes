// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20, ISwapRouter02, IUniswapV3Factory, IUniswapV3Pool, ExactInputSingleParams, SafeTransfer, FullMath, TickPrice} from "./Interfaces.sol";
import {WotsVerifier} from "./WotsVerifier.sol";

/// @title SuperstesAccount
/// @notice An agent smart account whose authority is two Merkle roots of WOTS+ one-time public keys (XMSS-style key
/// trees). The AGENT tree signs trades; the OWNER tree (a separate key) sets the policy, pauses, rotates keys and
/// withdraws. Every signed call names its leaf index and the Merkle auth path of that leaf; a leaf signs once (bitmap).
/// The policy (allowed tokens, router, caps per action / UTC day / UTC week in the quote token, max slippage, pause)
/// is enforced here, on-chain, so a compromised agent brain cannot exceed it.
/// @dev Whoever sends the transaction (a relayer EOA, ECDSA) has no authority at all: nothing here reads msg.sender.
contract SuperstesAccount {
    using SafeTransfer for IERC20;

    struct KeyTree {
        bytes32 root; // Merkle root over the leaf pkHashes (parent = keccak256(left ++ right))
        bytes32 pubSeed; // WOTS+ public seed shared by every leaf of this tree
        uint8 height; // leaves = 2 ** height, auth path length = height
    }

    struct Policy {
        address quote; // the quote token caps are counted in (USDG on Robinhood Chain)
        address router; // the only router trades may go through (Uniswap SwapRouter02)
        uint256 maxPerAction; // quote-token units (USDG has 6 decimals)
        uint256 maxPerDay; // per UTC day
        uint256 maxPerWeek; // per UTC week, Monday 00:00 UTC
        uint16 maxSlippageBps; // minOut must be within this of the reference output (includes the pool fee)
    }

    /// One trade: swap exactly amountIn of tokenIn for at least minOut of tokenOut in the pool of the fee tier the
    /// policy pins for that token. One side must be the quote token, the other an allowed token.
    struct Action {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        uint256 amountIn;
        uint256 minOut;
        uint64 deadline;
    }

    bytes32 public constant EXECUTE_TAG = keccak256("Superstes.Execute.v1");
    bytes32 public constant SET_POLICY_TAG = keccak256("Superstes.SetPolicy.v1");
    bytes32 public constant SET_PAUSED_TAG = keccak256("Superstes.SetPaused.v1");
    bytes32 public constant ROTATE_AGENT_TAG = keccak256("Superstes.RotateAgent.v1");
    bytes32 public constant ROTATE_OWNER_TAG = keccak256("Superstes.RotateOwner.v1");
    bytes32 public constant WITHDRAW_TAG = keccak256("Superstes.Withdraw.v1");
    bytes32 public constant OWNER_SWAP_TAG = keccak256("Superstes.OwnerSwap.v1");
    uint8 public constant MAX_HEIGHT = 20;
    uint256 internal constant Q96 = 0x1000000000000000000000000;
    /// Window of the time-weighted average price used next to the spot price (see referenceOut).
    uint32 public constant TWAP_SECONDS = 600;

    address public immutable factory;
    KeyTree public agentKey;
    KeyTree public ownerKey;
    uint256 public agentEpoch; // +1 on every agent rotation (fresh bitmap)
    uint256 public ownerEpoch;
    uint256 public nonce; // agent actions executed
    uint256 public ownerNonce; // owner actions executed
    uint256 public agentUsed; // leaves used in the current agent epoch
    uint256 public ownerUsed;
    Policy internal _policy;
    bool public paused;
    address[] internal _allowedList;
    mapping(address => bool) public allowed;
    mapping(address => uint24) public feeOf; // the only fee tier (pool) each allowed token may trade in
    mapping(uint256 => uint256) public spentOnDay; // UTC day index => quote units
    mapping(uint256 => uint256) public spentInWeek; // UTC week index => quote units
    mapping(uint256 => mapping(uint256 => uint256)) internal _agentBits; // epoch => word => bits
    mapping(uint256 => mapping(uint256 => uint256)) internal _ownerBits;
    uint256 private _lock = 1;

    event Executed(
        uint256 indexed nonce,
        uint256 indexed leafIndex,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        uint256 notional
    );
    event LeafUsed(bool indexed owner, uint256 indexed epoch, uint256 leafIndex, uint256 nonce);
    event PolicySet(uint256 ownerNonce, Policy policy, address[] tokens, uint24[] fees);
    event PausedSet(uint256 ownerNonce, bool paused);
    event AgentRotated(uint256 ownerNonce, uint256 epoch, bytes32 root, uint8 height);
    event OwnerRotated(uint256 ownerNonce, uint256 epoch, bytes32 root, uint8 height);
    event Withdrawn(uint256 ownerNonce, address indexed token, address indexed to, uint256 amount);
    event OwnerSwapped(uint256 ownerNonce, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 notional);
    event Received(address indexed from, uint256 amount);

    error Paused();
    error Expired();
    error BadHeight();
    error BadLeaf();
    error LeafAlreadyUsed();
    error BadSignature();
    error BadPath();
    error NotQuotePair();
    error TokenNotAllowed();
    error NoPool();
    error NoTwap();
    error FeeNotAllowed(uint24 fee, uint24 pinned);
    error ZeroAmount();
    error ActionCapExceeded(uint256 notional, uint256 cap);
    error DayCapExceeded(uint256 wouldBe, uint256 cap);
    error WeekCapExceeded(uint256 wouldBe, uint256 cap);
    error SlippageTooHigh(uint256 minOut, uint256 floor);
    error ReceivedTooLittle(uint256 got, uint256 minOut);
    error BadPolicy();
    error Reentrancy();
    error EthTransferFailed();

    modifier nonReentrant() {
        if (_lock == 2) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(KeyTree memory agent, KeyTree memory owner, Policy memory p, address[] memory tokens, uint24[] memory fees) {
        factory = msg.sender;
        _checkTree(agent);
        _checkTree(owner);
        agentKey = agent;
        ownerKey = owner;
        _setPolicy(p, tokens, fees);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    // ------------------------------------------------------------------ views

    function policy() external view returns (Policy memory) {
        return _policy;
    }

    function allowedTokens() external view returns (address[] memory) {
        return _allowedList;
    }

    function allowedFees() external view returns (uint24[] memory fees) {
        fees = new uint24[](_allowedList.length);
        for (uint256 i; i < fees.length; ++i) fees[i] = feeOf[_allowedList[i]];
    }

    function dayIndex(uint256 t) public pure returns (uint256) {
        return t / 1 days;
    }

    /// @notice Weeks start Monday 00:00 UTC (1970-01-01 was a Thursday).
    function weekIndex(uint256 t) public pure returns (uint256) {
        return (t + 3 days) / 7 days;
    }

    function spentToday() external view returns (uint256) {
        return spentOnDay[dayIndex(block.timestamp)];
    }

    function spentThisWeek() external view returns (uint256) {
        return spentInWeek[weekIndex(block.timestamp)];
    }

    function agentLeavesLeft() external view returns (uint256) {
        return (uint256(1) << agentKey.height) - agentUsed;
    }

    function ownerLeavesLeft() external view returns (uint256) {
        return (uint256(1) << ownerKey.height) - ownerUsed;
    }

    function isAgentLeafUsed(uint256 leaf) external view returns (bool) {
        return (_agentBits[agentEpoch][leaf >> 8] >> (leaf & 255)) & 1 == 1;
    }

    function isOwnerLeafUsed(uint256 leaf) external view returns (bool) {
        return (_ownerBits[ownerEpoch][leaf >> 8] >> (leaf & 255)) & 1 == 1;
    }

    /// @notice The message a WOTS+ leaf signs: keccak256(abi.encode(tag, chainid, account, nonce, leafIndex, payloadHash)).
    function digest(bytes32 tag, uint256 n, uint256 leafIndex, bytes32 payloadHash) public view returns (bytes32) {
        return keccak256(abi.encode(tag, block.chainid, address(this), n, leafIndex, payloadHash));
    }

    function actionHash(Action calldata a) public pure returns (bytes32) {
        return keccak256(abi.encode(a.tokenIn, a.tokenOut, a.fee, a.amountIn, a.minOut, a.deadline));
    }

    function policyHash(Policy calldata p, address[] calldata tokens, uint24[] calldata fees) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                p.quote,
                p.router,
                p.maxPerAction,
                p.maxPerDay,
                p.maxPerWeek,
                p.maxSlippageBps,
                keccak256(abi.encodePacked(tokens)),
                keccak256(abi.encodePacked(fees))
            )
        );
    }

    function _pool(address tokenIn, address tokenOut, uint24 fee) internal view returns (address pool) {
        pool = IUniswapV3Factory(ISwapRouter02(_policy.router).factory()).getPool(tokenIn, tokenOut, fee);
        if (pool == address(0) || pool.code.length == 0) revert NoPool();
    }

    function _out(address pool, address tokenIn, uint256 sqrtP, uint256 amountIn) internal view returns (uint256) {
        if (IUniswapV3Pool(pool).token0() == tokenIn) {
            return FullMath.mulDiv(FullMath.mulDiv(amountIn, sqrtP, Q96), sqrtP, Q96);
        }
        return FullMath.mulDiv(FullMath.mulDiv(amountIn, Q96, sqrtP), Q96, sqrtP);
    }

    /// @notice Pool spot output for amountIn (no fee, no price impact).
    function spotOut(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn) public view returns (uint256) {
        address pool = _pool(tokenIn, tokenOut, fee);
        (bool ok, bytes memory r) = pool.staticcall(abi.encodeWithSelector(0x3850c7bd)); // slot0()
        if (!ok || r.length < 32) revert NoPool();
        uint256 sqrtP = abi.decode(r, (uint160));
        if (sqrtP == 0) revert NoPool();
        return _out(pool, tokenIn, sqrtP, amountIn);
    }

    /// @notice Output for amountIn at the pool's time-weighted average tick over the last TWAP_SECONDS (no fee).
    function twapOut(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn) public view returns (uint256) {
        address pool = _pool(tokenIn, tokenOut, fee);
        uint32[] memory ago = new uint32[](2);
        ago[0] = TWAP_SECONDS;
        (bool ok, bytes memory r) = pool.staticcall(abi.encodeWithSelector(0x883bdbfd, ago)); // observe(uint32[])
        if (!ok) revert NoTwap();
        (int56[] memory cum,) = abi.decode(r, (int56[], uint160[]));
        int56 delta = cum[1] - cum[0];
        int56 secs = int56(uint56(TWAP_SECONDS));
        int24 tick = int24(delta / secs);
        if (delta < 0 && delta % secs != 0) tick--;
        return _out(pool, tokenIn, TickPrice.sqrtPriceAtTick(tick), amountIn);
    }

    /// @notice The reference output for the slippage floor and for valuing sells: the larger of the spot output and
    /// the 10-minute TWAP output. Pushing the pool's spot price down in the same block (a sandwich, a flash swap, a
    /// thin pool) cannot lower it, so it can neither loosen the floor nor shrink a sell's notional below the caps.
    function referenceOut(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn) public view returns (uint256) {
        uint256 s = spotOut(tokenIn, tokenOut, fee, amountIn);
        uint256 t = twapOut(tokenIn, tokenOut, fee, amountIn);
        return s > t ? s : t;
    }

    /// @notice Everything `execute` checks except the signature. Reverts with the reason; returns the quote notional.
    /// The agent runtime eth_calls this before it spends a one-time key.
    function checkPolicy(Action calldata a) public view returns (uint256 notional) {
        if (paused) revert Paused();
        return _checkTrade(a);
    }

    /// @dev The trade checks shared by agent and owner swaps: quote pair, allowed token, pinned pool, slippage floor
    /// against max(spot, TWAP), caps per action / UTC day / UTC week. Only the agent path checks the pause flag.
    function _checkTrade(Action calldata a) internal view returns (uint256 notional) {
        if (block.timestamp > a.deadline) revert Expired();
        if (a.amountIn == 0 || a.minOut == 0) revert ZeroAmount();
        Policy memory p = _policy;
        address other;
        if (a.tokenIn == p.quote) other = a.tokenOut;
        else if (a.tokenOut == p.quote) other = a.tokenIn;
        else revert NotQuotePair();
        if (!allowed[other] || other == p.quote) revert TokenNotAllowed();
        if (a.fee != feeOf[other]) revert FeeNotAllowed(a.fee, feeOf[other]);
        uint256 expected = referenceOut(a.tokenIn, a.tokenOut, a.fee, a.amountIn);
        uint256 floor = (expected * (10_000 - p.maxSlippageBps)) / 10_000;
        if (a.minOut < floor) revert SlippageTooHigh(a.minOut, floor);
        notional = a.tokenIn == p.quote ? a.amountIn : expected;
        if (notional > p.maxPerAction) revert ActionCapExceeded(notional, p.maxPerAction);
        uint256 d = spentOnDay[dayIndex(block.timestamp)] + notional;
        if (d > p.maxPerDay) revert DayCapExceeded(d, p.maxPerDay);
        uint256 w = spentInWeek[weekIndex(block.timestamp)] + notional;
        if (w > p.maxPerWeek) revert WeekCapExceeded(w, p.maxPerWeek);
    }

    // ------------------------------------------------------------------ agent

    /// @notice Run one trade signed by the agent key tree. Anyone may submit; the signature is the only authority.
    function execute(Action calldata a, uint256 leafIndex, bytes32[67] calldata sig, bytes32[] calldata authPath)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        uint256 n = nonce;
        _useLeaf(false, leafIndex, digest(EXECUTE_TAG, n, leafIndex, actionHash(a)), sig, authPath);
        nonce = n + 1;
        uint256 notional = checkPolicy(a);
        amountOut = _swap(a, notional);
        emit Executed(n, leafIndex, a.tokenIn, a.tokenOut, a.amountIn, amountOut, notional);
    }

    /// @dev Count the notional against the caps, swap through the pinned pool, check what arrived.
    function _swap(Action calldata a, uint256 notional) private returns (uint256 amountOut) {
        spentOnDay[dayIndex(block.timestamp)] += notional;
        spentInWeek[weekIndex(block.timestamp)] += notional;
        address router = _policy.router;
        IERC20 tin = IERC20(a.tokenIn);
        uint256 before = IERC20(a.tokenOut).balanceOf(address(this));
        tin.forceApprove(router, a.amountIn);
        ISwapRouter02(router).exactInputSingle(
            ExactInputSingleParams(a.tokenIn, a.tokenOut, a.fee, address(this), a.amountIn, a.minOut, 0)
        );
        tin.forceApprove(router, 0);
        amountOut = IERC20(a.tokenOut).balanceOf(address(this)) - before;
        if (amountOut < a.minOut) revert ReceivedTooLittle(amountOut, a.minOut);
    }

    // ------------------------------------------------------------------ owner (separate key tree)

    function setPolicy(
        Policy calldata p,
        address[] calldata tokens,
        uint24[] calldata fees,
        uint256 leafIndex,
        bytes32[67] calldata sig,
        bytes32[] calldata authPath
    ) external nonReentrant {
        uint256 n = _owner(SET_POLICY_TAG, policyHash(p, tokens, fees), leafIndex, sig, authPath);
        _setPolicy(p, tokens, fees);
        emit PolicySet(n, p, tokens, fees);
    }

    function setPaused(bool on, uint256 leafIndex, bytes32[67] calldata sig, bytes32[] calldata authPath)
        external
        nonReentrant
    {
        uint256 n = _owner(SET_PAUSED_TAG, keccak256(abi.encode(on)), leafIndex, sig, authPath);
        paused = on;
        emit PausedSet(n, on);
    }

    /// @notice Replace the agent key tree (when it runs low on leaves, or if the agent's seed may have leaked).
    function rotateAgent(KeyTree calldata k, uint256 leafIndex, bytes32[67] calldata sig, bytes32[] calldata authPath)
        external
        nonReentrant
    {
        uint256 n = _owner(ROTATE_AGENT_TAG, keccak256(abi.encode(k.root, k.pubSeed, k.height)), leafIndex, sig, authPath);
        _checkTree(k);
        agentKey = k;
        agentEpoch += 1;
        agentUsed = 0;
        emit AgentRotated(n, agentEpoch, k.root, k.height);
    }

    function rotateOwner(KeyTree calldata k, uint256 leafIndex, bytes32[67] calldata sig, bytes32[] calldata authPath)
        external
        nonReentrant
    {
        uint256 n = _owner(ROTATE_OWNER_TAG, keccak256(abi.encode(k.root, k.pubSeed, k.height)), leafIndex, sig, authPath);
        _checkTree(k);
        ownerKey = k;
        ownerEpoch += 1;
        ownerUsed = 0;
        emit OwnerRotated(n, ownerEpoch, k.root, k.height);
    }

    /// @notice Send `amount` of `token` (address(0) = native ETH) to `to`.
    function withdraw(
        address token,
        address to,
        uint256 amount,
        uint256 leafIndex,
        bytes32[67] calldata sig,
        bytes32[] calldata authPath
    ) external nonReentrant {
        uint256 n = _owner(WITHDRAW_TAG, keccak256(abi.encode(token, to, amount)), leafIndex, sig, authPath);
        if (amount == 0) revert ZeroAmount();
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert EthTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
        emit Withdrawn(n, token, to, amount);
    }

    /// @notice A swap signed by the OWNER key tree (the wallet used by hand). Same pinned pools, slippage floor and caps
    /// as the agent; the agent pause does not block the owner. The agent key cannot sign it (different root and tag).
    function ownerSwap(Action calldata a, uint256 leafIndex, bytes32[67] calldata sig, bytes32[] calldata authPath)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        uint256 n = _owner(OWNER_SWAP_TAG, actionHash(a), leafIndex, sig, authPath);
        uint256 notional = _checkTrade(a);
        amountOut = _swap(a, notional);
        emit OwnerSwapped(n, a.tokenIn, a.tokenOut, a.amountIn, amountOut, notional);
    }

    // ------------------------------------------------------------------ internal

    function _owner(bytes32 tag, bytes32 payload, uint256 leafIndex, bytes32[67] calldata sig, bytes32[] calldata path)
        private
        returns (uint256 n)
    {
        n = ownerNonce;
        _useLeaf(true, leafIndex, digest(tag, n, leafIndex, payload), sig, path);
        ownerNonce = n + 1;
    }

    function _useLeaf(bool owner, uint256 leaf, bytes32 msgHash, bytes32[67] calldata sig, bytes32[] calldata path)
        private
    {
        KeyTree memory k = owner ? ownerKey : agentKey;
        if (path.length != k.height || leaf >> k.height != 0) revert BadLeaf();
        uint256 epoch = owner ? ownerEpoch : agentEpoch;
        mapping(uint256 => uint256) storage bits = owner ? _ownerBits[epoch] : _agentBits[epoch];
        uint256 mask = uint256(1) << (leaf & 255);
        if (bits[leaf >> 8] & mask != 0) revert LeafAlreadyUsed();
        if (_rootOf(WotsVerifier.pkHashFromSig(msgHash, sig, k.pubSeed), leaf, path) != k.root) revert BadSignature();
        bits[leaf >> 8] |= mask;
        if (owner) {
            ownerUsed += 1;
            emit LeafUsed(true, epoch, leaf, ownerNonce);
        } else {
            agentUsed += 1;
            emit LeafUsed(false, epoch, leaf, nonce);
        }
    }

    function _rootOf(bytes32 node, uint256 idx, bytes32[] calldata path) private pure returns (bytes32) {
        for (uint256 i; i < path.length; ++i) {
            node = idx & 1 == 0 ? _hash2(node, path[i]) : _hash2(path[i], node);
            idx >>= 1;
        }
        return node;
    }

    function _hash2(bytes32 a, bytes32 b) private pure returns (bytes32 h) {
        assembly ("memory-safe") {
            mstore(0x00, a)
            mstore(0x20, b)
            h := keccak256(0x00, 0x40)
        }
    }

    function _checkTree(KeyTree memory k) private pure {
        if (k.height == 0 || k.height > MAX_HEIGHT || k.root == bytes32(0)) revert BadHeight();
    }

    function _setPolicy(Policy memory p, address[] memory tokens, uint24[] memory fees) private {
        if (
            p.quote == address(0) || p.router == address(0) || p.maxSlippageBps > 2_000 || p.maxPerAction > p.maxPerDay
                || p.maxPerDay > p.maxPerWeek || tokens.length > 32 || fees.length != tokens.length
        ) revert BadPolicy();
        for (uint256 i; i < _allowedList.length; ++i) {
            allowed[_allowedList[i]] = false;
            feeOf[_allowedList[i]] = 0;
        }
        delete _allowedList;
        for (uint256 i; i < tokens.length; ++i) {
            if (tokens[i] == address(0) || tokens[i] == p.quote || allowed[tokens[i]]) revert BadPolicy();
            if (fees[i] == 0 || fees[i] >= 1_000_000) revert BadPolicy();
            allowed[tokens[i]] = true;
            feeOf[tokens[i]] = fees[i];
            _allowedList.push(tokens[i]);
        }
        _policy = p;
    }
}
