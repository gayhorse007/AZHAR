// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {CreditVault} from "../src/CreditVault.sol";
import {IUniswapV3Factory, IUniswapV3Pool} from "../src/interfaces/IUniswapV3.sol";

/// @notice Creates and initializes the four credit/USDG Uniswap v3 pools at each SKU's current bootstrap
///         (or backing) price, using the fee tier in the vault's pool config.
/// @dev Optional: `seedPol` creates and initializes a missing pool by itself. Run this right before launch so the
///      initial price matches the vault; `seedPol` refuses to add liquidity if an initialized pool's price is more
///      than `maxPoolDeviationBps` away from backing.
///      forge script script/CreatePools.s.sol --rpc-url $RH_RPC_URL --broadcast --private-key $PRIVATE_KEY
contract CreatePools is Script {
    function run() external {
        string memory path = string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        string memory json = vm.readFile(path);
        CreditVault vault = CreditVault(vm.parseJsonAddress(json, ".CreditVault"));
        IUniswapV3Factory factory = vault.uniswapFactory();
        address usdg = address(vault.usdg());

        vm.startBroadcast();
        for (uint256 i; i < 4; ++i) {
            CreditVault.Sku sku = CreditVault.Sku(i);
            address c = address(vault.credit(sku));
            (, uint24 fee,,,,) = vault.pool(sku);
            uint256 price = vault.backingPerCredit(sku); // USDG (6 dec) per 1e18 credit units
            require(price > 0, "no price");

            uint160 sqrtP = sqrtPriceX96(c < usdg, price);
            address p = factory.getPool(c, usdg, fee);
            if (p == address(0)) p = factory.createPool(c, usdg, fee);
            (uint160 cur,,,,,,) = IUniswapV3Pool(p).slot0();
            if (cur == 0) IUniswapV3Pool(p).initialize(sqrtP);
            console2.log("pool", i, p);
        }
        vm.stopBroadcast();
    }

    /// @dev Raw pool price is token1/token0 in base units. Credit has 18 decimals, USDG 6.
    function sqrtPriceX96(bool creditIsToken0, uint256 usdgPerCredit) public pure returns (uint160) {
        uint256 ratioX192 = creditIsToken0
            ? Math.mulDiv(usdgPerCredit, 1 << 192, 1e18)
            : Math.mulDiv(1e18, 1 << 192, usdgPerCredit);
        return uint160(Math.sqrt(ratioX192));
    }
}
