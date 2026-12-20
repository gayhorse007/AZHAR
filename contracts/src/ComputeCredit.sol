// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title ComputeCredit
/// @notice GPU-specific compute credit. Each unit is a pro-rata claim on its SKU's USDG reserve
///         held by the CreditVault. It is not a fixed number of GPU-hours.
/// @dev 18 decimals. Only the vault can mint or burn. No owner, no pause, no upgrades.
contract ComputeCredit is ERC20 {
    /// @notice The CreditVault that controls supply.
    address public immutable vault;

    error NotVault();

    constructor(string memory name_, string memory symbol_, address vault_) ERC20(name_, symbol_) {
        vault = vault_;
    }

    modifier onlyVault() {
        if (msg.sender != vault) revert NotVault();
        _;
    }

    function mint(address to, uint256 amount) external onlyVault {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external onlyVault {
        _burn(from, amount);
    }
}
