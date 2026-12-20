// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {CreditVault} from "../src/CreditVault.sol";
import {ComputeCredit} from "../src/ComputeCredit.sol";

contract CreditVaultFuzzTest is BaseTest {
    function testFuzz_mintRedeem_neverProfitable(uint8 skuSeed, uint256 seedAmt, uint256 amt, uint16 fee) public {
        CreditVault.Sku sku = _sku(skuSeed);
        fee = uint16(bound(fee, 0, 200));
        vm.prank(owner);
        vault.setFeeBps(fee);
        seedAmt = bound(seedAmt, 1e6, 1e13);
        amt = bound(amt, 1, 1e13);

        _mint(bob, sku, seedAmt);
        _fund(alice, amt);
        (uint256 preview,) = vault.previewMint(sku, amt);
        if (preview == 0) return;
        vm.prank(alice);
        uint256 shares = vault.mint(sku, amt, 0, alice);
        assertEq(shares, preview);

        vm.prank(alice);
        uint256 out = vault.redeemUsdg(sku, shares, 0, alice);
        assertLe(out, amt, "round trip must not profit");
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function testFuzz_redeemAll_boundedByReserve(uint8 skuSeed, uint256[5] memory amts) public {
        CreditVault.Sku sku = _sku(skuSeed);
        address[5] memory users = [alice, bob, makeAddr("c"), makeAddr("d"), makeAddr("e")];
        uint256[5] memory shares;
        for (uint256 i; i < 5; ++i) {
            shares[i] = _mint(users[i], sku, bound(amts[i], 1e6, 1e12));
        }
        uint256 paid;
        uint256 startReserve = vault.reserve(sku);
        for (uint256 i; i < 5; ++i) {
            vm.prank(users[i]);
            paid += vault.redeemUsdg(sku, shares[i], 0, users[i]);
        }
        assertLe(paid, startReserve);
        assertEq(_credit(sku).totalSupply(), vault.DEAD_SHARES());
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    function testFuzz_donationDoesNotMoveRatio(uint8 skuSeed, uint256 amt, uint256 donation) public {
        CreditVault.Sku sku = _sku(skuSeed);
        _mint(alice, sku, bound(amt, 1e6, 1e13));
        uint256 b = vault.backingPerCredit(sku);
        usdg.mint(address(vault), bound(donation, 1, 1e15));
        assertEq(vault.backingPerCredit(sku), b);
    }

    function testFuzz_oracleNeverAffectsExistingRatio(uint8 skuSeed, uint256 amt, uint64 newPrice, uint32 age)
        public
    {
        CreditVault.Sku sku = _sku(skuSeed);
        uint256 shares = _mint(alice, sku, bound(amt, 1e6, 1e13));
        (uint256 before,) = vault.previewRedeem(sku, shares);
        oracle.set(vault.flopxId(sku), newPrice, uint32(block.timestamp - bound(age, 0, 30 days)));
        (uint256 afterChange,) = vault.previewRedeem(sku, shares);
        assertEq(before, afterChange);
        vm.prank(alice);
        assertEq(vault.redeemUsdg(sku, shares, 0, alice), before);
    }

    function testFuzz_partialRedeemsSumBelowFull(uint8 skuSeed, uint256 amt, uint8 parts) public {
        CreditVault.Sku sku = _sku(skuSeed);
        uint256 shares = _mint(alice, sku, bound(amt, 1e6, 1e13));
        _mint(bob, sku, 1_000e6);
        parts = uint8(bound(parts, 2, 20));
        (uint256 full,) = vault.previewRedeem(sku, shares);
        uint256 piece = shares / parts;
        uint256 got;
        for (uint256 i; i < parts - 1; ++i) {
            vm.prank(alice);
            got += vault.redeemUsdg(sku, piece, 0, alice);
        }
        uint256 rest = _credit(sku).balanceOf(alice);
        vm.prank(alice);
        got += vault.redeemUsdg(sku, rest, 0, alice);
        // Splitting a redemption can only lose to rounding (in the vault's favor), never gain.
        assertLe(got, full + parts);
    }
}
