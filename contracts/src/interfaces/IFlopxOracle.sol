// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice FLOPX oracle v1 on Robinhood Chain (0xc2d1cacea37a0bc7f25e3396f69608f52cab50d5).
/// @dev `gpu` is the ASCII id right-padded into bytes32 (e.g. bytes32("H100_SXM")), not a hash.
///      `price` is USD per GPU-hour with 6 decimals. Reverts for unknown ids.
interface IFlopxOracle {
    function getPrice(bytes32 gpu) external view returns (uint64 price, uint32 updatedAt);
    function decimals() external view returns (uint8);
}
