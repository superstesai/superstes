// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {SuperstesAccount} from "../src/SuperstesAccount.sol";
import {SuperstesFactory} from "../src/SuperstesFactory.sol";
import {KeyTreeSigner, MockERC20, MockPool, MockV3Factory, MockRouter, ReentrantToken, PriceMath} from "./Helpers.sol";
import {TickPrice} from "../src/Interfaces.sol";

contract SuperstesAccountTest is Test {
    using KeyTreeSigner for bytes32;

    bytes32 constant AGENT_SEED = keccak256("superstes.test.agent");
    bytes32 constant OWNER_SEED = keccak256("superstes.test.owner");
    bytes32 constant AGENT2_SEED = keccak256("superstes.test.agent2");
    uint8 constant H = 3; // 8 leaves per tree in unit tests (the runtime uses 1,024)

    MockERC20 usdg;
    MockERC20 nvda;
    MockERC20 tsla;
    MockPool pool;
    MockV3Factory v3;
    MockRouter router;
    SuperstesFactory factory;
    SuperstesAccount acct;
    bytes32[] agentLeaves;
    bytes32[] ownerLeaves;
    address relayer = makeAddr("relayer");

    function setUp() public {
        vm.warp(1_797_422_400); // Wednesday 2026-12-16 12:00 UTC
        usdg = new MockERC20("USDG", 6);
        nvda = new MockERC20("NVDA", 18);
        tsla = new MockERC20("TSLA", 18);
        v3 = new MockV3Factory();
        pool = new MockPool(address(nvda), address(usdg), 3000, PriceMath.sqrtPrice(address(nvda), 18, address(usdg), 130e6));
        v3.add(pool);
        v3.add(new MockPool(address(tsla), address(usdg), 3000, PriceMath.sqrtPrice(address(tsla), 18, address(usdg), 350e6)));
        router = new MockRouter(v3);
        factory = new SuperstesFactory();
        agentLeaves = AGENT_SEED.leaves(H);
        ownerLeaves = OWNER_SEED.leaves(H);
        acct = SuperstesAccount(payable(factory.create(bytes32(0), _tree(AGENT_SEED, agentLeaves), _tree(OWNER_SEED, ownerLeaves), _policy(), _tokens(), _fees())));
        usdg.mint(address(acct), 1_000e6);
    }

    // ------------------------------------------------------------------ helpers

    function _tree(bytes32 seed, bytes32[] memory lv) internal pure returns (SuperstesAccount.KeyTree memory) {
        return SuperstesAccount.KeyTree(KeyTreeSigner.root(lv), seed.pubSeed(), H);
    }

    function _policy() internal view returns (SuperstesAccount.Policy memory) {
        return SuperstesAccount.Policy(address(usdg), address(router), 25e6, 40e6, 100e6, 100);
    }

    function _tokens() internal view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(nvda);
    }

    function _fees() internal pure returns (uint24[] memory) {
        return _feesN(1);
    }

    function _feesN(uint256 n) internal pure returns (uint24[] memory f) {
        f = new uint24[](n);
        for (uint256 i; i < n; ++i) f[i] = 3000;
    }

    function _buy(uint256 usd) internal view returns (SuperstesAccount.Action memory a) {
        uint256 spot = acct.spotOut(address(usdg), address(nvda), 3000, usd);
        a = SuperstesAccount.Action(address(usdg), address(nvda), 3000, usd, (spot * 9_920) / 10_000, uint64(block.timestamp + 600));
    }

    function _signAgent(SuperstesAccount.Action memory a, uint256 leaf)
        internal
        view
        returns (bytes32[67] memory sig, bytes32[] memory p)
    {
        bytes32 d = acct.digest(acct.EXECUTE_TAG(), acct.nonce(), leaf, acct.actionHash(a));
        sig = AGENT_SEED.sign(leaf, d);
        p = KeyTreeSigner.path(agentLeaves, leaf);
    }

    function _exec(SuperstesAccount.Action memory a, uint256 leaf) internal returns (uint256) {
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, leaf);
        vm.prank(relayer);
        return acct.execute(a, leaf, sig, p);
    }

    function _ownerSig(bytes32 tag, bytes32 payload, uint256 leaf)
        internal
        view
        returns (bytes32[67] memory sig, bytes32[] memory p)
    {
        sig = OWNER_SEED.sign(leaf, acct.digest(tag, acct.ownerNonce(), leaf, payload));
        p = KeyTreeSigner.path(ownerLeaves, leaf);
    }

    // ------------------------------------------------------------------ agent signatures

    function test_execute_validSignature_buysThroughRouter() public {
        SuperstesAccount.Action memory a = _buy(20e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 0);
        vm.prank(relayer);
        uint256 g = gasleft();
        uint256 out = acct.execute(a, 0, sig, p);
        console.log("execute gas (h=3 path, mock router):", g - gasleft());
        assertGt(out, 0);
        assertEq(nvda.balanceOf(address(acct)), out);
        assertEq(usdg.balanceOf(address(acct)), 980e6);
        assertEq(acct.nonce(), 1);
        assertEq(acct.agentLeavesLeft(), 7);
        assertTrue(acct.isAgentLeafUsed(0));
        assertEq(acct.spentToday(), 20e6);
        assertEq(usdg.allowance(address(acct), address(router)), 0);
    }

    function test_reusedLeaf_reverts() public {
        _exec(_buy(10e6), 0);
        SuperstesAccount.Action memory b = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(b, 0); // a fresh signature, same leaf
        vm.expectRevert(SuperstesAccount.LeafAlreadyUsed.selector);
        acct.execute(b, 0, sig, p);
    }

    function test_replayedSignature_reverts() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 1);
        acct.execute(a, 1, sig, p);
        vm.expectRevert(SuperstesAccount.LeafAlreadyUsed.selector);
        acct.execute(a, 1, sig, p);
    }

    function test_wrongLeafIndex_reverts() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig,) = _signAgent(a, 2);
        bytes32[] memory p3 = KeyTreeSigner.path(agentLeaves, 3);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 3, sig, p3);
    }

    function test_wrongPath_reverts() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 2);
        p[1] = bytes32(uint256(p[1]) ^ 1);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 2, sig, p);
    }

    function test_shortPath_or_outOfRangeLeaf_reverts() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 2);
        bytes32[] memory shortP = new bytes32[](2);
        vm.expectRevert(SuperstesAccount.BadLeaf.selector);
        acct.execute(a, 2, sig, shortP);
        vm.expectRevert(SuperstesAccount.BadLeaf.selector);
        acct.execute(a, 8, sig, p);
    }

    function test_tamperedAction_reverts() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 0);
        a.amountIn = 11e6;
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 0, sig, p);
    }

    function testFuzz_tamperedSignatureWord_reverts(uint8 word, uint256 flip) public {
        vm.assume(flip != 0);
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 0);
        sig[word % 67] = bytes32(uint256(sig[word % 67]) ^ flip);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 0, sig, p);
    }

    function test_ownerKey_cannotSignAgentActions() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        bytes32 d = acct.digest(acct.EXECUTE_TAG(), 0, 0, acct.actionHash(a));
        bytes32[67] memory sig = OWNER_SEED.sign(0, d);
        bytes32[] memory p = KeyTreeSigner.path(ownerLeaves, 0);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 0, sig, p);
    }

    // ------------------------------------------------------------------ policy

    function test_actionCap() public {
        SuperstesAccount.Action memory a = _buy(26e6);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.ActionCapExceeded.selector, 26e6, 25e6));
        acct.checkPolicy(a);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 0);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.ActionCapExceeded.selector, 26e6, 25e6));
        acct.execute(a, 0, sig, p);
        assertFalse(acct.isAgentLeafUsed(0)); // a refused action does not burn the leaf
    }

    function test_dayCap_resetsNextUtcDay() public {
        _exec(_buy(20e6), 0);
        _exec(_buy(20e6), 1);
        SuperstesAccount.Action memory a = _buy(1e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 2);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.DayCapExceeded.selector, 41e6, 40e6));
        acct.execute(a, 2, sig, p);
        vm.warp(block.timestamp + 1 days);
        _exec(_buy(1e6), 2);
        assertEq(acct.spentToday(), 1e6);
    }

    function test_weekCap() public {
        // Wednesday: start of the test week is Monday 00:00 UTC
        uint256 t = block.timestamp;
        _exec(_buy(25e6), 0);
        vm.warp(t + 1 days);
        _exec(_buy(25e6), 1);
        vm.warp(t + 2 days);
        _exec(_buy(25e6), 2);
        vm.warp(t + 3 days);
        _exec(_buy(25e6), 3); // 100 = cap
        vm.warp(t + 4 days); // Sunday, same week
        SuperstesAccount.Action memory a = _buy(1e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 4);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.WeekCapExceeded.selector, 101e6, 100e6));
        acct.execute(a, 4, sig, p);
        vm.warp(t + 5 days); // Monday: new week
        _exec(_buy(1e6), 4);
        assertEq(acct.spentThisWeek(), 1e6);
    }

    function test_sellsCountAtSpotNotional() public {
        _exec(_buy(20e6), 0);
        uint256 bal = nvda.balanceOf(address(acct));
        uint256 spot = acct.spotOut(address(nvda), address(usdg), 3000, bal);
        SuperstesAccount.Action memory s = SuperstesAccount.Action(address(nvda), address(usdg), 3000, bal, (spot * 9_920) / 10_000, uint64(block.timestamp + 60));
        uint256 notional = acct.checkPolicy(s);
        assertEq(notional, acct.referenceOut(address(nvda), address(usdg), 3000, bal));
        assertApproxEqRel(notional, spot, 0.0002e18); // TWAP tick rounding: within 0.02 % of spot
        _exec(s, 1);
        assertEq(acct.spentToday(), 20e6 + notional);
    }

    function test_slippageCap() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        a.minOut = (acct.spotOut(address(usdg), address(nvda), 3000, 10e6) * 9_800) / 10_000; // 2% > 1% allowed
        vm.expectPartialRevert(SuperstesAccount.SlippageTooHigh.selector);
        acct.checkPolicy(a);
    }

    function test_badFill_revertsOnMinOut() public {
        router.setSkim(200); // router pays 2% less than spot - fee
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(a, 0);
        vm.expectRevert(bytes("Too little received"));
        acct.execute(a, 0, sig, p);
    }

    function test_tokenNotAllowed_and_nonQuotePair() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        a.tokenOut = address(tsla);
        vm.expectRevert(SuperstesAccount.TokenNotAllowed.selector);
        acct.checkPolicy(a);
        a.tokenIn = address(nvda);
        vm.expectRevert(SuperstesAccount.NotQuotePair.selector);
        acct.checkPolicy(a);
    }

    function test_expired() public {
        SuperstesAccount.Action memory a = _buy(10e6);
        vm.warp(a.deadline + 1);
        vm.expectRevert(SuperstesAccount.Expired.selector);
        acct.checkPolicy(a);
    }

    // ------------------------------------------------------------------ owner

    function test_pause_blocksExecute_unpauseRestores() public {
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.SET_PAUSED_TAG(), keccak256(abi.encode(true)), 0);
        acct.setPaused(true, 0, sig, p);
        assertTrue(acct.paused());
        SuperstesAccount.Action memory a = _buy(10e6);
        (bytes32[67] memory s2, bytes32[] memory p2) = _signAgent(a, 0);
        vm.expectRevert(SuperstesAccount.Paused.selector);
        acct.execute(a, 0, s2, p2);
        (sig, p) = _ownerSig(acct.SET_PAUSED_TAG(), keccak256(abi.encode(false)), 1);
        acct.setPaused(false, 1, sig, p);
        _exec(_buy(10e6), 0);
        assertEq(acct.ownerNonce(), 2);
        assertEq(acct.ownerLeavesLeft(), 6);
    }

    function test_agentKey_cannotPause() public {
        bytes32 payload = keccak256(abi.encode(true));
        bytes32[67] memory sig = AGENT_SEED.sign(0, acct.digest(acct.SET_PAUSED_TAG(), 0, 0, payload));
        bytes32[] memory p = KeyTreeSigner.path(agentLeaves, 0);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.setPaused(true, 0, sig, p);
    }

    function test_setPolicy_byOwner() public {
        SuperstesAccount.Policy memory np = SuperstesAccount.Policy(address(usdg), address(router), 50e6, 50e6, 200e6, 50);
        address[] memory t = new address[](2);
        t[0] = address(nvda);
        t[1] = address(tsla);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.SET_POLICY_TAG(), acct.policyHash(np, t, _feesN(t.length)), 0);
        acct.setPolicy(np, t, _feesN(t.length), 0, sig, p);
        assertEq(acct.policy().maxPerAction, 50e6);
        assertTrue(acct.allowed(address(tsla)));
        assertEq(acct.allowedTokens().length, 2);
        // the old signature cannot set the policy again
        vm.expectRevert(SuperstesAccount.LeafAlreadyUsed.selector);
        acct.setPolicy(np, t, _feesN(t.length), 0, sig, p);
    }

    function test_setPolicy_rejectsBadValues() public {
        SuperstesAccount.Policy memory np = SuperstesAccount.Policy(address(usdg), address(router), 50e6, 40e6, 200e6, 50);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.SET_POLICY_TAG(), acct.policyHash(np, _tokens(), _feesN(1)), 0);
        vm.expectRevert(SuperstesAccount.BadPolicy.selector);
        acct.setPolicy(np, _tokens(), _feesN(1), 0, sig, p);
    }

    function test_rotateAgent_oldKeyDead_newKeyWorks() public {
        _exec(_buy(5e6), 0);
        bytes32[] memory lv2 = AGENT2_SEED.leaves(H);
        SuperstesAccount.KeyTree memory k = _tree(AGENT2_SEED, lv2);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.ROTATE_AGENT_TAG(), keccak256(abi.encode(k.root, k.pubSeed, k.height)), 0);
        acct.rotateAgent(k, 0, sig, p);
        assertEq(acct.agentEpoch(), 1);
        assertEq(acct.agentLeavesLeft(), 8);
        // old agent key, unused leaf: refused
        SuperstesAccount.Action memory a = _buy(5e6);
        (bytes32[67] memory s1, bytes32[] memory p1) = _signAgent(a, 1);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 1, s1, p1);
        // new key, leaf 0 again (fresh bitmap)
        bytes32 d = acct.digest(acct.EXECUTE_TAG(), acct.nonce(), 0, acct.actionHash(a));
        acct.execute(a, 0, AGENT2_SEED.sign(0, d), KeyTreeSigner.path(lv2, 0));
        assertEq(acct.nonce(), 2);
    }

    function test_withdraw_onlyOwnerRoot() public {
        address to = makeAddr("cold");
        bytes32 payload = keccak256(abi.encode(address(usdg), to, uint256(100e6)));
        // agent tree cannot withdraw
        bytes32[67] memory bad = AGENT_SEED.sign(0, acct.digest(acct.WITHDRAW_TAG(), 0, 0, payload));
        bytes32[] memory badPath = KeyTreeSigner.path(agentLeaves, 0);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.withdraw(address(usdg), to, 100e6, 0, bad, badPath);
        // owner signature for another recipient cannot be redirected
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.WITHDRAW_TAG(), payload, 0);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.withdraw(address(usdg), relayer, 100e6, 0, sig, p);
        vm.prank(relayer);
        acct.withdraw(address(usdg), to, 100e6, 0, sig, p);
        assertEq(usdg.balanceOf(to), 100e6);
    }

    // ------------------------------------------------------------------ owner-signed swap (the wallet)

    function _ownerSwap(SuperstesAccount.Action memory a, uint256 leaf) internal returns (uint256) {
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.OWNER_SWAP_TAG(), acct.actionHash(a), leaf);
        vm.prank(relayer);
        return acct.ownerSwap(a, leaf, sig, p);
    }

    function test_ownerSwap_validOwnerSignature_swapsAndCounts() public {
        uint256 out = _ownerSwap(_buy(20e6), 0);
        assertGt(out, 0);
        assertEq(nvda.balanceOf(address(acct)), out);
        assertEq(acct.ownerNonce(), 1);
        assertEq(acct.nonce(), 0, "agent nonce untouched");
        assertTrue(acct.isOwnerLeafUsed(0));
        assertEq(acct.spentToday(), 20e6, "owner swaps count against the same caps");
    }

    function test_ownerSwap_reusedLeaf_reverts() public {
        SuperstesAccount.Action memory a = _buy(5e6);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.OWNER_SWAP_TAG(), acct.actionHash(a), 0);
        acct.ownerSwap(a, 0, sig, p);
        vm.expectRevert(SuperstesAccount.LeafAlreadyUsed.selector);
        acct.ownerSwap(a, 0, sig, p);
    }

    function test_ownerSwap_agentKeyCannotSign() public {
        SuperstesAccount.Action memory a = _buy(5e6);
        bytes32[67] memory sig = AGENT_SEED.sign(0, acct.digest(acct.OWNER_SWAP_TAG(), acct.ownerNonce(), 0, acct.actionHash(a)));
        bytes32[] memory p = KeyTreeSigner.path(agentLeaves, 0);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.ownerSwap(a, 0, sig, p);
        // an agent EXECUTE signature is not an owner swap signature either
        (bytes32[67] memory s2, bytes32[] memory p2) = _signAgent(a, 0);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.ownerSwap(a, 0, s2, p2);
    }

    function test_ownerSwap_capsAndSlippageStillApply() public {
        SuperstesAccount.Action memory big = _buy(30e6); // per-action cap is 25
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.OWNER_SWAP_TAG(), acct.actionHash(big), 0);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.ActionCapExceeded.selector, 30e6, 25e6));
        acct.ownerSwap(big, 0, sig, p);
        SuperstesAccount.Action memory loose = _buy(10e6);
        loose.minOut = loose.minOut / 2;
        (sig, p) = _ownerSig(acct.OWNER_SWAP_TAG(), acct.actionHash(loose), 0);
        vm.expectRevert();
        acct.ownerSwap(loose, 0, sig, p);
        SuperstesAccount.Action memory other = SuperstesAccount.Action(address(usdg), address(tsla), 3000, 5e6, 1, uint64(block.timestamp + 600));
        (sig, p) = _ownerSig(acct.OWNER_SWAP_TAG(), acct.actionHash(other), 0);
        vm.expectRevert(SuperstesAccount.TokenNotAllowed.selector);
        acct.ownerSwap(other, 0, sig, p);
    }

    function test_ownerSwap_worksWhileAgentPaused() public {
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.SET_PAUSED_TAG(), keccak256(abi.encode(true)), 0);
        acct.setPaused(true, 0, sig, p);
        assertGt(_ownerSwap(_buy(10e6), 1), 0, "pausing the agent never blocks the owner");
    }

    function test_withdrawEth() public {
        vm.deal(address(acct), 1 ether);
        address to = makeAddr("cold");
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.WITHDRAW_TAG(), keccak256(abi.encode(address(0), to, uint256(1 ether))), 0);
        acct.withdraw(address(0), to, 1 ether, 0, sig, p);
        assertEq(to.balance, 1 ether);
    }

    function test_rotateOwner() public {
        bytes32 seed2 = keccak256("owner2");
        bytes32[] memory lv2 = seed2.leaves(H);
        SuperstesAccount.KeyTree memory k = _tree(seed2, lv2);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.ROTATE_OWNER_TAG(), keccak256(abi.encode(k.root, k.pubSeed, k.height)), 0);
        acct.rotateOwner(k, 0, sig, p);
        bytes32 payload = keccak256(abi.encode(true));
        (sig, p) = _ownerSig(acct.SET_PAUSED_TAG(), payload, 1); // old owner tree
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.setPaused(true, 1, sig, p);
        acct.setPaused(true, 0, seed2.sign(0, acct.digest(acct.SET_PAUSED_TAG(), 1, 0, payload)), KeyTreeSigner.path(lv2, 0));
        assertTrue(acct.paused());
    }

    // ------------------------------------------------------------------ the ECDSA sender has no authority

    function test_ecdsaSenderAlone_canDoNothing() public {
        address attacker = makeAddr("ecdsa-holder");
        SuperstesAccount.Action memory a = _buy(10e6);
        vm.startPrank(attacker);
        bytes32[67] memory zero;
        bytes32[] memory p = new bytes32[](H);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.withdraw(address(usdg), attacker, 1_000e6, 0, zero, p);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.execute(a, 0, zero, p);
        vm.expectRevert(SuperstesAccount.BadSignature.selector);
        acct.setPaused(false, 0, zero, p);
        vm.expectRevert(); // no allowance: a plain transferFrom fails
        usdg.transferFrom(address(acct), attacker, 1);
        vm.stopPrank();
        assertEq(usdg.balanceOf(address(acct)), 1_000e6);
        assertEq(usdg.balanceOf(attacker), 0);
    }

    function test_reentrancy_blocked() public {
        ReentrantToken re = new ReentrantToken();
        // a pool/policy for the reentrant token so execute reaches the router
        v3.add(new MockPool(address(re), address(usdg), 3000, PriceMath.sqrtPrice(address(re), 18, address(usdg), 1e6)));
        SuperstesAccount.Policy memory np = _policy();
        address[] memory t = new address[](1);
        t[0] = address(re);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.SET_POLICY_TAG(), acct.policyHash(np, t, _feesN(t.length)), 0);
        acct.setPolicy(np, t, _feesN(t.length), 0, sig, p);
        re.mint(address(acct), 10e18);
        uint256 spot = acct.spotOut(address(re), address(usdg), 3000, 1e18);
        SuperstesAccount.Action memory a = SuperstesAccount.Action(address(re), address(usdg), 3000, 1e18, (spot * 9_920) / 10_000, uint64(block.timestamp + 60));
        (bytes32[67] memory s2, bytes32[] memory p2) = _signAgent(a, 1);
        bytes32[67] memory z;
        re.arm(address(acct), abi.encodeCall(SuperstesAccount.withdraw, (address(usdg), address(this), 1, 0, z, new bytes32[](H))));
        vm.expectRevert(SuperstesAccount.Reentrancy.selector);
        acct.execute(a, 1, s2, p2);
    }

    // ------------------------------------------------------------------ pricing (AUDIT-1 S-C1 / C-H2)

    /// A compromised agent picks another fee tier (a thin pool it created at an absurd price): refused.
    function test_unpinnedFeeTier_reverts() public {
        _exec(_buy(20e6), 0);
        uint256 bal = nvda.balanceOf(address(acct));
        v3.add(new MockPool(address(nvda), address(usdg), 100, PriceMath.sqrtPrice(address(nvda), 18, address(usdg), 1)));
        SuperstesAccount.Action memory s = SuperstesAccount.Action(address(nvda), address(usdg), 100, bal, 1, uint64(block.timestamp + 60));
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.FeeNotAllowed.selector, uint24(100), uint24(3000)));
        acct.checkPolicy(s);
        (bytes32[67] memory sig, bytes32[] memory p) = _signAgent(s, 1);
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.FeeNotAllowed.selector, uint24(100), uint24(3000)));
        acct.execute(s, 1, sig, p);
    }

    /// Spot pushed down 99 % in the same block (flash swap / sandwich): a sell of everything is still valued at the
    /// 10-minute TWAP, so the caps hold and the slippage floor stays at the TWAP price.
    function test_spotPushedDown_sellStillValuedAtTwap() public {
        _exec(_buy(20e6), 0);
        vm.warp(block.timestamp + 1 days);
        _exec(_buy(20e6), 1);
        uint256 bal = nvda.balanceOf(address(acct));
        uint160 fair = pool.sqrtPriceX96();
        pool.setTwapPrice(fair);
        pool.setPrice(fair / 10); // spot price / 100
        uint256 spot = acct.spotOut(address(nvda), address(usdg), 3000, bal);
        uint256 twap = acct.twapOut(address(nvda), address(usdg), 3000, bal);
        assertLt(spot * 50, twap);
        SuperstesAccount.Action memory s = SuperstesAccount.Action(address(nvda), address(usdg), 3000, bal, spot, uint64(block.timestamp + 60));
        uint256 floor = (twap * 9_900) / 10_000;
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.SlippageTooHigh.selector, spot, floor));
        acct.checkPolicy(s);
        s.minOut = floor; // even with an honest floor, the notional is the TWAP value: over the $25 per-trade cap
        vm.expectRevert(abi.encodeWithSelector(SuperstesAccount.ActionCapExceeded.selector, twap, 25e6));
        acct.checkPolicy(s);
    }

    function test_setPolicy_feesMustMatchTokens() public {
        SuperstesAccount.Policy memory np = _policy();
        uint24[] memory none = new uint24[](0);
        (bytes32[67] memory sig, bytes32[] memory p) = _ownerSig(acct.SET_POLICY_TAG(), acct.policyHash(np, _tokens(), none), 0);
        vm.expectRevert(SuperstesAccount.BadPolicy.selector);
        acct.setPolicy(np, _tokens(), none, 0, sig, p);
    }

    /// Cross-check with lib/wots.mjs policyHash (test/wots.test.mjs pins the same value).
    function test_policyHashVector() public view {
        SuperstesAccount.Policy memory v = SuperstesAccount.Policy(address(0x1111), address(0x2222), 1, 2, 3, 4);
        address[] memory t = new address[](2);
        t[0] = address(0x3333);
        t[1] = address(0x4444);
        uint24[] memory f = new uint24[](2);
        f[0] = 500;
        f[1] = 10000;
        assertEq(acct.policyHash(v, t, f), 0xf9974b2599bc5e1d7720e62e4228e32a42c3861240139a2ccaec93a454c7ca2e);
    }

    function test_tickMath_knownValues() public view {
        assertEq(pool.tickAt(uint160(1) << 96), 0);
        assertEq(_sqrtAt(0), 79228162514264337593543950336);
        assertEq(_sqrtAt(-887272), 4295128739);
        assertEq(_sqrtAt(887272), 1461446703485210103287273052203988822378723970342);
        assertEq(_sqrtAt(1), 79232123823359799118286999568);
        assertEq(_sqrtAt(-1), 79224201403219477170569942574);
    }

    function _sqrtAt(int24 t) internal pure returns (uint160) {
        return TickPrice.sqrtPriceAtTick(t);
    }

    // ------------------------------------------------------------------ factory

    function test_factory_predict_registry() public {
        SuperstesAccount.KeyTree memory ag = _tree(AGENT2_SEED, AGENT2_SEED.leaves(H));
        SuperstesAccount.KeyTree memory ow = _tree(OWNER_SEED, ownerLeaves);
        address want = factory.predict(bytes32(uint256(7)), ag, ow, _policy(), _tokens(), _fees());
        address got = factory.create(bytes32(uint256(7)), ag, ow, _policy(), _tokens(), _fees());
        assertEq(got, want);
        assertEq(factory.count(), 2);
        assertTrue(factory.isAccount(got));
        assertEq(factory.page(0, 10).length, 2);
        assertEq(factory.page(5, 10).length, 0);
        vm.expectRevert(); // same salt + owner: address taken
        factory.create(bytes32(uint256(7)), ag, ow, _policy(), _tokens(), _fees());
    }

    function test_constructor_rejectsBadTree() public {
        SuperstesAccount.KeyTree memory bad = SuperstesAccount.KeyTree(bytes32(uint256(1)), bytes32(0), 21);
        vm.expectRevert(SuperstesAccount.BadHeight.selector);
        factory.create(bytes32(0), bad, _tree(OWNER_SEED, ownerLeaves), _policy(), _tokens(), _fees());
    }

    /// Cross-check with lib/wots.mjs: the JS key tree for this seed must give the same leaf-0 pkHash and root
    /// (test/wots.test.mjs asserts the same constants).
    function test_jsVectors() public pure {
        bytes32 seed = keccak256("superstes.vector");
        bytes32[] memory lv = seed.leaves(2);
        console.log("vector pubSeed");
        console.logBytes32(seed.pubSeed());
        console.log("vector leaf0 pkHash");
        console.logBytes32(lv[0]);
        console.log("vector root h=2");
        console.logBytes32(KeyTreeSigner.root(lv));
    }
}
