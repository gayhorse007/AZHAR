# Deploys CreditVault (and its four credits) to Robinhood Chain mainnet (4663) and verifies it on Blockscout.
# Signs with a Foundry keystore account; you type its password yourself, nothing is stored in this repo.
#
#   One-time:  cast wallet import deployer --interactive
#   Deploy:    .\scripts\deploy-mainnet.ps1 -Owner 0xYourOwnerAddress
#
# -Owner receives ownership through the two-step transfer and must call acceptOwnership() afterwards.
param(
    [Parameter(Mandatory = $true)][string]$Owner,
    [string]$Account = "deployer",
    [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$env:Path += ";$HOME\.foundry\bin"
$root = Split-Path -Parent $PSScriptRoot

# Verified addresses from .env.example
Get-Content (Join-Path $root ".env.example") | ForEach-Object {
    if ($_ -match '^\s*([A-Z0-9_]+)\s*=\s*(\S+)\s*$') { Set-Item -Path "env:$($Matches[1])" -Value $Matches[2] }
}
if ($Owner -notmatch '^0x[0-9a-fA-F]{40}$') { throw "Owner must be a 0x address" }
$env:OWNER = $Owner
$rpc = if ($env:RH_RPC_URL) { $env:RH_RPC_URL } else { "https://rpc.mainnet.chain.robinhood.com" }

$deployer = cast wallet address --account $Account
$bal = cast balance $deployer --rpc-url $rpc --ether
Write-Host "Deployer $deployer  balance $bal ETH  owner $Owner  chain $(cast chain-id --rpc-url $rpc)"

$forgeArgs = @("script", "script/Deploy.s.sol", "--rpc-url", $rpc, "--account", $Account, "--sender", $deployer)
if (-not $DryRun) {
    $forgeArgs += @("--broadcast", "--verify", "--verifier", "blockscout",
               "--verifier-url", "https://robinhoodchain.blockscout.com/api/")
}
Push-Location (Join-Path $root "contracts")
try { forge @forgeArgs } finally { Pop-Location }
if (-not $DryRun) { Write-Host "Addresses written to contracts/deployments/4663.json" }
