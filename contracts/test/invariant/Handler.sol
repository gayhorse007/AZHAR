// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CreditVault} from "../../src/CreditVault.sol";
import {ComputeCredit} from "../../src/ComputeCredit.sol";
import {MockUSDG, MockFlopxOracle, MockPositionManager} from "../mocks/Mocks.sol";

/// @notice Bounded random actions against the vault: mint, redeem, vendor redeem, fee and oracle changes,
///         donations, inflation attempts, POL seeding and fee collection, pause toggles and time travel.
contract Handler is Test {
    CreditVault public vault;
    MockUSDG public usdg;
    MockFlopxOracle public oracle;
    MockPositionManager public npm;
    address public owner;
    address public vendor;

    address[] public actors;

    // Ghost flags (must stay false).
    bool public ghostRedeemBlocked;
    bool public ghostOracleMovedRatio;
    bool public ghostDonationMovedRatio;
    bool public ghostSeedMovedRatioDown;
    bool public ghostVictimLost;

    uint256 public calls;
    uint256 public seeds;
    uint256 public collects;
    uint256 public redeems;

    constructor(
        CreditVault vault_,
        MockUSDG usdg_,
        MockFlopxOracle oracle_,
        MockPositionManager npm_,
        address owner_,
        address vendor_
    ) {
        vault = vault_;
        usdg = usdg_;
        oracle = oracle_;
        npm = npm_;
        owner = owner_;
        vendor = vendor_;
        for (uint256 i; i < 5; ++i) {
            address a = makeAddr(string(abi.encodePacked("actor", vm.toString(i))));
            actors.push(a);
            vm.prank(a);
            usdg.approve(address(vault), type(uint256).max);
        }
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function _sku(uint256 s) internal pure returns (CreditVault.Sku) {
        return CreditVault.Sku(s % 4);
    }

    function _actor(uint256 s) internal view returns (address) {
        return actors[s % actors.length];
    }

    function _ratio(CreditVault.Sku sku) internal view returns (uint256 r, uint256 s) {
        r = vault.reserve(sku) + 1;
        s = vault.credit(sku).totalSupply() + 1e3;
    }

    function mint(uint256 actorSeed, uint256 skuSeed, uint256 amount) external {
        calls++;
        address a = _actor(actorSeed);
        CreditVault.Sku sku = _sku(skuSeed);
        amount = bound(amount, 1e6, 1e12);
        usdg.mint(a, amount);
        vm.prank(a);
        try vault.mint(sku, amount, 0, a) {} catch {}
    }

    function redeem(uint256 actorSeed, uint256 skuSeed, uint256 frac, bool toVendor) external {
        calls++;
        address a = _actor(actorSeed);
        CreditVault.Sku sku = _sku(skuSeed);
        uint256 bal = vault.credit(sku).balanceOf(a);
        if (bal == 0) return;
        uint256 shares = bound(frac, 1, bal);
        vm.prank(a);
        if (toVendor) {
            try vault.redeemToVendor(sku, shares, 0, vendor, bytes32(frac)) {}
            catch {
                ghostRedeemBlocked = true;
            }
        } else {
            try vault.redeemUsdg(sku, shares, 0, a) {
                redeems++;
            }
            catch {
                ghostRedeemBlocked = true;
            }
        }
    }

    function setFee(uint16 fee) external {
        calls++;
        vm.prank(owner);
        vault.setFeeBps(uint16(bound(fee, 0, 200)));
    }

    function changeOracle(uint256 skuSeed, uint64 price, uint256 age, uint8 mode) external {
        calls++;
        CreditVault.Sku sku = _sku(skuSeed);
        (uint256 r0, uint256 s0) = _ratio(sku);
        mode = mode % 4;
        if (mode == 0) {
            oracle.set(vault.flopxId(sku), uint64(bound(price, 0, 100e6)), uint32(block.timestamp - bound(age, 0, 3 days)));
        } else if (mode == 1) {
            oracle.setRevertAll(true);
        } else if (mode == 2) {
            oracle.setGarbage(true);
        } else {
            oracle.setRevertAll(false);
            oracle.setGarbage(false);
        }
        (uint256 r1, uint256 s1) = _ratio(sku);
        if (r0 != r1 || s0 != s1) ghostOracleMovedRatio = true;
    }

    function donate(uint256 skuSeed, uint256 amount) external {
        calls++;
        CreditVault.Sku sku = _sku(skuSeed);
        uint256 before = vault.backingPerCredit(sku);
        usdg.mint(address(vault), bound(amount, 1, 1e13));
        if (vault.backingPerCredit(sku) != before) ghostDonationMovedRatio = true;
    }

    /// @dev Classic inflation attempt: mint minimal, redeem all but 1 wei, donate, then a victim mints.
    function inflationAttempt(uint256 skuSeed, uint256 victimAmount) external {
        calls++;
        CreditVault.Sku sku = _sku(skuSeed);
        address attacker = actors[0];
        address victim = actors[1];
        usdg.mint(attacker, 1e6);
        vm.prank(attacker);
        try vault.mint(sku, 1e6, 0, attacker) returns (uint256 s) {
            if (s > 1) {
                vm.prank(attacker);
                vault.redeemUsdg(sku, s - 1, 0, attacker);
            }
        } catch {}
        usdg.mint(address(vault), 1e12);
        victimAmount = bound(victimAmount, 1e6, 1e10);
        usdg.mint(victim, victimAmount);
        vm.prank(victim);
        try vault.mint(sku, victimAmount, 0, victim) returns (uint256 vs) {
            (uint256 out,) = vault.previewRedeem(sku, vs);
            // Victim loses at most fees (2 x 2%) plus rounding.
            if (out * 10_000 + 10_000 < victimAmount * 9_500) ghostVictimLost = true;
        } catch {}
    }

    function seedPol(uint256 skuSeed) external {
        calls++;
        CreditVault.Sku sku = _sku(skuSeed);
        (uint256 r0, uint256 s0) = _ratio(sku);
        // With only dead shares left there are no holders to dilute: seeding then prices at the bootstrap rate.
        bool hasHolders = vault.credit(sku).totalSupply() > vault.DEAD_SHARES();
        try vault.seedPol(sku) {
            seeds++;
            (uint256 r1, uint256 s1) = _ratio(sku);
            // r1/s1 >= r0/s0 - rounding
            if (hasHolders && r1 * s0 + s0 < r0 * s1) ghostSeedMovedRatioDown = true;
        } catch {}
    }

    function collectFees(uint256 skuSeed, uint256 usdgFee) external {
        calls++;
        CreditVault.Sku sku = _sku(skuSeed);
        uint256 id = vault.polTokenId(sku);
        if (id == 0) return;
        usdgFee = bound(usdgFee, 0, 1e9);
        usdg.mint(address(npm), usdgFee);
        bool creditIsToken0 = address(vault.credit(sku)) < address(usdg);
        if (creditIsToken0) npm.addFees(id, 0, usdgFee);
        else npm.addFees(id, usdgFee, 0);
        vault.collectPolFees(sku);
        collects++;
    }

    function lowerThreshold(uint256 skuSeed) external {
        calls++;
        CreditVault.Sku sku = _sku(skuSeed);
        if (vault.polTokenId(sku) != 0) return;
        vm.prank(owner);
        vault.setPoolConfig(sku, 500, -887270, 887270, 1e6);
    }

    function togglePause(bool p) external {
        calls++;
        vm.startPrank(owner);
        if (p && !vault.paused()) vault.pause();
        if (!p && vault.paused()) vault.unpause();
        vm.stopPrank();
    }

    function warp(uint256 dt) external {
        calls++;
        vm.warp(block.timestamp + bound(dt, 1, 6 hours));
    }
}
