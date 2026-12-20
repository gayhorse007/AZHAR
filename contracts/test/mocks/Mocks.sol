// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract MockUSDG is ERC20 {
    constructor() ERC20("Global Dollar", "USDG") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Mirrors FLOPX v1: getPrice(bytes32) returns (uint64, uint32) and reverts for unknown ids.
contract MockFlopxOracle {
    struct Reading {
        uint64 price;
        uint32 updatedAt;
        bool known;
    }

    mapping(bytes32 => Reading) public readings;
    bool public revertAll;
    bool public garbage;

    function set(bytes32 id, uint64 price, uint32 updatedAt) external {
        readings[id] = Reading(price, updatedAt, true);
    }

    function setRevertAll(bool v) external {
        revertAll = v;
    }

    function setGarbage(bool v) external {
        garbage = v;
    }

    function decimals() external pure returns (uint8) {
        return 6;
    }

    function getPrice(bytes32 id) external view returns (uint64, uint32) {
        if (garbage) {
            assembly {
                mstore(0, 1)
                return(0, 16)
            }
        }
        require(!revertAll, "oracle down");
        Reading memory r = readings[id];
        require(r.known, "unknown gpu");
        return (r.price, r.updatedAt);
    }
}

contract MockPool {
    address public immutable token0;
    address public immutable token1;
    uint24 public immutable fee;
    uint160 public sqrtPriceX96;

    constructor(address t0, address t1, uint24 f) {
        token0 = t0;
        token1 = t1;
        fee = f;
    }

    function initialize(uint160 p) external {
        require(sqrtPriceX96 == 0, "AI");
        sqrtPriceX96 = p;
    }

    /// @dev Test hook to simulate a manipulated pool price.
    function setSqrtPrice(uint160 p) external {
        sqrtPriceX96 = p;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (sqrtPriceX96, 0, 0, 0, 0, 0, true);
    }

    uint128 public mockLiquidity;
    bool public oweOnSwap;

    /// @dev Simulates out-of-range liquidity that a swap would cross even though in-range liquidity is zero.
    function setOweOnSwap(bool v) external {
        oweOnSwap = v;
    }

    function setLiquidity(uint128 l) external {
        mockLiquidity = l;
    }

    function liquidity() external view returns (uint128) {
        return mockLiquidity;
    }

    /// @dev Mirrors Uniswap v3 with zero liquidity: the price moves to the limit, nothing is owed, and the
    ///      callback is still invoked. With liquidity set, it reports 1 wei owed of the input token.
    function swap(address, bool zeroForOne, int256 amountSpecified, uint160 limit, bytes calldata data)
        external
        returns (int256 a0, int256 a1)
    {
        require(amountSpecified != 0, "AS");
        require(zeroForOne ? limit < sqrtPriceX96 : limit > sqrtPriceX96, "SPL");
        if (mockLiquidity > 0 || oweOnSwap) {
            (a0, a1) = zeroForOne ? (int256(1), int256(0)) : (int256(0), int256(1));
        }
        sqrtPriceX96 = limit;
        ISwapCallback(msg.sender).uniswapV3SwapCallback(a0, a1, data);
    }
}

interface ISwapCallback {
    function uniswapV3SwapCallback(int256, int256, bytes calldata) external;
}

contract MockFactory {
    mapping(uint24 => int24) public feeAmountTickSpacing;
    mapping(address => mapping(address => mapping(uint24 => address))) public getPool;

    constructor() {
        feeAmountTickSpacing[100] = 1;
        feeAmountTickSpacing[500] = 10;
        feeAmountTickSpacing[3000] = 60;
        feeAmountTickSpacing[10000] = 200;
    }

    function createPool(address a, address b, uint24 fee) external returns (address pool) {
        require(a != b && feeAmountTickSpacing[fee] != 0, "bad");
        require(getPool[a][b][fee] == address(0), "exists");
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        pool = address(new MockPool(t0, t1, fee));
        getPool[a][b][fee] = pool;
        getPool[b][a][fee] = pool;
    }
}

/// @notice Simplified position manager: consumes token amounts in the ratio implied by the pool price and holds
///         them. Fees can be injected with `addFees`.
contract MockPositionManager {
    struct Pos {
        address token0;
        address token1;
        uint24 fee;
        address owner;
        uint128 liquidity;
        uint256 owed0;
        uint256 owed1;
    }

    address public immutable factory;
    uint256 public nextId = 1;
    mapping(uint256 => Pos) public pos;

    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    struct IncreaseLiquidityParams {
        uint256 tokenId;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 deadline;
    }

    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    constructor(address f) {
        factory = f;
    }

    function _consume(address t0, address t1, uint24 fee, uint256 a0, uint256 a1)
        internal
        returns (uint256 u0, uint256 u1)
    {
        address pool = MockFactory(factory).getPool(t0, t1, fee);
        uint160 sp = MockPool(pool).sqrtPriceX96();
        require(sp != 0, "uninit");
        uint256 need1 = Math.mulDiv(Math.mulDiv(a0, sp, 1 << 96), sp, 1 << 96);
        if (need1 <= a1) {
            (u0, u1) = (a0, need1);
        } else {
            u1 = a1;
            u0 = Math.mulDiv(Math.mulDiv(a1, 1 << 96, sp), 1 << 96, sp);
            if (u0 > a0) u0 = a0;
        }
        MockPool(pool).setLiquidity(MockPool(pool).mockLiquidity() + uint128(u0 + u1));
        if (u0 > 0) IERC20(t0).transferFrom(msg.sender, pool, u0);
        if (u1 > 0) IERC20(t1).transferFrom(msg.sender, pool, u1);
    }

    function mint(MintParams calldata p) external payable returns (uint256 id, uint128 liq, uint256 u0, uint256 u1) {
        require(p.token0 < p.token1, "order");
        (u0, u1) = _consume(p.token0, p.token1, p.fee, p.amount0Desired, p.amount1Desired);
        id = nextId++;
        liq = uint128(u0 + u1);
        pos[id] = Pos(p.token0, p.token1, p.fee, p.recipient, liq, 0, 0);
    }

    function increaseLiquidity(IncreaseLiquidityParams calldata p)
        external
        payable
        returns (uint128 liq, uint256 u0, uint256 u1)
    {
        Pos storage q = pos[p.tokenId];
        require(q.owner == msg.sender, "owner");
        (u0, u1) = _consume(q.token0, q.token1, q.fee, p.amount0Desired, p.amount1Desired);
        liq = uint128(u0 + u1);
        q.liquidity += liq;
    }

    /// @dev Test hook: tokens must already be held by this contract.
    function addFees(uint256 id, uint256 f0, uint256 f1) external {
        pos[id].owed0 += f0;
        pos[id].owed1 += f1;
    }

    function collect(CollectParams calldata p) external payable returns (uint256 a0, uint256 a1) {
        Pos storage q = pos[p.tokenId];
        require(q.owner == msg.sender, "owner");
        a0 = q.owed0;
        a1 = q.owed1;
        q.owed0 = 0;
        q.owed1 = 0;
        if (a0 > 0) IERC20(q.token0).transfer(p.recipient, a0);
        if (a1 > 0) IERC20(q.token1).transfer(p.recipient, a1);
    }

    function ownerOf(uint256 id) external view returns (address) {
        return pos[id].owner;
    }
}
