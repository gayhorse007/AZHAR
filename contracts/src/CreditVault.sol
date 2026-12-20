// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

import {ComputeCredit} from "./ComputeCredit.sol";
import {IFlopxOracle} from "./interfaces/IFlopxOracle.sol";
import {IUniswapV3Factory, IUniswapV3Pool, INonfungiblePositionManager} from "./interfaces/IUniswapV3.sol";

/// @title CreditVault
/// @notice Issues four GPU-specific compute credits (AION/H100, KYRO/H200, ORBI/A100, LUMA/L40S) backed by
///         per-SKU USDG reserves. Each credit is a pro-rata claim on its SKU's reserve:
///         redeeming `shares` pays `shares * reserve / supply` USDG minus the fee. GPU price moves change how
///         many GPU-hours a credit buys, never the vault's solvency.
/// @dev The vault never pays GPU vendors. Redemption USDG always goes to the caller's wallet (or `to`), and the
///      caller's wallet pays Texel or LATENS itself, because those vendors credit the wallet that pays.
///      All rounding favors the vault (and therefore remaining holders).
contract CreditVault is Ownable2Step, ReentrancyGuard, Pausable, IERC721Receiver {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    enum Sku {
        AION,
        KYRO,
        ORBI,
        LUMA
    }

    struct PoolConfig {
        address pool;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 threshold;
        uint256 deployed;
    }

    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------

    uint256 public constant SKU_COUNT = 4;
    uint16 public constant MAX_FEE_BPS = 200;
    uint16 public constant MAX_POOL_DEVIATION_BPS = 1_000;
    uint256 public constant MAX_ORACLE_AGE_CAP = 7 days;
    uint256 public constant VIRTUAL_SHARES = 1e3;
    uint256 public constant VIRTUAL_ASSETS = 1;
    uint256 public constant DEAD_SHARES = 1e3;
    address public constant DEAD = address(0xdEaD);

    int24 internal constant MIN_TICK = -887272;
    int24 internal constant MAX_TICK = 887272;
    uint160 internal constant MIN_SQRT_RATIO = 4295128739;
    uint160 internal constant MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342;
    uint256 internal constant BPS = 10_000;

    // ---------------------------------------------------------------------
    // Immutables
    // ---------------------------------------------------------------------

    IERC20 public immutable usdg;
    IFlopxOracle public immutable oracle;
    IUniswapV3Factory public immutable uniswapFactory;
    INonfungiblePositionManager public immutable positionManager;

    // ---------------------------------------------------------------------
    // State
    // ---------------------------------------------------------------------

    mapping(Sku => ComputeCredit) public credit;
    mapping(Sku => uint256) public reserve;
    mapping(Sku => uint256) public polAccrued;
    mapping(Sku => bytes32) public flopxId;
    mapping(Sku => uint256) public fallbackRate;
    mapping(Sku => uint256) public bootstrapPrice;
    mapping(Sku => PoolConfig) public pool;
    mapping(Sku => uint256) public polTokenId;

    uint16 public feeBps = 25;
    uint16 public maxPoolDeviationBps = 100;
    uint256 public maxOracleAge = 2 hours;

    mapping(address => bool) public isVendor;
    mapping(address => string) public vendorName;

    /// @dev Pool allowed to call `uniswapV3SwapCallback`, set only during an empty-pool realignment.
    address private _realigningPool;

    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    error ZeroAddress();
    error ZeroAmount();
    error FeeTooHigh();
    error InvalidOracleAge();
    error InvalidDeviation();
    error NoBootstrapPrice();
    error InsufficientFirstMint();
    error SlippageExceeded();
    error InsufficientShares();
    error NotVendor();
    error TransferAmountMismatch();
    error BelowThreshold();
    error PolAlreadySeeded();
    error InvalidTicks();
    error InvalidFeeTier();
    error NoSupply();
    error PoolPriceDeviation();
    error PriceOutOfRange();
    error UnexpectedPool();
    error PoolNotEmpty();
    error RenounceDisabled();

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    event Minted(
        address indexed payer, address indexed to, Sku indexed sku, uint256 usdgIn, uint256 fee, uint256 shares
    );
    event Redeemed(
        address indexed user, address indexed to, Sku indexed sku, uint256 shares, uint256 fee, uint256 usdgOut
    );
    event RedeemedToVendor(
        address indexed user, Sku indexed sku, address indexed vendor, uint256 shares, uint256 usdgOut, bytes32 orderRef
    );
    event BootstrapPriceUpdated(Sku indexed sku, uint256 price, uint256 updatedAt);
    event PolSeeded(
        Sku indexed sku, uint256 indexed tokenId, uint256 usdgUsed, uint256 creditsUsed, uint256 returnedToAccrued
    );
    event PolFeesCollected(Sku indexed sku, uint256 usdgFees, uint256 creditsBurned);
    event PoolCreated(Sku indexed sku, address pool, uint160 sqrtPriceX96);
    event PoolRealigned(Sku indexed sku, address pool, uint160 fromSqrtPriceX96, uint160 toSqrtPriceX96);
    event FeeBpsSet(uint16 feeBps);
    event MaxOracleAgeSet(uint256 maxOracleAge);
    event MaxPoolDeviationSet(uint16 bps);
    event FallbackRateSet(Sku indexed sku, uint256 rate);
    event FlopxIdSet(Sku indexed sku, bytes32 id);
    event VendorSet(address indexed vendor, bool allowed, string name);
    event PoolConfigSet(Sku indexed sku, uint24 fee, int24 tickLower, int24 tickUpper, uint256 threshold);

    // ---------------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------------

    /// @param usdg_ USDG token (6 decimals).
    /// @param oracle_ FLOPX oracle v1.
    /// @param factory_ Uniswap v3 factory.
    /// @param positionManager_ Uniswap v3 NonfungiblePositionManager.
    /// @param owner_ Initial owner (intended to be a multisig).
    constructor(address usdg_, address oracle_, address factory_, address positionManager_, address owner_)
        Ownable(owner_)
    {
        if (usdg_ == address(0) || oracle_ == address(0) || factory_ == address(0) || positionManager_ == address(0))
        {
            revert ZeroAddress();
        }
        usdg = IERC20(usdg_);
        oracle = IFlopxOracle(oracle_);
        uniswapFactory = IUniswapV3Factory(factory_);
        positionManager = INonfungiblePositionManager(positionManager_);

        credit[Sku.AION] = new ComputeCredit("AION H100 Compute Credit", "AION", address(this));
        credit[Sku.KYRO] = new ComputeCredit("KYRO H200 Compute Credit", "KYRO", address(this));
        credit[Sku.ORBI] = new ComputeCredit("ORBI A100 Compute Credit", "ORBI", address(this));
        credit[Sku.LUMA] = new ComputeCredit("LUMA L40S Compute Credit", "LUMA", address(this));

        // Default pool settings: 0.05% fee tier, full-range ticks for tick spacing 10, 100 USDG threshold.
        for (uint256 i; i < SKU_COUNT; ++i) {
            pool[Sku(i)] = PoolConfig({
                pool: address(0),
                fee: 500,
                tickLower: -887270,
                tickUpper: 887270,
                threshold: 100e6,
                deployed: 0
            });
        }
    }

    // ---------------------------------------------------------------------
    // User functions
    // ---------------------------------------------------------------------

    /// @notice Mint credits of `sku` by depositing `usdgIn` USDG.
    function mint(Sku sku, uint256 usdgIn, uint256 minSharesOut, address to)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 shares)
    {
        if (usdgIn == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();

        ComputeCredit c = credit[sku];
        uint256 supply = c.totalSupply();

        uint256 fee = _feeOn(usdgIn);
        uint256 net = usdgIn - fee;

        bool firstMint = supply == 0;
        if (supply <= DEAD_SHARES) {
            (uint256 price, bool fromOracle, uint256 updatedAt) = _bootstrapPrice(sku);
            if (price == 0) revert NoBootstrapPrice();
            if (fromOracle && price != bootstrapPrice[sku]) {
                bootstrapPrice[sku] = price;
                emit BootstrapPriceUpdated(sku, price, updatedAt);
            }
            shares = Math.mulDiv(net, 1e18, price);
        } else {
            shares = Math.mulDiv(net, supply + VIRTUAL_SHARES, reserve[sku] + VIRTUAL_ASSETS);
        }

        uint256 userShares = shares;
        if (firstMint) {
            if (shares <= DEAD_SHARES) revert InsufficientFirstMint();
            userShares = shares - DEAD_SHARES;
        }
        if (userShares == 0) revert ZeroAmount();
        if (userShares < minSharesOut) revert SlippageExceeded();

        _pullUsdg(usdgIn);

        reserve[sku] += net;
        polAccrued[sku] += fee;

        if (firstMint) c.mint(DEAD, DEAD_SHARES);
        c.mint(to, userShares);

        emit Minted(msg.sender, to, sku, usdgIn, fee, userShares);
        shares = userShares;
    }

    /// @notice Burn `shares` credits of `sku` and receive the pro-rata USDG backing minus the fee.
    /// @dev Never blocked by pause or by the oracle.
    function redeemUsdg(Sku sku, uint256 shares, uint256 minUsdgOut, address to)
        external
        nonReentrant
        returns (uint256 out)
    {
        if (to == address(0)) revert ZeroAddress();
        uint256 fee;
        (out, fee) = _redeem(sku, shares, minUsdgOut, to);
        emit Redeemed(msg.sender, to, sku, shares, fee, out);
    }

    /// @notice Redeem credits to fund a GPU rental with an allowlisted vendor.
    /// @dev `vendor` is an onchain accounting label only. The USDG is always paid to `msg.sender`, never to the
    ///      vendor: Texel Credits and x402 rentals credit the wallet that pays, so the caller's wallet must make
    ///      the vendor payment itself (x402 to Texel, or a USDG transfer/escrow lock for LATENS).
    ///      Never blocked by pause or by the oracle.
    function redeemToVendor(Sku sku, uint256 shares, uint256 minUsdgOut, address vendor, bytes32 orderRef)
        external
        nonReentrant
        returns (uint256 out)
    {
        if (!isVendor[vendor]) revert NotVendor();
        (out,) = _redeem(sku, shares, minUsdgOut, msg.sender);
        emit RedeemedToVendor(msg.sender, sku, vendor, shares, out, orderRef);
    }

    /// @notice Permissionlessly move accrued fees for `sku` into a vault-owned Uniswap v3 position.
    /// @dev Half of the accrued USDG becomes reserve backing for newly minted vault-held credits (fee-free, at the
    ///      current backing ratio); the other half is paired with those credits as liquidity. The position NFT is
    ///      owned by this contract forever; there is no withdrawal path.
    function seedPol(Sku sku) external whenNotPaused nonReentrant returns (uint256 tokenId) {
        PoolConfig storage cfg = pool[sku];
        uint256 amount = polAccrued[sku];
        if (amount == 0 || amount < cfg.threshold) revert BelowThreshold();

        ComputeCredit c = credit[sku];
        if (c.totalSupply() == 0) revert NoSupply();

        polAccrued[sku] = 0;
        uint256 half = amount / 2;
        uint256 rest = amount - half;

        uint256 shares = _sharesAtRatio(sku, half);
        if (shares == 0) revert ZeroAmount();
        reserve[sku] += half;
        c.mint(address(this), shares);

        (, bool creditIsToken0) = _ensurePool(sku, cfg);

        uint256 usedCredit;
        uint256 usedUsdg;
        (tokenId, usedCredit, usedUsdg) = _addLiquidity(sku, cfg, c, creditIsToken0, shares, rest);
        _settlePol(sku, c, tokenId, shares, rest, usedCredit, usedUsdg);
    }

    /// @notice Permissionlessly collect trading fees from the vault's POL position for `sku`.
    /// @dev USDG fees are added to `polAccrued`. Credit fees are burned and their USDG backing stays in the
    ///      reserve, accruing to all holders.
    function collectPolFees(Sku sku) external nonReentrant returns (uint256 usdgFees, uint256 creditFees) {
        uint256 tokenId = polTokenId[sku];
        if (tokenId == 0) revert NoSupply();
        ComputeCredit c = credit[sku];

        uint256 usdgBefore = usdg.balanceOf(address(this));
        uint256 creditBefore = c.balanceOf(address(this));
        positionManager.collect(
            INonfungiblePositionManager.CollectParams({
                tokenId: tokenId,
                recipient: address(this),
                amount0Max: type(uint128).max,
                amount1Max: type(uint128).max
            })
        );
        usdgFees = usdg.balanceOf(address(this)) - usdgBefore;
        creditFees = c.balanceOf(address(this)) - creditBefore;

        polAccrued[sku] += usdgFees;
        if (creditFees > 0) c.burn(address(this), creditFees);

        emit PolFeesCollected(sku, usdgFees, creditFees);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /// @notice Credits received for depositing `usdgIn` (after the fee and, on first mint, dead shares).
    function previewMint(Sku sku, uint256 usdgIn) public view returns (uint256 shares, uint256 fee) {
        fee = _feeOn(usdgIn);
        uint256 net = usdgIn - fee;
        uint256 supply = credit[sku].totalSupply();
        if (supply <= DEAD_SHARES) {
            (uint256 price,,) = _bootstrapPrice(sku);
            if (price == 0) return (0, fee);
            shares = Math.mulDiv(net, 1e18, price);
            if (supply == 0) shares = shares > DEAD_SHARES ? shares - DEAD_SHARES : 0;
        } else {
            shares = Math.mulDiv(net, supply + VIRTUAL_SHARES, reserve[sku] + VIRTUAL_ASSETS);
        }
    }

    /// @notice USDG received for redeeming `shares` (after the fee).
    function previewRedeem(Sku sku, uint256 shares) public view returns (uint256 out, uint256 fee) {
        uint256 gross = _backingOf(sku, shares);
        fee = _feeOn(gross);
        out = gross - fee;
    }

    /// @notice USDG backing (6 decimals) per whole credit (1e18 units), before fees.
    /// @dev While supply is zero (or only dead shares) this returns the bootstrap price new mints would use.
    function backingPerCredit(Sku sku) public view returns (uint256) {
        uint256 supply = credit[sku].totalSupply();
        if (supply <= DEAD_SHARES) {
            (uint256 price,,) = _bootstrapPrice(sku);
            return price;
        }
        return Math.mulDiv(reserve[sku] + VIRTUAL_ASSETS, 1e18, supply + VIRTUAL_SHARES);
    }

    /// @notice FLOPX reference price (USD per GPU-hour, 6 decimals) for `sku`.
    /// @return price 0 if the oracle call fails.
    /// @return updatedAt Oracle index run time.
    /// @return fresh True if the reading is within `maxOracleAge`.
    function referencePrice(Sku sku) public view returns (uint256 price, uint256 updatedAt, bool fresh) {
        bool ok;
        (ok, price, updatedAt) = _readOracle(flopxId[sku]);
        if (!ok) return (0, 0, false);
        fresh = _isFresh(updatedAt);
    }

    /// @notice GPU-hours (18 decimals) one whole credit buys at the FLOPX reference price. 0 if no price.
    function impliedHours(Sku sku) external view returns (uint256) {
        (uint256 price,,) = referencePrice(sku);
        if (price == 0) return 0;
        return Math.mulDiv(backingPerCredit(sku), 1e18, price);
    }

    /// @notice Sum of all tracked USDG (reserves plus accrued POL fees).
    function totalTracked() external view returns (uint256 total) {
        for (uint256 i; i < SKU_COUNT; ++i) {
            total += reserve[Sku(i)] + polAccrued[Sku(i)];
        }
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = newFeeBps;
        emit FeeBpsSet(newFeeBps);
    }

    function setMaxOracleAge(uint256 newMaxAge) external onlyOwner {
        if (newMaxAge == 0 || newMaxAge > MAX_ORACLE_AGE_CAP) revert InvalidOracleAge();
        maxOracleAge = newMaxAge;
        emit MaxOracleAgeSet(newMaxAge);
    }

    function setMaxPoolDeviationBps(uint16 bps) external onlyOwner {
        if (bps == 0 || bps > MAX_POOL_DEVIATION_BPS) revert InvalidDeviation();
        maxPoolDeviationBps = bps;
        emit MaxPoolDeviationSet(bps);
    }

    function setFallbackRate(Sku sku, uint256 rate) external onlyOwner {
        fallbackRate[sku] = rate;
        emit FallbackRateSet(sku, rate);
    }

    function setFlopxId(Sku sku, bytes32 id) external onlyOwner {
        flopxId[sku] = id;
        emit FlopxIdSet(sku, id);
    }

    /// @notice Allowlist or remove a vendor label used by `redeemToVendor`.
    function setVendor(address vendor, bool allowed, string calldata name) external onlyOwner {
        if (vendor == address(0)) revert ZeroAddress();
        isVendor[vendor] = allowed;
        vendorName[vendor] = allowed ? name : "";
        emit VendorSet(vendor, allowed, name);
    }

    /// @notice Configure the Uniswap v3 POL pool for `sku`. Only before the first POL seed for that SKU.
    function setPoolConfig(Sku sku, uint24 fee, int24 tickLower, int24 tickUpper, uint256 threshold)
        external
        onlyOwner
    {
        if (polTokenId[sku] != 0) revert PolAlreadySeeded();
        int24 spacing = uniswapFactory.feeAmountTickSpacing(fee);
        if (spacing <= 0) revert InvalidFeeTier();
        if (
            tickLower >= tickUpper || tickLower < MIN_TICK || tickUpper > MAX_TICK || tickLower % spacing != 0
                || tickUpper % spacing != 0
        ) revert InvalidTicks();

        PoolConfig storage cfg = pool[sku];
        if (cfg.fee != fee) cfg.pool = address(0);
        cfg.fee = fee;
        cfg.tickLower = tickLower;
        cfg.tickUpper = tickUpper;
        cfg.threshold = threshold;
        emit PoolConfigSet(sku, fee, tickLower, tickUpper, threshold);
    }

    /// @notice Disabled. Renouncing would freeze fee, oracle and vendor settings (and a pause) forever; hand
    ///         ownership to a new owner with the two-step transfer instead.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @notice Pause new mints and POL seeding. Redemptions and transfers are never paused.
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ---------------------------------------------------------------------
    // ERC721 receiver (Uniswap v3 position NFTs)
    // ---------------------------------------------------------------------

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    // ---------------------------------------------------------------------
    // Internal: core math
    // ---------------------------------------------------------------------

    function _feeOn(uint256 amount) internal view returns (uint256) {
        return Math.mulDiv(amount, feeBps, BPS, Math.Rounding.Ceil);
    }

    /// @dev Gross USDG backing of `shares` at the current ratio, rounded down.
    function _backingOf(Sku sku, uint256 shares) internal view returns (uint256) {
        uint256 supply = credit[sku].totalSupply();
        return Math.mulDiv(shares, reserve[sku] + VIRTUAL_ASSETS, supply + VIRTUAL_SHARES);
    }

    /// @dev Fee-free shares for `usdgAmount` at the current ratio (bootstrap price if only dead shares exist).
    function _sharesAtRatio(Sku sku, uint256 usdgAmount) internal view returns (uint256) {
        uint256 supply = credit[sku].totalSupply();
        if (supply <= DEAD_SHARES) {
            uint256 price = bootstrapPrice[sku] != 0 ? bootstrapPrice[sku] : fallbackRate[sku];
            if (price == 0) revert NoBootstrapPrice();
            return Math.mulDiv(usdgAmount, 1e18, price);
        }
        return Math.mulDiv(usdgAmount, supply + VIRTUAL_SHARES, reserve[sku] + VIRTUAL_ASSETS);
    }

    function _redeem(Sku sku, uint256 shares, uint256 minUsdgOut, address to)
        internal
        returns (uint256 out, uint256 fee)
    {
        if (shares == 0) revert ZeroAmount();
        ComputeCredit c = credit[sku];
        if (c.balanceOf(msg.sender) < shares) revert InsufficientShares();

        uint256 gross = _backingOf(sku, shares);
        fee = _feeOn(gross);
        out = gross - fee;
        if (out < minUsdgOut) revert SlippageExceeded();

        reserve[sku] -= gross;
        polAccrued[sku] += fee;
        c.burn(msg.sender, shares);

        if (out > 0) usdg.safeTransfer(to, out);
    }

    function _pullUsdg(uint256 amount) internal {
        uint256 before = usdg.balanceOf(address(this));
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        if (usdg.balanceOf(address(this)) - before != amount) revert TransferAmountMismatch();
    }

    // ---------------------------------------------------------------------
    // Internal: oracle
    // ---------------------------------------------------------------------

    /// @dev Never reverts. A failing, non-contract or malformed oracle returns ok=false.
    function _readOracle(bytes32 id) internal view returns (bool ok, uint256 price, uint256 updatedAt) {
        if (id == bytes32(0) || address(oracle).code.length == 0) return (false, 0, 0);
        (bool success, bytes memory data) =
            address(oracle).staticcall(abi.encodeCall(IFlopxOracle.getPrice, (id)));
        if (!success || data.length < 64) return (false, 0, 0);
        (uint256 p, uint256 t) = abi.decode(data, (uint256, uint256));
        if (p == 0 || p > type(uint64).max || t > type(uint32).max) return (false, 0, 0);
        return (true, p, t);
    }

    function _isFresh(uint256 updatedAt) internal view returns (bool) {
        if (updatedAt >= block.timestamp) return true;
        return block.timestamp - updatedAt <= maxOracleAge;
    }

    /// @dev Bootstrap price for a SKU with no circulating supply: fresh oracle, else last stored, else fallback.
    function _bootstrapPrice(Sku sku) internal view returns (uint256 price, bool fromOracle, uint256 updatedAt) {
        (bool ok, uint256 p, uint256 t) = _readOracle(flopxId[sku]);
        if (ok && _isFresh(t)) return (p, true, t);
        if (bootstrapPrice[sku] != 0) return (bootstrapPrice[sku], false, 0);
        return (fallbackRate[sku], false, 0);
    }

    // ---------------------------------------------------------------------
    // Internal: Uniswap v3 POL
    // ---------------------------------------------------------------------

    /// @dev sqrtPriceX96 of the pool price implied by the current backing ratio.
    ///      Raw price (token1 per token0) is reserve/supply when the credit is token0, supply/reserve otherwise.
    function _targetSqrtPriceX96(Sku sku, bool creditIsToken0) internal view returns (uint160) {
        uint256 r = reserve[sku] + VIRTUAL_ASSETS;
        uint256 s = credit[sku].totalSupply() + VIRTUAL_SHARES;
        uint256 ratioX192 = creditIsToken0 ? Math.mulDiv(r, 1 << 192, s) : Math.mulDiv(s, 1 << 192, r);
        uint256 sqrtP = Math.sqrt(ratioX192);
        if (sqrtP < MIN_SQRT_RATIO || sqrtP >= MAX_SQRT_RATIO) revert PriceOutOfRange();
        return uint160(sqrtP);
    }

    function _ensurePool(Sku sku, PoolConfig storage cfg) internal returns (address poolAddr, bool creditIsToken0) {
        address creditAddr = address(credit[sku]);
        creditIsToken0 = creditAddr < address(usdg);

        poolAddr = uniswapFactory.getPool(creditAddr, address(usdg), cfg.fee);
        if (poolAddr == address(0)) {
            poolAddr = uniswapFactory.createPool(creditAddr, address(usdg), cfg.fee);
        }
        if (cfg.pool == address(0)) cfg.pool = poolAddr;
        else if (cfg.pool != poolAddr) revert UnexpectedPool();

        uint160 target = _targetSqrtPriceX96(sku, creditIsToken0);
        (uint160 current,,,,,,) = IUniswapV3Pool(poolAddr).slot0();
        if (current == 0) {
            IUniswapV3Pool(poolAddr).initialize(target);
            emit PoolCreated(sku, poolAddr, target);
            return (poolAddr, creditIsToken0);
        }
        if (_deviates(current, target)) {
            // An initialized pool with no in-range liquidity cannot be arbitraged through a router, so a pool
            // initialized at a wrong price (front-run, or a stale bootstrap price) would block seeding forever.
            // Move such a pool to the backing price with a swap that must cost nothing (see the swap callback).
            if (IUniswapV3Pool(poolAddr).liquidity() == 0) {
                _realignEmptyPool(sku, poolAddr, current, target);
                (current,,,,,,) = IUniswapV3Pool(poolAddr).slot0();
            }
            // Protects permissionless seeding against a manipulated pool price.
            if (_deviates(current, target)) revert PoolPriceDeviation();
        }
    }

    /// @dev True if `current` is more than `maxPoolDeviationBps` (in price terms) from `target`.
    ///      A price deviation of d bps is roughly d/2 bps in sqrt price.
    function _deviates(uint160 current, uint160 target) internal view returns (bool) {
        uint256 diff = current > target ? current - target : target - current;
        return diff * 2 * BPS > uint256(target) * maxPoolDeviationBps;
    }

    function _realignEmptyPool(Sku sku, address poolAddr, uint160 current, uint160 target) internal {
        _realigningPool = poolAddr;
        // zeroForOne lowers the price. amountSpecified = 1 (exact input of 1 wei): with no liquidity nothing is
        // consumed and the price moves straight to the limit.
        IUniswapV3Pool(poolAddr).swap(address(this), target < current, 1, target, "");
        _realigningPool = address(0);
        emit PoolRealigned(sku, poolAddr, current, target);
    }

    /// @notice Uniswap v3 swap callback, used only by the empty-pool realignment. It never pays anything: if the
    ///         swap would cost the vault any tokens (because liquidity exists), the whole call reverts.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external view {
        if (msg.sender != _realigningPool || _realigningPool == address(0)) revert UnexpectedPool();
        if (amount0Delta > 0 || amount1Delta > 0) revert PoolNotEmpty();
    }

    /// @dev Returns unused USDG to the accumulator, burns unused vault credits and moves their backing back to the
    ///      accumulator (floor rounding: any dust stays with holders), and records the deployed amount.
    function _settlePol(
        Sku sku,
        ComputeCredit c,
        uint256 tokenId,
        uint256 shares,
        uint256 usdgOffered,
        uint256 usedCredit,
        uint256 usedUsdg
    ) internal {
        uint256 returned = usdgOffered - usedUsdg;
        uint256 unusedShares = shares - usedCredit;
        if (unusedShares > 0) {
            uint256 backing = _backingOf(sku, unusedShares);
            c.burn(address(this), unusedShares);
            reserve[sku] -= backing;
            returned += backing;
        }
        polAccrued[sku] += returned;
        pool[sku].deployed += usedUsdg + _backingOf(sku, usedCredit);
        emit PolSeeded(sku, tokenId, usedUsdg, usedCredit, returned);
    }

    function _addLiquidity(
        Sku sku,
        PoolConfig storage cfg,
        ComputeCredit c,
        bool creditIsToken0,
        uint256 creditAmount,
        uint256 usdgAmount
    ) internal returns (uint256 tokenId, uint256 usedCredit, uint256 usedUsdg) {
        IERC20(address(c)).forceApprove(address(positionManager), creditAmount);
        usdg.forceApprove(address(positionManager), usdgAmount);

        (uint256 a0, uint256 a1) = creditIsToken0 ? (creditAmount, usdgAmount) : (usdgAmount, creditAmount);
        uint256 used0;
        uint256 used1;

        tokenId = polTokenId[sku];
        if (tokenId == 0) {
            (address t0, address t1) =
                creditIsToken0 ? (address(c), address(usdg)) : (address(usdg), address(c));
            (tokenId,, used0, used1) = positionManager.mint(
                INonfungiblePositionManager.MintParams({
                    token0: t0,
                    token1: t1,
                    fee: cfg.fee,
                    tickLower: cfg.tickLower,
                    tickUpper: cfg.tickUpper,
                    amount0Desired: a0,
                    amount1Desired: a1,
                    amount0Min: 0,
                    amount1Min: 0,
                    recipient: address(this),
                    deadline: block.timestamp
                })
            );
            polTokenId[sku] = tokenId;
        } else {
            (, used0, used1) = positionManager.increaseLiquidity(
                INonfungiblePositionManager.IncreaseLiquidityParams({
                    tokenId: tokenId,
                    amount0Desired: a0,
                    amount1Desired: a1,
                    amount0Min: 0,
                    amount1Min: 0,
                    deadline: block.timestamp
                })
            );
        }

        IERC20(address(c)).forceApprove(address(positionManager), 0);
        usdg.forceApprove(address(positionManager), 0);

        (usedCredit, usedUsdg) = creditIsToken0 ? (used0, used1) : (used1, used0);
    }
}
