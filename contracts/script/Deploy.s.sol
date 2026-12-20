// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {CreditVault} from "../src/CreditVault.sol";

/// @notice Deploys CreditVault (which deploys the four ComputeCredit tokens), configures FLOPX ids, fallback
///         rates and vendor labels, starts a 2-step ownership transfer to OWNER and writes deployments/4663.json.
/// @dev forge script script/Deploy.s.sol --rpc-url $RH_RPC_URL --broadcast --private-key $PRIVATE_KEY
contract Deploy is Script {
    function run() external returns (CreditVault vault) {
        address usdg = vm.envAddress("USDG");
        address oracle = vm.envAddress("FLOPX_ORACLE");
        address factory = vm.envAddress("UNISWAP_V3_FACTORY");
        address npm = vm.envAddress("UNISWAP_V3_NPM");
        address texel = vm.envAddress("TEXEL_CREDITS");
        address latens = vm.envAddress("LATENS_ESCROW");
        address finalOwner = vm.envAddress("OWNER");
        require(finalOwner != address(0), "OWNER unset");

        vm.startBroadcast();
        // The broadcasting account (from --private-key, --account or --ledger), not the script contract.
        (, address deployer,) = vm.readCallers();
        vault = new CreditVault(usdg, oracle, factory, npm, deployer);

        vault.setFlopxId(CreditVault.Sku.AION, bytes32("H100_SXM"));
        vault.setFlopxId(CreditVault.Sku.KYRO, bytes32("H200"));
        vault.setFlopxId(CreditVault.Sku.ORBI, bytes32("A100_SXM"));
        vault.setFlopxId(CreditVault.Sku.LUMA, bytes32("L40S"));

        // FLOPX v1 readings on 2026-12-20 13:00 UTC (USD per GPU-hour, 6 decimals). Used only if the oracle is
        // stale or reverting at the first mint of a SKU.
        vault.setFallbackRate(CreditVault.Sku.AION, 3_750_000);
        vault.setFallbackRate(CreditVault.Sku.KYRO, 5_006_000);
        vault.setFallbackRate(CreditVault.Sku.ORBI, 1_490_000);
        vault.setFallbackRate(CreditVault.Sku.LUMA, 1_150_000);

        vault.setVendor(texel, true, "Texel");
        vault.setVendor(latens, true, "LATENS");

        if (finalOwner != deployer) vault.transferOwnership(finalOwner);
        vm.stopBroadcast();

        _write(vault, deployer, finalOwner);
    }

    function _write(CreditVault vault, address deployer, address finalOwner) internal {
        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "blockNumber", block.number);
        vm.serializeAddress(k, "deployer", deployer);
        vm.serializeAddress(k, "pendingOwner", finalOwner);
        vm.serializeAddress(k, "CreditVault", address(vault));
        vm.serializeAddress(k, "AION", address(vault.credit(CreditVault.Sku.AION)));
        vm.serializeAddress(k, "KYRO", address(vault.credit(CreditVault.Sku.KYRO)));
        vm.serializeAddress(k, "ORBI", address(vault.credit(CreditVault.Sku.ORBI)));
        vm.serializeAddress(k, "LUMA", address(vault.credit(CreditVault.Sku.LUMA)));
        vm.serializeAddress(k, "USDG", address(vault.usdg()));
        vm.serializeAddress(k, "FLOPX_ORACLE", address(vault.oracle()));
        vm.serializeAddress(k, "UNISWAP_V3_FACTORY", address(vault.uniswapFactory()));
        string memory json = vm.serializeAddress(k, "UNISWAP_V3_NPM", address(vault.positionManager()));
        // Simulations write a separate, git-ignored file so a dry run never looks like a real deployment.
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        string memory path = string.concat(
            vm.projectRoot(), "/deployments/", vm.toString(block.chainid), live ? ".json" : ".dry-run.json"
        );
        vm.writeJson(json, path);
        console2.log("CreditVault", address(vault));
        console2.log("written", path);
    }
}
