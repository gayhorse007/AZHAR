// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CreditVault} from "../src/CreditVault.sol";
import {ComputeCredit} from "../src/ComputeCredit.sol";
import {MockUSDG, MockFlopxOracle, MockFactory, MockPositionManager} from "./mocks/Mocks.sol";

abstract contract BaseTest is Test {
    // 2026-12-20 00:00:00 UTC
    uint256 internal constant T0 = 1797724800;

    address internal constant LOW_USDG = address(0x0000000000000000000000000000000000001000);
    address internal constant HIGH_USDG = address(0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF);

    address internal constant TEXEL_CREDITS = 0x0F9Ca8534Fe3E2282d3E483861319381219445f0;
    address internal constant LATENS_ESCROW = 0x4a1E1fa45ad73CFD51850cEE668C80FdD68E6a81;

    MockUSDG internal usdg;
    MockFlopxOracle internal oracle;
    MockFactory internal factory;
    MockPositionManager internal npm;
    CreditVault internal vault;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    bytes32 internal constant ID_H100 = bytes32("H100_SXM");
    bytes32 internal constant ID_H200 = bytes32("H200");
    bytes32 internal constant ID_A100 = bytes32("A100_SXM");
    bytes32 internal constant ID_L40S = bytes32("L40S");

    uint64 internal constant P_H100 = 3_750_000;
    uint64 internal constant P_H200 = 5_006_000;
    uint64 internal constant P_A100 = 1_490_000;
    uint64 internal constant P_L40S = 1_150_000;

    function setUp() public virtual {
        _deploy(LOW_USDG);
    }

    /// @dev Deploys USDG at a chosen address so tests can control the Uniswap token order.
    function _deploy(address usdgAt) internal {
        vm.warp(T0);
        deployCodeTo("Mocks.sol:MockUSDG", usdgAt);
        usdg = MockUSDG(usdgAt);
        oracle = new MockFlopxOracle();
        factory = new MockFactory();
        npm = new MockPositionManager(address(factory));
        vault = new CreditVault(address(usdg), address(oracle), address(factory), address(npm), owner);

        oracle.set(ID_H100, P_H100, uint32(block.timestamp));
        oracle.set(ID_H200, P_H200, uint32(block.timestamp));
        oracle.set(ID_A100, P_A100, uint32(block.timestamp));
        oracle.set(ID_L40S, P_L40S, uint32(block.timestamp));

        vm.startPrank(owner);
        vault.setFlopxId(CreditVault.Sku.AION, ID_H100);
        vault.setFlopxId(CreditVault.Sku.KYRO, ID_H200);
        vault.setFlopxId(CreditVault.Sku.ORBI, ID_A100);
        vault.setFlopxId(CreditVault.Sku.LUMA, ID_L40S);
        vault.setFallbackRate(CreditVault.Sku.AION, P_H100);
        vault.setFallbackRate(CreditVault.Sku.KYRO, P_H200);
        vault.setFallbackRate(CreditVault.Sku.ORBI, P_A100);
        vault.setFallbackRate(CreditVault.Sku.LUMA, P_L40S);
        vault.setVendor(TEXEL_CREDITS, true, "Texel");
        vault.setVendor(LATENS_ESCROW, true, "LATENS");
        vm.stopPrank();
    }

    function _sku(uint256 i) internal pure returns (CreditVault.Sku) {
        return CreditVault.Sku(i % 4);
    }

    function _credit(CreditVault.Sku sku) internal view returns (ComputeCredit) {
        return vault.credit(sku);
    }

    function _fund(address who, uint256 amount) internal {
        usdg.mint(who, amount);
        vm.prank(who);
        usdg.approve(address(vault), type(uint256).max);
    }

    function _mint(address who, CreditVault.Sku sku, uint256 amount) internal returns (uint256 shares) {
        _fund(who, amount);
        vm.prank(who);
        shares = vault.mint(sku, amount, 0, who);
    }

    function _trackedSum() internal view returns (uint256 total) {
        for (uint256 i; i < 4; ++i) {
            total += vault.reserve(_sku(i)) + vault.polAccrued(_sku(i));
        }
    }
}
