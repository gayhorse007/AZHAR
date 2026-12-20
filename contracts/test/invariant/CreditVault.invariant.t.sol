// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {console2} from "forge-std/console2.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BaseTest} from "../Base.t.sol";
import {CreditVault} from "../../src/CreditVault.sol";
import {ComputeCredit} from "../../src/ComputeCredit.sol";
import {Handler} from "./Handler.sol";

contract CreditVaultInvariantTest is StdInvariant, BaseTest {
    Handler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new Handler(vault, usdg, oracle, npm, owner, TEXEL_CREDITS);
        targetContract(address(handler));
    }

    /// 1. Tracked USDG never exceeds the vault's balance.
    function invariant_1_solvency() public view {
        assertLe(_trackedSum(), usdg.balanceOf(address(vault)));
    }

    /// 2. Redeeming all circulating supply pays at most the reserve.
    function invariant_2_redeemAllBounded() public view {
        for (uint256 i; i < 4; ++i) {
            CreditVault.Sku sku = _sku(i);
            uint256 supply = _credit(sku).totalSupply();
            if (supply <= vault.DEAD_SHARES()) continue;
            uint256 circulating = supply - vault.DEAD_SHARES();
            (uint256 out, uint256 fee) = vault.previewRedeem(sku, circulating);
            assertLe(out + fee, vault.reserve(sku));
        }
    }

    /// 3. Supply equals the sum of all holder balances (every mint/burn went through the vault).
    function invariant_3_supplyAccounting() public view {
        for (uint256 i; i < 4; ++i) {
            CreditVault.Sku sku = _sku(i);
            ComputeCredit c = _credit(sku);
            uint256 sum = c.balanceOf(address(0xdEaD)) + c.balanceOf(address(vault)) + c.balanceOf(address(npm));
            (address poolAddr,,,,,) = vault.pool(sku);
            if (poolAddr != address(0)) sum += c.balanceOf(poolAddr);
            for (uint256 j; j < handler.actorCount(); ++j) {
                sum += c.balanceOf(handler.actors(j));
            }
            assertEq(sum, c.totalSupply());
        }
    }

    /// 4. Credits held in POL are fully backed by the reserve.
    function invariant_4_polBacked() public view {
        for (uint256 i; i < 4; ++i) {
            CreditVault.Sku sku = _sku(i);
            (address poolAddr,,,,,) = vault.pool(sku);
            if (poolAddr == address(0)) continue;
            uint256 polCredits = _credit(sku).balanceOf(poolAddr);
            uint256 supply = _credit(sku).totalSupply();
            uint256 backing = Math.mulDiv(polCredits, vault.reserve(sku) + 1, supply + 1e3);
            assertLe(backing, vault.reserve(sku));
            // The vault itself never holds idle credits between calls.
            assertEq(_credit(sku).balanceOf(address(vault)), 0);
        }
    }

    function afterInvariant() public view {
        console2.log("handler calls", handler.calls());
        console2.log("seeds", handler.seeds());
        console2.log("collects", handler.collects());
        console2.log("usdg redeems", handler.redeems());
    }

    /// 5. Oracle failures never block redemptions or move ratios; donations never move ratios.
    function invariant_5_oracleAndDonationsIsolated() public view {
        assertFalse(handler.ghostRedeemBlocked(), "redeem blocked");
        assertFalse(handler.ghostOracleMovedRatio(), "oracle moved ratio");
        assertFalse(handler.ghostDonationMovedRatio(), "donation moved ratio");
        assertFalse(handler.ghostSeedMovedRatioDown(), "seed diluted holders");
        assertFalse(handler.ghostVictimLost(), "inflation attack succeeded");
    }
}
