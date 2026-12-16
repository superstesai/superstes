// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {SuperstesAccount} from "../src/SuperstesAccount.sol";
import {SuperstesFactory} from "../src/SuperstesFactory.sol";
import {IERC20, ISwapRouter02, TickPrice} from "../src/Interfaces.sol";
import {KeyTreeSigner} from "./Helpers.sol";

/// Runs against a fork of Robinhood Chain mainnet: the real Uniswap SwapRouter02, the real V3 stock/USDG pools, real USDG
/// and real stock tokens. Start the read-only proxy (`npm run proxy`, port 5522) and run
/// `FORK_RPC=http://127.0.0.1:5522 forge test --match-contract Fork -vv`. Skipped when FORK_RPC is not set.
contract ForkTest is Test {
    using KeyTreeSigner for bytes32;

    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant V3_FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address constant TSLA = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d;
    bytes32 constant AGENT = keccak256("superstes.fork.agent");
    bytes32 constant OWNER = keccak256("superstes.fork.owner");
    uint8 constant H = 3;

    SuperstesAccount acct;
    bytes32[] agentLeaves;
    bytes32[] ownerLeaves;
    bool noFork;
    address relayer = makeAddr("relayer");

    function setUp() public {
        string memory url = vm.envOr("FORK_RPC", string(""));
        if (bytes(url).length == 0) {
            noFork = true;
            return;
        }
        vm.createSelectFork(url);
        assertEq(ISwapRouter02(ROUTER).factory(), V3_FACTORY, "router is SwapRouter02 on the V3 factory");
        SuperstesFactory f = new SuperstesFactory();
        agentLeaves = AGENT.leaves(H);
        ownerLeaves = OWNER.leaves(H);
        address[] memory t = new address[](2);
        t[0] = NVDA;
        t[1] = TSLA;
        uint24[] memory fees = new uint24[](2);
        fees[0] = 500;
        fees[1] = 3000;
        acct = SuperstesAccount(
            payable(f.create(
                bytes32(0),
                SuperstesAccount.KeyTree(KeyTreeSigner.root(agentLeaves), AGENT.pubSeed(), H),
                SuperstesAccount.KeyTree(KeyTreeSigner.root(ownerLeaves), OWNER.pubSeed(), H),
                SuperstesAccount.Policy(USDG, ROUTER, 25e6, 45e6, 100e6, 150),
                t,
                fees
            ))
        );
        deal(USDG, address(acct), 500e6);
        console.log("block.number (Arbitrum Orbit: L1 estimate)", block.number);
    }

    function _act(address tin, address tout, uint24 fee, uint256 amt, uint256 slipBps)
        internal
        view
        returns (SuperstesAccount.Action memory a)
    {
        uint256 ref = acct.referenceOut(tin, tout, fee, amt);
        a = SuperstesAccount.Action(tin, tout, fee, amt, (ref * (10_000 - slipBps)) / 10_000, uint64(block.timestamp + 600));
    }

    function _exec(SuperstesAccount.Action memory a, uint256 leaf) internal returns (uint256 out, uint256 gasUsed) {
        bytes32 d = acct.digest(acct.EXECUTE_TAG(), acct.nonce(), leaf, acct.actionHash(a));
        bytes32[67] memory sig = AGENT.sign(leaf, d);
        bytes32[] memory p = KeyTreeSigner.path(agentLeaves, leaf);
        vm.prank(relayer);
        uint256 g = gasleft();
        out = acct.execute(a, leaf, sig, p);
        gasUsed = g - gasleft();
    }

    function test_fork_buyNvda_thenSell_throughRealRouter() public {
        if (noFork) return;
        (uint256 got, uint256 g1) = _exec(_act(USDG, NVDA, 500, 20e6, 150), 0);
        console.log("bought NVDA wei", got);
        console.log("execute gas, buy NVDA via SwapRouter02 (h=3):", g1);
        assertGt(got, 0);
        assertEq(IERC20(NVDA).balanceOf(address(acct)), got);
        assertEq(IERC20(USDG).balanceOf(address(acct)), 480e6);
        (uint256 back, uint256 g2) = _exec(_act(NVDA, USDG, 500, got, 150), 1);
        console.log("sold back for USDG units", back);
        console.log("execute gas, sell NVDA (h=3):", g2);
        assertGt(back, 19e6); // round trip loses only fees and price impact
        assertEq(acct.agentLeavesLeft(), 6);
    }

    /// The wallet path: an owner-signed swap through the real router, then the reused leaf and the agent key are refused.
    function test_fork_ownerSwap_realRouter() public {
        if (noFork) return;
        SuperstesAccount.Action memory a = _act(USDG, NVDA, 500, 20e6, 150);
        bytes32 d = acct.digest(acct.OWNER_SWAP_TAG(), acct.ownerNonce(), 0, acct.actionHash(a));
        bytes32[67] memory sig = OWNER.sign(0, d);
        bytes32[] memory p = KeyTreeSigner.path(ownerLeaves, 0);
        vm.prank(relayer);
        uint256 g = gasleft();
        uint256 got = acct.ownerSwap(a, 0, sig, p);
        console.log("ownerSwap gas, buy NVDA via SwapRouter02 (h=3):", g - gasleft());
        assertGt(got, 0);
        assertEq(IERC20(NVDA).balanceOf(address(acct)), got);
        vm.expectRevert(SuperstesAccount.LeafAlreadyUsed.selector);
        acct.ownerSwap(a, 0, sig, p);
        SuperstesAccount.Action memory b = _act(USDG, NVDA, 500, 5e6, 150);
        bytes32[67] memory agentSig = AGENT.sign(1, acct.digest(acct.OWNER_SWAP_TAG(), acct.ownerNonce(), 1, acct.actionHash(b)));
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.ownerSwap(b, 1, agentSig, KeyTreeSigner.path(agentLeaves, 1));
    }

    function test_fork_buyTsla_3000pool() public {
        if (noFork) return;
        (uint256 got,) = _exec(_act(USDG, TSLA, 3000, 15e6, 150), 0);
        assertGt(got, 0);
    }

    function test_fork_policyRefusesOverCap_andUnlistedToken() public {
        if (noFork) return;
        SuperstesAccount.Action memory big = _act(USDG, NVDA, 500, 30e6, 150);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.ActionCapExceeded.selector, 30e6, 25e6));
        acct.checkPolicy(big);
        address aapl = 0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9;
        SuperstesAccount.Action memory a = _act(USDG, aapl, 500, 10e6, 150);
        vm.expectRevert(SuperstesAccount.TokenNotAllowed.selector);
        acct.checkPolicy(a);
    }

    function test_fork_ecdsaRelayerCannotDrain() public {
        if (noFork) return;
        bytes32[67] memory zero;
        bytes32[] memory p = new bytes32[](H);
        vm.startPrank(relayer);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.withdraw(USDG, relayer, 500e6, 0, zero, p);
        vm.expectRevert();
        IERC20(USDG).transferFrom(address(acct), relayer, 1);
        vm.stopPrank();
        assertEq(IERC20(USDG).balanceOf(address(acct)), 500e6);
    }

    /// TickPrice and the 10-minute TWAP on the real pools: slot0's sqrtPrice lies inside its tick, and the TWAP output
    /// is close to spot on a quiet pool.
    function test_fork_tickMathAndTwap_realPools() public {
        if (noFork) return;
        address[2] memory pools = [0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3, address(0)];
        pools[1] = IUniswapV3FactoryLike(V3_FACTORY).getPool(TSLA, USDG, 3000);
        for (uint256 i; i < 2; ++i) {
            (uint160 sp, int24 tick,,,,,) = IPoolSlot0(pools[i]).slot0();
            assertLe(TickPrice.sqrtPriceAtTick(tick), sp);
            assertGt(TickPrice.sqrtPriceAtTick(tick + 1), sp);
        }
        uint256 s = acct.spotOut(USDG, NVDA, 500, 20e6);
        uint256 t = acct.twapOut(USDG, NVDA, 500, 20e6);
        console.log("NVDA out for $20: spot / 10-min TWAP", s, t);
        assertApproxEqRel(s, t, 0.05e18);
    }

    function test_fork_unpinnedFeeTier_refused() public {
        if (noFork) return;
        SuperstesAccount.Action memory a = SuperstesAccount.Action(USDG, NVDA, 3000, 5e6, 1, uint64(block.timestamp + 600));
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.FeeNotAllowed.selector, uint24(3000), uint24(500)));
        acct.checkPolicy(a);
    }
}

interface IPoolSlot0 {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
}

interface IUniswapV3FactoryLike {
    function getPool(address, address, uint24) external view returns (address);
}
