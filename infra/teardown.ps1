# ================================================================
# teardown.ps1 — Remove all Azure resources created by deploy.ps1
# ================================================================
#
# Usage:
#   .\infra\teardown.ps1
#   .\infra\teardown.ps1 -ResourceGroup copilot-spark-rg
# ================================================================

param(
    [string]$ResourceGroup = ""
)

$ErrorActionPreference = "Stop"

# Try loading config from deploy
$ConfigPath = Join-Path $PSScriptRoot ".deploy-config.json"
if (Test-Path $ConfigPath) {
    $config = Get-Content $ConfigPath | ConvertFrom-Json
    if (-not $ResourceGroup) { $ResourceGroup = $config.resourceGroup }
}

if (-not $ResourceGroup) {
    $ResourceGroup = "copilot-spark-rg"
}

Write-Host ""
Write-Host "  * Copilot Spark - Teardown" -ForegroundColor Red
Write-Host "  -------------------------------------------------"
Write-Host "  This will DELETE the resource group: $ResourceGroup" -ForegroundColor Yellow
Write-Host "  All resources inside it will be permanently removed."
Write-Host ""

$confirm = Read-Host "  Type 'yes' to confirm"
if ($confirm -ne "yes") {
    Write-Host "  Cancelled." -ForegroundColor DarkGray
    exit 0
}

Write-Host ""
Write-Host "  Deleting resource group '$ResourceGroup'..." -ForegroundColor Cyan
az group delete --name $ResourceGroup --yes --no-wait
Write-Host "  + Deletion initiated (runs in background)" -ForegroundColor Green
Write-Host ""
Write-Host "  The resource group is being deleted asynchronously."
Write-Host "  Check status: az group show --name $ResourceGroup --query properties.provisioningState"
Write-Host ""

# Clean up local config
if (Test-Path $ConfigPath) {
    Remove-Item $ConfigPath
    Write-Host "  Removed infra\.deploy-config.json" -ForegroundColor DarkGray
}

Write-Host "  Don't forget to update your .env:" -ForegroundColor Yellow
Write-Host "    RUNTIME=docker" 
Write-Host "    # ACA_POOL_ENDPOINT=..." 
Write-Host ""
