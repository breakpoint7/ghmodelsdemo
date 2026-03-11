# ================================================================
# deploy.ps1 — Provision Azure resources for ACA Dynamic Sessions
# ================================================================
#
# Creates:
#   1. Resource Group
#   2. Azure Container Registry (ACR)
#   3. Builds & pushes the vite-react base image to ACR
#   4. Container Apps Environment
#   5. Session Pool (Custom Container, using the ACR image)
#   6. RBAC role assignment (Session Executor)
#
# Prerequisites:
#   - Azure CLI (az) installed and logged in
#   - PowerShell 5.1+
#
# Usage:
#   .\infra\deploy.ps1
#   .\infra\deploy.ps1 -Location eastus2 -ResourceGroup my-rg
# ================================================================

param(
    [string]$ResourceGroup = "copilot-spark-rg",
    [string]$Location = "eastus",
    [string]$AcrName = "",
    [string]$AcaEnvName = "copilot-spark-env",
    [string]$SessionPoolName = "copilot-spark-sessions"
)

$ErrorActionPreference = "Stop"

# Generate a unique ACR name if not provided (ACR names must be globally unique)
if (-not $AcrName) {
    $suffix = -join ((48..57) + (97..102) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
    $AcrName = "copilotsparkacr$suffix"
}

$ImageName = "copilot-spark-base"
$ImageTag = "v" + (Get-Date -Format "yyyyMMdd-HHmmss")

Write-Host ""
Write-Host "  * Copilot Spark - ACA Dynamic Sessions Deployment" -ForegroundColor Magenta
Write-Host "  -------------------------------------------------"
Write-Host "  Resource Group  : $ResourceGroup"
Write-Host "  Location        : $Location"
Write-Host "  ACR             : $AcrName"
Write-Host "  ACA Environment : $AcaEnvName"
Write-Host "  Session Pool    : $SessionPoolName"
Write-Host ""

# ---- Step 1: Resource Group --------------------------------------

Write-Host "  [1/7] Creating resource group..." -ForegroundColor Cyan
az group create `
    --name $ResourceGroup `
    --location $Location `
    --output none
Write-Host "        + Resource group '$ResourceGroup' ready" -ForegroundColor Green

# ---- Step 2: Azure Container Registry ----------------------------

Write-Host "  [2/7] Creating Azure Container Registry..." -ForegroundColor Cyan
az acr create `
    --resource-group $ResourceGroup `
    --name $AcrName `
    --sku Basic `
    --admin-enabled true `
    --output none
Write-Host "        + ACR '$AcrName' created" -ForegroundColor Green

# ---- Step 3: Build & push image via ACR Tasks --------------------

Write-Host "  [3/7] Building image in ACR (remote build)..." -ForegroundColor Cyan

$RepoRoot = Split-Path -Parent $PSScriptRoot
$DockerfilePath = Join-Path $RepoRoot "templates\vite-react\Dockerfile.aca"
$ContextPath = Join-Path $RepoRoot "templates\vite-react"

az acr build `
    --registry $AcrName `
    --resource-group $ResourceGroup `
    --image "${ImageName}:${ImageTag}" `
    --file $DockerfilePath `
    $ContextPath `
    --output none

$AcrImage = "${AcrName}.azurecr.io/${ImageName}:${ImageTag}"
Write-Host "        + Image pushed: $AcrImage" -ForegroundColor Green

# ---- Step 4: Container Apps Environment --------------------------

Write-Host "  [4/7] Creating Container Apps Environment..." -ForegroundColor Cyan
az containerapp env create `
    --name $AcaEnvName `
    --resource-group $ResourceGroup `
    --location $Location `
    --output none
Write-Host "        + ACA Environment '$AcaEnvName' ready" -ForegroundColor Green

# ---- Step 5: Session Pool ----------------------------------------

Write-Host "  [5/7] Creating Session Pool..." -ForegroundColor Cyan

$AcrUsername = az acr credential show --name $AcrName --resource-group $ResourceGroup --query username -o tsv
$AcrPassword = az acr credential show --name $AcrName --resource-group $ResourceGroup --query "passwords[0].value" -o tsv
$AcrServer = "${AcrName}.azurecr.io"

$AcaEnvId = az containerapp env show `
    --name $AcaEnvName `
    --resource-group $ResourceGroup `
    --query id -o tsv

$SubscriptionId = az account show --query id -o tsv

# Build the request body as a hashtable, then convert to JSON via .NET
# (avoids PowerShell 5.1 issues with az rest --body and ConvertTo-Json truncation)
$PoolBody = @{
    location = $Location
    properties = @{
        environmentId = $AcaEnvId
        poolManagementType = "Dynamic"
        containerType = "CustomContainer"
        scaleConfiguration = @{
            maxConcurrentSessions = 10
            readySessionInstances = 1
        }
        dynamicPoolConfiguration = @{
            executionType = "Timed"
            cooldownPeriodInSeconds = 300
        }
        customContainerTemplate = @{
            containers = @(
                @{
                    name = "vite-app"
                    image = $AcrImage
                    resources = @{
                        cpu = 1.0
                        memory = "2Gi"
                    }
                    env = @()
                }
            )
            ingress = @{
                targetPort = 5173
            }
            registryCredentials = @{
                server = $AcrServer
                username = $AcrUsername
                passwordSecretRef = "acr-password"
            }
        }
        secrets = @(
            @{
                name = "acr-password"
                value = $AcrPassword
            }
        )
        sessionNetworkConfiguration = @{
            status = "EgressEnabled"
        }
    }
}

# Use Invoke-RestMethod with an Azure token (reliable in PS 5.1)
$ArmToken = az account get-access-token --resource "https://management.azure.com" --query accessToken -o tsv
$PoolUrl = "https://management.azure.com/subscriptions/${SubscriptionId}/resourceGroups/${ResourceGroup}/providers/Microsoft.App/sessionPools/${SessionPoolName}?api-version=2024-10-02-preview"

$PoolJson = $PoolBody | ConvertTo-Json -Depth 10
$PoolHeaders = @{
    "Authorization" = "Bearer $ArmToken"
    "Content-Type"  = "application/json"
}

try {
    $PoolResult = Invoke-RestMethod -Uri $PoolUrl -Method PUT -Headers $PoolHeaders -Body $PoolJson
    Write-Host "        + Session Pool creation initiated ($($PoolResult.properties.provisioningState))" -ForegroundColor Green
} catch {
    Write-Host "        ! Session Pool creation failed:" -ForegroundColor Red
    Write-Host "          $($_.Exception.Message)" -ForegroundColor Red
    throw
}

# ---- Step 6: Wait for provisioning -------------------------------

Write-Host "  [6/7] Waiting for Session Pool to provision..." -ForegroundColor Cyan

$MaxWait = 300  # 5 minutes
$Elapsed = 0
do {
    Start-Sleep -Seconds 15
    $Elapsed += 15
    try {
        $CheckResult = Invoke-RestMethod -Uri $PoolUrl -Method GET -Headers $PoolHeaders
        $PoolState = $CheckResult.properties.provisioningState
    } catch {
        $PoolState = "Checking..."
    }
    Write-Host "        State: $PoolState ($Elapsed s)" -ForegroundColor DarkGray
} while ($PoolState -eq "InProgress" -and $Elapsed -lt $MaxWait)

if ($PoolState -eq "Succeeded") {
    Write-Host "        + Session Pool '$SessionPoolName' is ready" -ForegroundColor Green
} else {
    Write-Host "        ! Session Pool ended in state '$PoolState'" -ForegroundColor Red
    if ($PoolState -eq "Failed") {
        try {
            $Detail = Invoke-RestMethod -Uri $PoolUrl -Method GET -Headers $PoolHeaders
            $Msg = $Detail.properties.templateUpdateStatus.desiredTemplate.details
            if ($Msg) { Write-Host "          Detail: $Msg" -ForegroundColor Red }
        } catch {}
    }
    Write-Host "        Check the Azure portal for details." -ForegroundColor Yellow
    throw "Session pool provisioning failed ($PoolState)"
}

# ---- Step 7: Assign Session Executor role -------------------------

Write-Host "  [7/7] Assigning 'Azure ContainerApps Session Executor' role..." -ForegroundColor Cyan

$CurrentUserId = az ad signed-in-user show --query id -o tsv 2>$null
$SessionPoolId = "/subscriptions/${SubscriptionId}/resourceGroups/${ResourceGroup}/providers/Microsoft.App/sessionPools/${SessionPoolName}"

if ($CurrentUserId) {
    az role assignment create `
        --assignee $CurrentUserId `
        --role "Azure ContainerApps Session Executor" `
        --scope $SessionPoolId `
        --output none 2>$null

    if ($LASTEXITCODE -eq 0) {
        Write-Host "        + Session Executor role assigned to current user" -ForegroundColor Green
    } else {
        # Role may not exist by name in all regions — try by ID
        az role assignment create `
            --assignee $CurrentUserId `
            --role "0fb8eba5-a2bb-4abe-b1c1-faea3bc8917f" `
            --scope $SessionPoolId `
            --output none 2>$null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "        + Session Executor role assigned to current user (by role ID)" -ForegroundColor Green
        } else {
            Write-Host "        ! Could not assign role automatically. Assign manually:" -ForegroundColor Yellow
            Write-Host "          az role assignment create --assignee $CurrentUserId --role 'Azure ContainerApps Session Executor' --scope $SessionPoolId" -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "        ! Could not determine current user. Assign the role manually:" -ForegroundColor Yellow
    Write-Host "          az role assignment create --assignee <your-user-object-id> --role 'Azure ContainerApps Session Executor' --scope $SessionPoolId" -ForegroundColor Yellow
}

# ---- Build the pool endpoint URL --------------------------------

$PoolEndpoint = "https://${Location}.dynamicsessions.io/subscriptions/${SubscriptionId}/resourceGroups/${ResourceGroup}/providers/Microsoft.App/sessionPools/${SessionPoolName}"

# ---- Done --------------------------------------------------------

Write-Host ""
Write-Host "  * Deployment complete!" -ForegroundColor Magenta
Write-Host "  -------------------------------------------------"
Write-Host ""
Write-Host "  Add this to your .env file:" -ForegroundColor Yellow
Write-Host ""
Write-Host "    RUNTIME=aca"
Write-Host "    ACA_POOL_ENDPOINT=$PoolEndpoint"
Write-Host ""
Write-Host "  Then authenticate and start the server:" -ForegroundColor Yellow
Write-Host ""
Write-Host "    az login"
Write-Host "    npm run setup:aca"
Write-Host "    npm run dev"
Write-Host ""
Write-Host "  Resources created:"
Write-Host "    Resource Group : $ResourceGroup"
Write-Host "    ACR            : ${AcrName}.azurecr.io"
Write-Host "    ACA Environment: $AcaEnvName"
Write-Host "    Session Pool   : $SessionPoolName"
Write-Host ""

# ---- Save config for teardown ------------------------------------

$ConfigPath = Join-Path $PSScriptRoot ".deploy-config.json"
@{
    resourceGroup = $ResourceGroup
    location = $Location
    acrName = $AcrName
    acaEnvName = $AcaEnvName
    sessionPoolName = $SessionPoolName
    poolEndpoint = $PoolEndpoint
    subscriptionId = $SubscriptionId
} | ConvertTo-Json | Set-Content $ConfigPath

Write-Host "  Config saved to infra\.deploy-config.json (used by teardown)" -ForegroundColor DarkGray
Write-Host ""
