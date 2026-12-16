// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {WotsVerifier} from "../src/WotsVerifier.sol";
import {FullMath, TickPrice} from "../src/Interfaces.sol";

/// Reference WOTS+ key-tree signer written plainly in Solidity (tests only). Same spec as lib/wots.mjs:
///   pubSeed        = keccak256(seed ++ "superstes.pubSeed")
///   leafSeed(l)    = keccak256(seed ++ uint32(l))
///   sk(l, i)       = keccak256(leafSeed(l) ++ uint8(i))
///   chain / pk / pkHash exactly as WotsVerifier (copied from PERMAFROST)
///   tree           = leaves are pkHash(l); parent = keccak256(left ++ right)
library KeyTreeSigner {
    function pubSeed(bytes32 seed) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(seed, "superstes.pubSeed"));
    }

    function sk(bytes32 seed, uint256 leaf, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(keccak256(abi.encodePacked(seed, uint32(leaf))), uint8(i)));
    }

    function chain(bytes32 x, uint256 i, uint256 from, uint256 to, bytes32 ps) internal pure returns (bytes32) {
        for (uint256 j = from; j < to; ++j) {
            bytes32 m = keccak256(abi.encode(ps, (i << 8) | j));
            x = keccak256(abi.encode(ps, x ^ m));
        }
        return x;
    }

    function pkHash(bytes32 seed, uint256 leaf) internal pure returns (bytes32) {
        bytes32 ps = pubSeed(seed);
        bytes32[67] memory pk;
        for (uint256 i; i < 67; ++i) pk[i] = chain(sk(seed, leaf, i), i, 0, 15, ps);
        return keccak256(abi.encodePacked(ps, pk));
    }

    function sign(bytes32 seed, uint256 leaf, bytes32 msgHash) internal pure returns (bytes32[67] memory sig) {
        bytes32 ps = pubSeed(seed);
        uint8[67] memory d = WotsVerifier.digits(msgHash);
        for (uint256 i; i < 67; ++i) sig[i] = chain(sk(seed, leaf, i), i, 0, d[i], ps);
    }

    function leaves(bytes32 seed, uint8 height) internal pure returns (bytes32[] memory out) {
        out = new bytes32[](1 << height);
        for (uint256 l; l < out.length; ++l) out[l] = pkHash(seed, l);
    }

    function root(bytes32[] memory lv) internal pure returns (bytes32) {
        bytes32[] memory level = lv;
        while (level.length > 1) {
            bytes32[] memory up = new bytes32[](level.length / 2);
            for (uint256 i; i < up.length; ++i) up[i] = keccak256(abi.encodePacked(level[2 * i], level[2 * i + 1]));
            level = up;
        }
        return level[0];
    }

    function path(bytes32[] memory lv, uint256 leaf) internal pure returns (bytes32[] memory p) {
        uint256 h;
        for (uint256 n = lv.length; n > 1; n >>= 1) ++h;
        p = new bytes32[](h);
        bytes32[] memory level = lv;
        uint256 idx = leaf;
        for (uint256 k; k < h; ++k) {
            p[k] = level[idx ^ 1];
            bytes32[] memory up = new bytes32[](level.length / 2);
            for (uint256 i; i < up.length; ++i) up[i] = keccak256(abi.encodePacked(level[2 * i], level[2 * i + 1]));
            level = up;
            idx >>= 1;
        }
    }
}

contract MockERC20 {
    string public symbol;
    uint8 public decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory s, uint8 d) {
        symbol = s;
        decimals = d;
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external virtual returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract MockPool {
    address public token0;
    address public token1;
    uint24 public fee;
    uint160 public sqrtPriceX96;

    constructor(address a, address b, uint24 f, uint160 s) {
        (token0, token1) = a < b ? (a, b) : (b, a);
        fee = f;
        sqrtPriceX96 = s;
    }

    function setPrice(uint160 s) external {
        sqrtPriceX96 = s;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (sqrtPriceX96, tickAt(sqrtPriceX96), 0, 0, 0, 0, true);
    }

    /// 0 = the TWAP equals the current price; otherwise the 10-minute average sits at this price (manipulation tests)
    uint160 public twapSqrtPriceX96;

    function setTwapPrice(uint160 s) external {
        twapSqrtPriceX96 = s;
    }

    /// largest tick whose price is <= s (bisection over TickPrice)
    function tickAt(uint160 s) public pure returns (int24 lo) {
        lo = -887272;
        int24 hi = 887272;
        while (hi - lo > 1) {
            int24 mid = int24((int256(lo) + int256(hi)) / 2);
            if (TickPrice.sqrtPriceAtTick(mid) <= s) lo = mid;
            else hi = mid;
        }
    }

    /// Uniswap V3 observe(): cumulative ticks for a pool that sat at one tick for the whole window.
    function observe(uint32[] calldata ago) external view returns (int56[] memory cum, uint160[] memory spl) {
        int24 t = tickAt(twapSqrtPriceX96 == 0 ? sqrtPriceX96 : twapSqrtPriceX96);
        cum = new int56[](ago.length);
        spl = new uint160[](ago.length);
        for (uint256 i; i < ago.length; ++i) cum[i] = int56(t) * int56(int256(block.timestamp - ago[i]));
    }
}

contract MockV3Factory {
    mapping(bytes32 => address) public pools;

    function add(MockPool p) external {
        pools[keccak256(abi.encode(p.token0(), p.token1(), p.fee()))] = address(p);
    }

    function getPool(address a, address b, uint24 f) external view returns (address) {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        return pools[keccak256(abi.encode(t0, t1, f))];
    }
}

/// SwapRouter02 stand-in: pays the pool spot output minus the fee tier and minus `skimBps` (to simulate a bad fill).
contract MockRouter {
    MockV3Factory public immutable factory;
    uint256 public skimBps;

    struct Params {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    constructor(MockV3Factory f) {
        factory = f;
    }

    function setSkim(uint256 b) external {
        skimBps = b;
    }

    function exactInputSingle(Params calldata p) external payable returns (uint256 out) {
        MockPool pool = MockPool(factory.getPool(p.tokenIn, p.tokenOut, p.fee));
        MockERC20(p.tokenIn).transferFrom(msg.sender, address(pool), p.amountIn);
        uint256 s = pool.sqrtPriceX96();
        uint256 q = 2 ** 96;
        out = pool.token0() == p.tokenIn
            ? FullMath.mulDiv(FullMath.mulDiv(p.amountIn, s, q), s, q)
            : FullMath.mulDiv(FullMath.mulDiv(p.amountIn, q, s), q, s);
        out = (out * (1_000_000 - p.fee)) / 1_000_000;
        out = (out * (10_000 - skimBps)) / 10_000;
        require(out >= p.amountOutMinimum, "Too little received");
        MockERC20(p.tokenOut).mint(p.recipient, out);
    }
}

/// Tries to re-enter the account during a swap (tokenIn whose transferFrom calls back).
contract ReentrantToken is MockERC20 {
    address public target;
    bytes public payload;

    constructor() MockERC20("RE", 18) {}

    function arm(address t, bytes calldata p) external {
        target = t;
        payload = p;
    }

    function transferFrom(address f, address to, uint256 a) external override returns (bool) {
        if (target != address(0)) {
            (bool ok, bytes memory r) = target.call(payload);
            if (!ok) {
                assembly {
                    revert(add(r, 32), mload(r))
                }
            }
        }
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

library PriceMath {
    function sqrt(uint256 x) internal pure returns (uint256 z) {
        if (x == 0) return 0;
        z = x;
        uint256 y = (x + 1) / 2;
        while (y < z) {
            z = y;
            y = (x / y + y) / 2;
        }
    }

    /// sqrtPriceX96 for a pool where 1 whole `base` (baseDec decimals) costs `quotePerBase` quote units (raw).
    function sqrtPrice(address base, uint8 baseDec, address quote, uint256 quotePerBase) internal pure returns (uint160) {
        uint256 one = 10 ** baseDec;
        // price = token1 raw per token0 raw
        if (base < quote) return uint160(sqrt(FullMath.mulDiv(quotePerBase, 2 ** 192, one)));
        return uint160(sqrt(FullMath.mulDiv(one, 2 ** 192, quotePerBase)));
    }
}
