// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {BaseTest} from "./Base.t.sol";
import {CreditVault} from "../src/CreditVault.sol";
import {ComputeCredit} from "../src/ComputeCredit.sol";
import {MockPool} from "./mocks/Mocks.sol";

contract CreditVaultUnitTest is BaseTest {
    CreditVault.Sku internal constant AION = CreditVault.Sku.AION;
    CreditVault.Sku internal constant KYRO = CreditVault.Sku.KYRO;
    CreditVault.Sku internal constant ORBI = CreditVault.Sku.ORBI;
    CreditVault.Sku internal constant LUMA = CreditVault.Sku.LUMA;

    event RedeemedToVendor(
        address indexed user,
        CreditVault.Sku indexed sku,
        address indexed vendor,
        uint256 shares,
        uint256 usdgOut,
        bytes32 orderRef
    );

    // ------------------------------------------------------------------
    // Deployment
    // ------------------------------------------------------------------

    function test_deployment() public view {
        assertEq(usdg.decimals(), 6);
        assertEq(vault.feeBps(), 25);
        assertEq(vault.maxOracleAge(), 2 hours);
        assertEq(vault.owner(), owner);
        string[4] memory symbols = ["AION", "KYRO", "ORBI", "LUMA"];
        for (uint256 i; i < 4; ++i) {
            ComputeCredit c = _credit(_sku(i));
            assertEq(c.symbol(), symbols[i]);
            assertEq(c.decimals(), 18);
            assertEq(c.vault(), address(vault));
            assertEq(c.totalSupply(), 0);
        }
        assertTrue(vault.isVendor(TEXEL_CREDITS));
        assertTrue(vault.isVendor(LATENS_ESCROW));
        assertEq(vault.vendorName(TEXEL_CREDITS), "Texel");
    }

    // ------------------------------------------------------------------
    // Mint
    // ------------------------------------------------------------------

    function test_firstMint_allSkus() public {
        uint64[4] memory prices = [P_H100, P_H200, P_A100, P_L40S];
        for (uint256 i; i < 4; ++i) {
            CreditVault.Sku sku = _sku(i);
            uint256 usdgIn = 1_000e6;
            uint256 fee = Math.mulDiv(usdgIn, 25, 10_000, Math.Rounding.Ceil);
            uint256 net = usdgIn - fee;
            uint256 expected = Math.mulDiv(net, 1e18, prices[i]);

            (uint256 preview, uint256 pFee) = vault.previewMint(sku, usdgIn);
            uint256 shares = _mint(alice, sku, usdgIn);

            assertEq(pFee, fee);
            assertEq(shares, expected - vault.DEAD_SHARES());
            assertEq(preview, shares);
            assertEq(_credit(sku).balanceOf(address(0xdEaD)), vault.DEAD_SHARES());
            assertEq(_credit(sku).totalSupply(), expected);
            assertEq(vault.reserve(sku), net);
            assertEq(vault.polAccrued(sku), fee);
            assertEq(vault.bootstrapPrice(sku), prices[i]);
        }
        assertEq(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function test_mint_H100_oneCreditPerGpuHourAtBootstrap() public {
        // 3.75 USDG net buys 1 AION at the 3.75 USD/h FLOPX bootstrap price.
        vm.prank(owner);
        vault.setFeeBps(0);
        uint256 shares = _mint(alice, AION, 3_750_000);
        assertEq(shares + vault.DEAD_SHARES(), 1e18);
        assertApproxEqRel(vault.impliedHours(AION), 1e18, 1e12); // backing == reference price
    }

    function test_feeCeilRounding() public {
        _mint(bob, AION, 1_000e6);
        uint256 before = vault.polAccrued(AION);
        // 401 * 25 / 10000 = 1.0025 -> ceil 2
        _mint(alice, AION, 401);
        assertEq(vault.polAccrued(AION) - before, 2);
        // 400 * 25 / 10000 = 1 exactly -> 1
        before = vault.polAccrued(AION);
        _mint(alice, AION, 400);
        assertEq(vault.polAccrued(AION) - before, 1);
        // 1 wei -> fee 1, net 0 -> no shares
        _fund(alice, 1);
        vm.prank(alice);
        vm.expectRevert(CreditVault.ZeroAmount.selector);
        vault.mint(AION, 1, 0, alice);
    }

    function test_firstMint_revertsWhenNotAboveDeadShares() public {
        // net 0 -> shares 0 <= DEAD_SHARES
        _fund(alice, 1);
        vm.prank(alice);
        vm.expectRevert(CreditVault.InsufficientFirstMint.selector);
        vault.mint(AION, 1, 0, alice);
    }

    function test_secondMint_proRata() public {
        uint256 s1 = _mint(alice, ORBI, 1_000e6);
        uint256 s2 = _mint(bob, ORBI, 1_000e6);
        // Same deposit after the first: pro-rata gives (almost) the same shares as the first minter + dead shares.
        assertApproxEqRel(s2, s1 + vault.DEAD_SHARES(), 1e10);
        assertLe(s2, s1 + vault.DEAD_SHARES());
    }

    function test_mint_slippage() public {
        (uint256 preview,) = vault.previewMint(KYRO, 500e6);
        _fund(alice, 500e6);
        vm.prank(alice);
        vm.expectRevert(CreditVault.SlippageExceeded.selector);
        vault.mint(KYRO, 500e6, preview + 1, alice);
        vm.prank(alice);
        uint256 s = vault.mint(KYRO, 500e6, preview, alice);
        assertEq(s, preview);
    }

    function test_mint_toOtherRecipient() public {
        _fund(alice, 100e6);
        vm.prank(alice);
        uint256 s = vault.mint(LUMA, 100e6, 0, bob);
        assertEq(_credit(LUMA).balanceOf(bob), s);
        assertEq(_credit(LUMA).balanceOf(alice), 0);
    }

    function test_mint_zeroReverts() public {
        vm.expectRevert(CreditVault.ZeroAmount.selector);
        vault.mint(AION, 0, 0, alice);
        vm.expectRevert(CreditVault.ZeroAddress.selector);
        vault.mint(AION, 1e6, 0, address(0));
    }

    // ------------------------------------------------------------------
    // Redeem
    // ------------------------------------------------------------------

    function test_redeemUsdg_allSkus() public {
        for (uint256 i; i < 4; ++i) {
            CreditVault.Sku sku = _sku(i);
            uint256 shares = _mint(alice, sku, 2_000e6);
            uint256 reserveBefore = vault.reserve(sku);

            (uint256 preview, uint256 fee) = vault.previewRedeem(sku, shares);
            uint256 balBefore = usdg.balanceOf(alice);
            vm.prank(alice);
            uint256 out = vault.redeemUsdg(sku, shares, preview, alice);

            assertEq(out, preview);
            assertEq(usdg.balanceOf(alice) - balBefore, out);
            assertEq(_credit(sku).balanceOf(alice), 0);
            assertEq(_credit(sku).totalSupply(), vault.DEAD_SHARES());
            assertLe(out + fee, reserveBefore);
            // Round trip loses roughly 2x the fee.
            assertApproxEqRel(out, 2_000e6 * 9950 / 10_000, 1e14);
        }
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function test_redeem_feeCeil() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        uint256 part = shares / 7;
        (uint256 out, uint256 fee) = vault.previewRedeem(AION, part);
        uint256 gross = out + fee;
        assertEq(fee, Math.mulDiv(gross, 25, 10_000, Math.Rounding.Ceil));
    }

    function test_redeem_slippage() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        (uint256 preview,) = vault.previewRedeem(AION, shares);
        vm.prank(alice);
        vm.expectRevert(CreditVault.SlippageExceeded.selector);
        vault.redeemUsdg(AION, shares, preview + 1, alice);
    }

    function test_redeem_insufficientShares() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        vm.prank(bob);
        vm.expectRevert(CreditVault.InsufficientShares.selector);
        vault.redeemUsdg(AION, shares, 0, bob);
    }

    function test_redeem_unaffectedByOraclePriceChange() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        (uint256 before,) = vault.previewRedeem(AION, shares);
        oracle.set(ID_H100, P_H100 * 3, uint32(block.timestamp));
        (uint256 afterUp,) = vault.previewRedeem(AION, shares);
        oracle.setRevertAll(true);
        (uint256 afterDown,) = vault.previewRedeem(AION, shares);
        assertEq(before, afterUp);
        assertEq(before, afterDown);
        vm.prank(alice);
        assertEq(vault.redeemUsdg(AION, shares, 0, alice), before);
    }

    function test_redeem_afterMintAtHigherPrice_stillProRata() public {
        // Alice mints at bootstrap, then the GPU price triples: credits keep the same USDG backing,
        // only the implied GPU-hours change.
        _mint(alice, AION, 1_000e6);
        uint256 hoursBefore = vault.impliedHours(AION);
        uint256 backingBefore = vault.backingPerCredit(AION);
        oracle.set(ID_H100, P_H100 * 3, uint32(block.timestamp));
        assertEq(vault.backingPerCredit(AION), backingBefore);
        assertApproxEqRel(vault.impliedHours(AION), hoursBefore / 3, 1e12);
    }

    // ------------------------------------------------------------------
    // Oracle bootstrap
    // ------------------------------------------------------------------

    function test_bootstrap_staleOracle_usesStoredPrice() public {
        // Store a bootstrap price, exit fully, then make the oracle stale with a new price.
        uint256 shares = _mint(alice, AION, 1_000e6);
        vm.prank(alice);
        vault.redeemUsdg(AION, shares, 0, alice);
        assertEq(_credit(AION).totalSupply(), vault.DEAD_SHARES());

        oracle.set(ID_H100, 9_000_000, uint32(block.timestamp));
        vm.warp(block.timestamp + 2 hours + 1);
        assertEq(vault.backingPerCredit(AION), P_H100);
        (,, bool fresh) = vault.referencePrice(AION);
        assertFalse(fresh);
        uint256 s = _mint(bob, AION, 375e6);
        assertEq(s, Math.mulDiv(375e6 - 937_500, 1e18, P_H100));
    }

    function test_bootstrap_freshOracle_updatesStoredPrice() public {
        oracle.set(ID_KYRO_ID(), 6_000_000, uint32(block.timestamp - 1 hours));
        _mint(alice, KYRO, 100e6);
        assertEq(vault.bootstrapPrice(KYRO), 6_000_000);
    }

    function test_bootstrap_revertingOracle_usesFallback() public {
        oracle.setRevertAll(true);
        uint256 s = _mint(alice, ORBI, 149e6);
        uint256 net = 149e6 - Math.mulDiv(149e6, 25, 10_000, Math.Rounding.Ceil);
        assertEq(s, Math.mulDiv(net, 1e18, P_A100) - vault.DEAD_SHARES());
        assertEq(vault.bootstrapPrice(ORBI), 0);
    }

    function test_bootstrap_garbageOracle_usesFallback() public {
        oracle.setGarbage(true);
        uint256 s = _mint(alice, LUMA, 115e6);
        assertGt(s, 0);
        (uint256 p,,) = vault.referencePrice(LUMA);
        assertEq(p, 0);
        assertEq(vault.impliedHours(LUMA), 0);
    }

    function test_bootstrap_unknownId_usesFallback() public {
        vm.prank(owner);
        vault.setFlopxId(LUMA, bytes32("NOT_A_GPU"));
        uint256 s = _mint(alice, LUMA, 115e6);
        assertGt(s, 0);
    }

    function test_bootstrap_noPrice_reverts() public {
        oracle.setRevertAll(true);
        vm.prank(owner);
        vault.setFallbackRate(AION, 0);
        _fund(alice, 100e6);
        vm.prank(alice);
        vm.expectRevert(CreditVault.NoBootstrapPrice.selector);
        vault.mint(AION, 100e6, 0, alice);
        (uint256 s,) = vault.previewMint(AION, 100e6);
        assertEq(s, 0);
    }

    function test_oracleFutureTimestamp_treatedAsFresh() public {
        oracle.set(ID_H100, 4_000_000, uint32(block.timestamp + 60));
        _mint(alice, AION, 100e6);
        assertEq(vault.bootstrapPrice(AION), 4_000_000);
    }

    function test_oracleIgnoredOnceSupplyExists() public {
        _mint(alice, AION, 1_000e6);
        uint256 backing = vault.backingPerCredit(AION);
        oracle.set(ID_H100, 100_000_000, uint32(block.timestamp));
        uint256 s = _mint(bob, AION, 1_000e6);
        // Bob gets the pro-rata ratio, not the new oracle price.
        assertApproxEqRel(s, Math.mulDiv(1_000e6 - 2_500_000, 1e18, backing), 1e12);
    }

    // ------------------------------------------------------------------
    // Vendor redemption
    // ------------------------------------------------------------------

    function test_redeemToVendor_paysCallerAndEmits() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        (uint256 preview,) = vault.previewRedeem(AION, shares);
        bytes32 ref = keccak256("order-1");

        vm.expectEmit(true, true, true, true, address(vault));
        emit RedeemedToVendor(alice, AION, TEXEL_CREDITS, shares, preview, ref);
        vm.prank(alice);
        uint256 out = vault.redeemToVendor(AION, shares, preview, TEXEL_CREDITS, ref);

        assertEq(out, preview);
        assertEq(usdg.balanceOf(alice), out);
        assertEq(usdg.balanceOf(TEXEL_CREDITS), 0);
    }

    function test_redeemToVendor_requiresAllowlist() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        vm.prank(alice);
        vm.expectRevert(CreditVault.NotVendor.selector);
        vault.redeemToVendor(AION, shares, 0, bob, bytes32(0));

        vm.prank(owner);
        vault.setVendor(TEXEL_CREDITS, false, "");
        vm.prank(alice);
        vm.expectRevert(CreditVault.NotVendor.selector);
        vault.redeemToVendor(AION, shares, 0, TEXEL_CREDITS, bytes32(0));
        assertEq(vault.vendorName(TEXEL_CREDITS), "");
    }

    // ------------------------------------------------------------------
    // Pause
    // ------------------------------------------------------------------

    function test_pause_neverBlocksExits() public {
        uint256 shares = _mint(alice, AION, 1_000e6);
        vm.prank(owner);
        vault.pause();

        _fund(bob, 100e6);
        vm.prank(bob);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vault.mint(AION, 100e6, 0, bob);

        vm.expectRevert(Pausable.EnforcedPause.selector);
        vault.seedPol(AION);

        // Transfers still work.
        ComputeCredit aion = _credit(AION);
        vm.prank(alice);
        aion.transfer(bob, shares / 2);

        vm.prank(alice);
        assertGt(vault.redeemUsdg(AION, shares / 2, 0, alice), 0);
        vm.prank(bob);
        assertGt(vault.redeemToVendor(AION, shares / 2, 0, LATENS_ESCROW, bytes32("x")), 0);

        vm.prank(owner);
        vault.unpause();
        vm.prank(bob);
        vault.mint(AION, 100e6, 0, bob);
    }

    // ------------------------------------------------------------------
    // Access control
    // ------------------------------------------------------------------

    function test_computeCredit_notVault() public {
        ComputeCredit c = _credit(AION);
        vm.expectRevert(ComputeCredit.NotVault.selector);
        c.mint(alice, 1);
        vm.expectRevert(ComputeCredit.NotVault.selector);
        c.burn(alice, 1);
    }

    function test_admin_onlyOwner() public {
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice);
        vm.startPrank(alice);
        vm.expectRevert(err);
        vault.setFeeBps(10);
        vm.expectRevert(err);
        vault.setMaxOracleAge(1 hours);
        vm.expectRevert(err);
        vault.setFallbackRate(AION, 1);
        vm.expectRevert(err);
        vault.setFlopxId(AION, bytes32("X"));
        vm.expectRevert(err);
        vault.setVendor(bob, true, "x");
        vm.expectRevert(err);
        vault.setPoolConfig(AION, 500, -887270, 887270, 1);
        vm.expectRevert(err);
        vault.setMaxPoolDeviationBps(50);
        vm.expectRevert(err);
        vault.pause();
        vm.stopPrank();
    }

    function test_admin_caps() public {
        vm.startPrank(owner);
        vm.expectRevert(CreditVault.FeeTooHigh.selector);
        vault.setFeeBps(201);
        vault.setFeeBps(200);
        assertEq(vault.feeBps(), 200);

        vm.expectRevert(CreditVault.InvalidOracleAge.selector);
        vault.setMaxOracleAge(0);
        vm.expectRevert(CreditVault.InvalidOracleAge.selector);
        vault.setMaxOracleAge(7 days + 1);
        vault.setMaxOracleAge(30 minutes);
        assertEq(vault.maxOracleAge(), 30 minutes);

        vm.expectRevert(CreditVault.InvalidDeviation.selector);
        vault.setMaxPoolDeviationBps(0);
        vm.expectRevert(CreditVault.InvalidDeviation.selector);
        vault.setMaxPoolDeviationBps(1_001);

        vm.expectRevert(CreditVault.ZeroAddress.selector);
        vault.setVendor(address(0), true, "x");
        vm.stopPrank();
    }

    function test_twoStepOwnership() public {
        vm.prank(owner);
        vault.transferOwnership(bob);
        assertEq(vault.owner(), owner);
        assertEq(vault.pendingOwner(), bob);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.acceptOwnership();
        vm.prank(bob);
        vault.acceptOwnership();
        assertEq(vault.owner(), bob);
    }

    function test_setPoolConfig_validation() public {
        vm.startPrank(owner);
        vm.expectRevert(CreditVault.InvalidFeeTier.selector);
        vault.setPoolConfig(AION, 2500, -600, 600, 1);
        vm.expectRevert(CreditVault.InvalidTicks.selector);
        vault.setPoolConfig(AION, 500, -605, 600, 1); // not aligned to spacing 10
        vm.expectRevert(CreditVault.InvalidTicks.selector);
        vault.setPoolConfig(AION, 500, 600, 600, 1);
        vm.expectRevert(CreditVault.InvalidTicks.selector);
        vault.setPoolConfig(AION, 3000, -887280, 887220, 1); // below MIN_TICK
        vault.setPoolConfig(AION, 3000, -887220, 887220, 5e6);
        vm.stopPrank();
        (, uint24 fee, int24 lo, int24 hi, uint256 thr,) = vault.pool(AION);
        assertEq(fee, 3000);
        assertEq(lo, -887220);
        assertEq(hi, 887220);
        assertEq(thr, 5e6);
    }

    // ------------------------------------------------------------------
    // Donations / inflation
    // ------------------------------------------------------------------

    function test_donation_doesNotMoveBacking() public {
        _mint(alice, AION, 1_000e6);
        uint256 backing = vault.backingPerCredit(AION);
        usdg.mint(address(vault), 1_000_000e6);
        assertEq(vault.backingPerCredit(AION), backing);
        uint256 s = _mint(bob, AION, 1_000e6);
        assertGt(s, 0);
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function test_inflationAttack_firstDepositorCannotStealSecond() public {
        // Attacker mints the minimum, redeems almost all, and donates. Victim still gets fair shares.
        uint256 a = _mint(bob, AION, 1e6);
        vm.prank(bob);
        vault.redeemUsdg(AION, a - 1, 0, bob);
        usdg.mint(address(vault), 10_000e6); // donation is ignored by accounting

        uint256 victimShares = _mint(alice, AION, 1_000e6);
        (uint256 victimOut,) = vault.previewRedeem(AION, victimShares);
        assertApproxEqRel(victimOut, 1_000e6 * 9950 / 10_000, 1e15);
    }

    // ------------------------------------------------------------------
    // POL seeding
    // ------------------------------------------------------------------

    function _accrue(CreditVault.Sku sku) internal {
        vm.prank(owner);
        vault.setFeeBps(200);
        _mint(alice, sku, 10_000e6); // 200 USDG fee >= 100 USDG default threshold
    }

    function test_seedPol_belowThreshold() public {
        _mint(alice, AION, 1_000e6);
        vm.expectRevert(CreditVault.BelowThreshold.selector);
        vault.seedPol(AION);
    }

    function test_seedPol_usdgToken0() public {
        _seedAndCheck(AION);
    }

    function test_seedPol_creditToken0() public {
        _deploy(HIGH_USDG);
        _seedAndCheck(KYRO);
    }

    function _seedAndCheck(CreditVault.Sku sku) internal {
        _accrue(sku);
        ComputeCredit c = _credit(sku);
        bool creditIsToken0 = address(c) < address(usdg);
        assertEq(creditIsToken0, address(usdg) == HIGH_USDG);

        uint256 backingBefore = vault.backingPerCredit(sku);
        uint256 accrued = vault.polAccrued(sku);
        address caller = makeAddr("keeper");
        vm.prank(caller);
        uint256 tokenId = vault.seedPol(sku);

        assertEq(vault.polTokenId(sku), tokenId);
        assertEq(npm.ownerOf(tokenId), address(vault));
        (address poolAddr,,,,, uint256 deployed) = vault.pool(sku);
        assertTrue(poolAddr != address(0));
        assertEq(poolAddr, factory.getPool(address(c), address(usdg), 500));
        assertApproxEqRel(deployed, accrued, 1e15);
        assertLt(vault.polAccrued(sku), accrued / 1000 + 2);

        // Pool initialized at the backing price.
        uint160 sp = MockPool(poolAddr).sqrtPriceX96();
        uint256 poolBacking = creditIsToken0
            ? Math.mulDiv(Math.mulDiv(1e18, sp, 1 << 96), sp, 1 << 96)
            : Math.mulDiv(Math.mulDiv(1e18, 1 << 96, sp), 1 << 96, sp);
        assertApproxEqRel(poolBacking, backingBefore, 1e15);

        // Backing ratio unchanged (within rounding) and invariants hold.
        assertApproxEqRel(vault.backingPerCredit(sku), backingBefore, 1e12);
        assertGe(vault.backingPerCredit(sku), backingBefore - 1);
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
        (uint256 grossAll,) = (vault.previewRedeem(sku, c.totalSupply()));
        assertLe(grossAll, vault.reserve(sku));

        // Second seed increases liquidity on the same NFT.
        _mint(bob, sku, 10_000e6);
        uint256 id2 = vault.seedPol(sku);
        assertEq(id2, tokenId);

        // Config is frozen after the first seed.
        vm.prank(owner);
        vm.expectRevert(CreditVault.PolAlreadySeeded.selector);
        vault.setPoolConfig(sku, 500, -887270, 887270, 1);
    }

    function test_seedPol_rejectsManipulatedPool() public {
        _accrue(AION);
        vault.seedPol(AION);
        (address poolAddr,,,,,) = vault.pool(AION);
        (uint160 sp,,,,,,) = MockPool(poolAddr).slot0();
        MockPool(poolAddr).setSqrtPrice(uint160(uint256(sp) * 110 / 100));
        _mint(bob, AION, 10_000e6);
        vm.expectRevert(CreditVault.PoolPriceDeviation.selector);
        vault.seedPol(AION);
    }

    /// Regression: a pool front-run-initialized at a wrong price with no liquidity used to block seeding forever.
    function test_seedPol_realignsEmptyMispricedPool_bothOrders() public {
        for (uint256 round; round < 2; ++round) {
            if (round == 1) _deploy(HIGH_USDG);
            _accrue(AION);
            address p = factory.createPool(address(_credit(AION)), address(usdg), 500);
            MockPool(p).initialize(uint160(1) << 96); // price 1 raw: absurd for an 18-vs-6 decimal pair
            vault.seedPol(AION);
            (uint160 sp,,,,,,) = MockPool(p).slot0();
            bool creditIsToken0 = address(_credit(AION)) < address(usdg);
            uint256 poolBacking = creditIsToken0
                ? Math.mulDiv(Math.mulDiv(1e18, sp, 1 << 96), sp, 1 << 96)
                : Math.mulDiv(Math.mulDiv(1e18, 1 << 96, sp), 1 << 96, sp);
            assertApproxEqRel(poolBacking, vault.backingPerCredit(AION), 1e15);
            assertGt(vault.polTokenId(AION), 0);
            assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
        }
    }

    function test_seedPol_mispricedPoolWithLiquidity_reverts() public {
        _accrue(AION);
        address p = factory.createPool(address(_credit(AION)), address(usdg), 500);
        MockPool(p).initialize(uint160(1) << 96);
        MockPool(p).setLiquidity(1);
        // In-range liquidity exists, so arbitrage can fix the price: the vault refuses instead of realigning.
        vm.expectRevert(CreditVault.PoolPriceDeviation.selector);
        vault.seedPol(AION);
    }

    function test_seedPol_realignThatWouldCostTokens_reverts() public {
        _accrue(AION);
        address p = factory.createPool(address(_credit(AION)), address(usdg), 500);
        MockPool(p).initialize(uint160(1) << 96);
        MockPool(p).setOweOnSwap(true);
        vm.expectRevert(CreditVault.PoolNotEmpty.selector);
        vault.seedPol(AION);
    }

    function test_swapCallback_onlyDuringRealign() public {
        vm.expectRevert(CreditVault.UnexpectedPool.selector);
        vault.uniswapV3SwapCallback(0, 0, "");
    }

    function test_renounceOwnership_disabled() public {
        vm.prank(owner);
        vm.expectRevert(CreditVault.RenounceDisabled.selector);
        vault.renounceOwnership();
        assertEq(vault.owner(), owner);
    }

    function test_seedPol_existingUninitializedPool() public {
        _accrue(LUMA);
        // Someone creates the pool first without initializing it.
        factory.createPool(address(_credit(LUMA)), address(usdg), 500);
        vault.seedPol(LUMA);
        assertGt(vault.polTokenId(LUMA), 0);
    }

    function test_seedPol_customTicks_returnsUnused() public {
        vm.prank(owner);
        vault.setPoolConfig(ORBI, 3000, -600, 600, 1e6);
        _accrue(ORBI);
        vault.seedPol(ORBI);
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function test_collectPolFees() public {
        _accrue(AION);
        uint256 tokenId = vault.seedPol(AION);
        ComputeCredit c = _credit(AION);
        bool creditIsToken0 = address(c) < address(usdg);

        // Simulate trading fees: 5 USDG and 1 AION owed to the position.
        usdg.mint(address(npm), 5e6);
        vm.prank(alice);
        c.transfer(address(npm), 1e18);
        if (creditIsToken0) npm.addFees(tokenId, 1e18, 5e6);
        else npm.addFees(tokenId, 5e6, 1e18);

        uint256 accruedBefore = vault.polAccrued(AION);
        uint256 supplyBefore = c.totalSupply();
        uint256 backingBefore = vault.backingPerCredit(AION);
        (uint256 u, uint256 cr) = vault.collectPolFees(AION);
        assertEq(u, 5e6);
        assertEq(cr, 1e18);
        assertEq(vault.polAccrued(AION), accruedBefore + 5e6);
        assertEq(c.totalSupply(), supplyBefore - 1e18);
        assertGt(vault.backingPerCredit(AION), backingBefore);
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function test_seedPol_afterFullExit_usesBootstrapPrice() public {
        vm.prank(owner);
        vault.setFeeBps(200);
        vm.prank(owner);
        vault.setPoolConfig(AION, 500, -887270, 887270, 1e6);
        uint256 s = _mint(alice, AION, 1_000e6);
        vm.prank(alice);
        vault.redeemUsdg(AION, s, 0, alice);
        assertEq(_credit(AION).totalSupply(), vault.DEAD_SHARES());

        vault.seedPol(AION);
        // Only dead shares existed, so the POL credits are priced at the bootstrap price, not the empty ratio.
        assertApproxEqRel(vault.backingPerCredit(AION), P_H100, 1e15);
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function test_collectPolFees_noPosition() public {
        vm.expectRevert(CreditVault.NoSupply.selector);
        vault.collectPolFees(AION);
    }

    function ID_KYRO_ID() internal pure returns (bytes32) {
        return ID_H200;
    }
}
