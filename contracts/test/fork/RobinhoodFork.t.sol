// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CreditVault} from "../../src/CreditVault.sol";
import {ComputeCredit} from "../../src/ComputeCredit.sol";
import {IFlopxOracle} from "../../src/interfaces/IFlopxOracle.sol";
import {
    IUniswapV3Factory,
    IUniswapV3Pool,
    INonfungiblePositionManager,
    ISwapRouter02,
    IQuoterV2
} from "../../src/interfaces/IUniswapV3.sol";

/// @notice Runs against Robinhood Chain (4663). Skipped unless RH_RPC_URL is set.
contract RobinhoodForkTest is Test {
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant FLOPX = 0xC2D1cACeA37A0bC7F25e3396F69608f52cAb50d5;
    address internal constant FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address internal constant NPM = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address internal constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address internal constant QUOTER = 0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7;
    address internal constant TEXEL_CREDITS = 0x0F9Ca8534Fe3E2282d3E483861319381219445f0;

    bool internal forked;
    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");

    function setUp() public {
        string memory url = vm.envOr("RH_RPC_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        forked = true;
    }

    modifier onlyFork() {
        if (!forked) {
            vm.skip(true);
            return;
        }
        _;
    }

    function test_chainId() public onlyFork {
        assertEq(block.chainid, 4663);
    }

    function test_liveUsdg() public onlyFork {
        assertEq(IERC20Metadata(USDG).decimals(), 6);
        assertEq(IERC20Metadata(USDG).symbol(), "USDG");
        assertEq(IERC20Metadata(USDG).name(), "Global Dollar");
    }

    function test_liveFlopx() public onlyFork {
        assertEq(IFlopxOracle(FLOPX).decimals(), 6);
        bytes32[4] memory ids = [bytes32("H100_SXM"), bytes32("H200"), bytes32("A100_SXM"), bytes32("L40S")];
        for (uint256 i; i < 4; ++i) {
            (uint64 price, uint32 updatedAt) = IFlopxOracle(FLOPX).getPrice(ids[i]);
            assertGt(price, 0);
            assertGt(updatedAt, 0);
            console2.log(string(abi.encodePacked(ids[i])), price, block.timestamp - updatedAt);
        }
    }

    function test_liveUniswapDeployments() public onlyFork {
        assertEq(INonfungiblePositionManager(NPM).factory(), FACTORY);
        assertEq(IUniswapV3Factory(FACTORY).feeAmountTickSpacing(100), 1);
        assertEq(IUniswapV3Factory(FACTORY).feeAmountTickSpacing(500), 10);
        assertEq(IUniswapV3Factory(FACTORY).feeAmountTickSpacing(3000), 60);
        assertEq(IUniswapV3Factory(FACTORY).feeAmountTickSpacing(10000), 200);
    }

    function test_vaultOnFork_liveReferencePrices() public onlyFork {
        CreditVault vault = _deployVault();
        for (uint256 i; i < 4; ++i) {
            (uint256 p, uint256 t,) = vault.referencePrice(CreditVault.Sku(i));
            assertGt(p, 0);
            assertGt(t, 0);
            assertGt(vault.backingPerCredit(CreditVault.Sku(i)), 0);
        }
    }

    function test_seedPolSwapQuote_usdgToken0() public onlyFork {
        _runPolFlow(false);
    }

    function test_seedPolSwapQuote_creditToken0() public onlyFork {
        _runPolFlow(true);
    }

    /// Regression on live Uniswap v3: a pool front-run-initialized at an absurd price with no liquidity is moved
    /// to the backing price by `seedPol` at zero cost, in both token orders.
    function test_seedPol_realignsFrontRunPool_usdgToken0() public onlyFork {
        _runRealign(false);
    }

    function test_seedPol_realignsFrontRunPool_creditToken0() public onlyFork {
        _runRealign(true);
    }

    function _runRealign(bool wantCreditToken0) internal {
        _setNonceForOrder(wantCreditToken0);
        CreditVault vault = _deployVault();
        CreditVault.Sku sku = CreditVault.Sku.LUMA;
        ComputeCredit c = vault.credit(sku);

        // Attacker creates and initializes the pool at price 1 (raw), far from backing.
        address p = IUniswapV3Factory(FACTORY).createPool(address(c), USDG, 500);
        IUniswapV3Pool(p).initialize(uint160(1) << 96);

        vm.prank(owner);
        vault.setFeeBps(200);
        vm.prank(owner);
        vault.setPoolConfig(sku, 500, -887270, 887270, 10e6);
        deal(USDG, alice, 2_000e6);
        vm.startPrank(alice);
        IERC20(USDG).approve(address(vault), type(uint256).max);
        vault.mint(sku, 2_000e6, 0, alice);
        vm.stopPrank();

        uint256 usdgBefore = IERC20(USDG).balanceOf(address(vault));
        uint256 accrued = vault.polAccrued(sku);
        uint256 tokenId = vault.seedPol(sku);
        assertGt(tokenId, 0);
        assertGt(IUniswapV3Pool(p).liquidity(), 0);
        // Only the seeded USDG left the vault: the realignment itself cost nothing.
        assertLe(usdgBefore - IERC20(USDG).balanceOf(address(vault)), accrued);
        assertLe(_tracked(vault), IERC20(USDG).balanceOf(address(vault)));

        // Pool now prices the credit near backing: a small sell returns about the gross backing.
        uint256 creditIn = c.balanceOf(alice) / 10_000;
        (uint256 quoted,,,) = IQuoterV2(QUOTER).quoteExactInputSingle(
            IQuoterV2.QuoteExactInputSingleParams({
                tokenIn: address(c),
                tokenOut: USDG,
                amountIn: creditIn,
                fee: 500,
                sqrtPriceLimitX96: 0
            })
        );
        (uint256 out, uint256 fee) = vault.previewRedeem(sku, creditIn);
        assertApproxEqRel(quoted, out + fee, 0.02e18);
    }

    // ------------------------------------------------------------------

    function _runPolFlow(bool wantCreditToken0) internal {
        _setNonceForOrder(wantCreditToken0);
        CreditVault vault = _deployVault();
        CreditVault.Sku sku = CreditVault.Sku.AION;
        ComputeCredit c = vault.credit(sku);
        assertEq(address(c) < USDG, wantCreditToken0, "token order");

        vm.prank(owner);
        vault.setFeeBps(200);
        vm.prank(owner);
        vault.setPoolConfig(sku, 500, -887270, 887270, 10e6);

        uint256 amount = 2_000e6;
        deal(USDG, alice, amount * 2);
        vm.startPrank(alice);
        IERC20(USDG).approve(address(vault), type(uint256).max);
        uint256 shares = vault.mint(sku, amount, 0, alice);
        vm.stopPrank();
        assertGt(shares, 0);

        uint256 backing = vault.backingPerCredit(sku);
        uint256 tokenId = vault.seedPol(sku);
        assertGt(tokenId, 0);
        assertEq(INonfungiblePositionManager(NPM).ownerOf(tokenId), address(vault));
        (address poolAddr,,,,, uint256 deployed) = vault.pool(sku);
        assertEq(poolAddr, IUniswapV3Factory(FACTORY).getPool(address(c), USDG, 500));
        assertGt(IUniswapV3Pool(poolAddr).liquidity(), 0);
        assertGt(deployed, 0);
        assertLe(_tracked(vault), IERC20(USDG).balanceOf(address(vault)));
        assertApproxEqRel(vault.backingPerCredit(sku), backing, 1e12);

        // Quote and swap USDG -> credit.
        uint256 usdgIn = 1e4; // 0.01 USDG: negligible impact on the small POL pool
        (uint256 quoted,,,) = IQuoterV2(QUOTER).quoteExactInputSingle(
            IQuoterV2.QuoteExactInputSingleParams({
                tokenIn: USDG,
                tokenOut: address(c),
                amountIn: usdgIn,
                fee: 500,
                sqrtPriceLimitX96: 0
            })
        );
        assertGt(quoted, 0);
        vm.startPrank(alice);
        IERC20(USDG).approve(ROUTER, usdgIn);
        uint256 got = ISwapRouter02(ROUTER).exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: USDG,
                tokenOut: address(c),
                fee: 500,
                recipient: alice,
                amountIn: usdgIn,
                amountOutMinimum: quoted,
                sqrtPriceLimitX96: 0
            })
        );
        assertEq(got, quoted);

        // Quote and swap credit -> USDG.
        uint256 creditIn = shares / 10_000; // small vs. the ~40 USDG POL position
        vm.stopPrank();
        (uint256 quotedBack,,,) = IQuoterV2(QUOTER).quoteExactInputSingle(
            IQuoterV2.QuoteExactInputSingleParams({
                tokenIn: address(c),
                tokenOut: USDG,
                amountIn: creditIn,
                fee: 500,
                sqrtPriceLimitX96: 0
            })
        );
        vm.startPrank(alice);
        c.approve(ROUTER, creditIn);
        uint256 gotBack = ISwapRouter02(ROUTER).exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: address(c),
                tokenOut: USDG,
                fee: 500,
                recipient: alice,
                amountIn: creditIn,
                amountOutMinimum: quotedBack,
                sqrtPriceLimitX96: 0
            })
        );
        vm.stopPrank();
        assertEq(gotBack, quotedBack);

        // Pool price tracks the vault backing.
        (uint256 vaultOut, uint256 vaultFee) = vault.previewRedeem(sku, creditIn);
        assertApproxEqRel(gotBack, vaultOut + vaultFee, 0.02e18); // gross backing vs pool, 0.05% pool fee + impact

        // Fees can be collected permissionlessly; redemptions still work.
        vault.collectPolFees(sku);
        uint256 bal = c.balanceOf(alice);
        vm.prank(alice);
        vault.redeemToVendor(sku, bal, 0, TEXEL_CREDITS, bytes32("fork"));
        assertLe(_tracked(vault), IERC20(USDG).balanceOf(address(vault)));
    }

    function _deployVault() internal returns (CreditVault vault) {
        vault = new CreditVault(USDG, FLOPX, FACTORY, NPM, owner);
        vm.startPrank(owner);
        vault.setFlopxId(CreditVault.Sku.AION, bytes32("H100_SXM"));
        vault.setFlopxId(CreditVault.Sku.KYRO, bytes32("H200"));
        vault.setFlopxId(CreditVault.Sku.ORBI, bytes32("A100_SXM"));
        vault.setFlopxId(CreditVault.Sku.LUMA, bytes32("L40S"));
        vault.setFallbackRate(CreditVault.Sku.AION, 3_750_000);
        vault.setFallbackRate(CreditVault.Sku.KYRO, 5_006_000);
        vault.setFallbackRate(CreditVault.Sku.ORBI, 1_490_000);
        vault.setFallbackRate(CreditVault.Sku.LUMA, 1_150_000);
        vault.setVendor(TEXEL_CREDITS, true, "Texel");
        vm.stopPrank();
    }

    /// @dev Picks a deployer nonce so the AION credit (the vault's first CREATE) lands on the wanted side of USDG.
    function _setNonceForOrder(bool wantCreditToken0) internal {
        uint64 n = vm.getNonce(address(this));
        for (uint256 i; i < 256; ++i) {
            address v = vm.computeCreateAddress(address(this), n + i);
            address aion = vm.computeCreateAddress(v, 1);
            if ((aion < USDG) == wantCreditToken0) {
                vm.setNonce(address(this), uint64(n + i));
                return;
            }
        }
        revert("no nonce found");
    }

    function _tracked(CreditVault vault) internal view returns (uint256 total) {
        for (uint256 i; i < 4; ++i) {
            total += vault.reserve(CreditVault.Sku(i)) + vault.polAccrued(CreditVault.Sku(i));
        }
    }
}
