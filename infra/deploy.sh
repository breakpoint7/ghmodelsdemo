#!/usr/bin/env bash
# ================================================================
# deploy.sh — Provision Azure resources for ACA Dynamic Sessions
# ================================================================
#
# Creates:
#   1. Resource Group
#   2. Azure Container Registry (ACR)
#   3. Builds & pushes the vite-react base image to ACR
#   4. Container Apps Environment
#   5. Session Pool (Custom Container, using the ACR image)
#   6. Wait for Session Pool provisioning
#   7. RBAC role assignment (Session Executor)
#
# Prerequisites:
#   - Azure CLI (az) installed and logged in
#   - Docker (only needed if building image locally; otherwise uses ACR Tasks)
#
# Usage:
#   chmod +x infra/deploy.sh
#   ./infra/deploy.sh
#
# To customize, set environment variables before running:
#   AZURE_LOCATION=eastus2 RESOURCE_GROUP=my-rg ./infra/deploy.sh
# ================================================================

set -euo pipefail

# ---- Configuration (override via env vars) -----------------------

RESOURCE_GROUP="${RESOURCE_GROUP:-copilot-spark-rg}"
AZURE_LOCATION="${AZURE_LOCATION:-eastus}"
ACR_NAME="${ACR_NAME:-copilotsparkacr$(openssl rand -hex 3)}"
ACA_ENV_NAME="${ACA_ENV_NAME:-copilot-spark-env}"
SESSION_POOL_NAME="${SESSION_POOL_NAME:-copilot-spark-sessions}"
IMAGE_NAME="copilot-spark-base"
IMAGE_TAG="v$(date +%Y%m%d-%H%M%S)"

echo ""
echo "  ✦  Copilot Spark — ACA Dynamic Sessions Deployment"
echo "  ─────────────────────────────────────────────────────"
echo "  Resource Group  : $RESOURCE_GROUP"
echo "  Location        : $AZURE_LOCATION"
echo "  ACR             : $ACR_NAME"
echo "  ACA Environment : $ACA_ENV_NAME"
echo "  Session Pool    : $SESSION_POOL_NAME"
echo ""

# ---- Step 1: Resource Group --------------------------------------

echo "  [1/7] Creating resource group..."
az group create \
  --name "$RESOURCE_GROUP" \
  --location "$AZURE_LOCATION" \
  --output none

echo "        ✓ Resource group '$RESOURCE_GROUP' ready"

# ---- Step 2: Azure Container Registry ----------------------------

echo "  [2/7] Creating Azure Container Registry..."
az acr create \
  --resource-group "$RESOURCE_GROUP" \
  --name "$ACR_NAME" \
  --sku Basic \
  --admin-enabled true \
  --output none

echo "        ✓ ACR '$ACR_NAME' created"

# ---- Step 3: Build & push image via ACR Tasks --------------------
# Uses ACR Tasks so Docker Desktop is NOT required locally.

echo "  [3/7] Building image in ACR (remote build)..."

# Get the repo root (script is in infra/)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

az acr build \
  --registry "$ACR_NAME" \
  --resource-group "$RESOURCE_GROUP" \
  --image "${IMAGE_NAME}:${IMAGE_TAG}" \
  --file "$REPO_ROOT/templates/vite-react/Dockerfile.aca" \
  "$REPO_ROOT/templates/vite-react" \
  --output none

ACR_IMAGE="${ACR_NAME}.azurecr.io/${IMAGE_NAME}:${IMAGE_TAG}"
echo "        ✓ Image pushed: $ACR_IMAGE"

# ---- Step 4: Container Apps Environment --------------------------

echo "  [4/7] Creating Container Apps Environment..."
az containerapp env create \
  --name "$ACA_ENV_NAME" \
  --resource-group "$RESOURCE_GROUP" \
  --location "$AZURE_LOCATION" \
  --output none

echo "        ✓ ACA Environment '$ACA_ENV_NAME' ready"

# ---- Step 5: Session Pool ----------------------------------------

echo "  [5/7] Creating Session Pool..."

# Get ACR credentials for the session pool
ACR_USERNAME=$(az acr credential show --name "$ACR_NAME" --resource-group "$RESOURCE_GROUP" --query username -o tsv)
ACR_PASSWORD=$(az acr credential show --name "$ACR_NAME" --resource-group "$RESOURCE_GROUP" --query "passwords[0].value" -o tsv)
ACR_SERVER="${ACR_NAME}.azurecr.io"

# Get the ACA environment resource ID
ACA_ENV_ID=$(az containerapp env show \
  --name "$ACA_ENV_NAME" \
  --resource-group "$RESOURCE_GROUP" \
  --query id -o tsv)

# Create the session pool using ARM REST API
# (az containerapp sessionpool is in preview)
az rest \
  --method PUT \
  --url "https://management.azure.com/subscriptions/$(az account show --query id -o tsv)/resourceGroups/${RESOURCE_GROUP}/providers/Microsoft.App/sessionPools/${SESSION_POOL_NAME}?api-version=2024-10-02-preview" \
  --body "{
    \"location\": \"${AZURE_LOCATION}\",
    \"properties\": {
      \"environmentId\": \"${ACA_ENV_ID}\",
      \"poolManagementType\": \"Dynamic\",
      \"containerType\": \"CustomContainer\",
      \"scaleConfiguration\": {
        \"maxConcurrentSessions\": 10,
        \"readySessionInstances\": 1
      },
      \"dynamicPoolConfiguration\": {
        \"executionType\": \"Timed\",
        \"cooldownPeriodInSeconds\": 300
      },
      \"customContainerTemplate\": {
        \"containers\": [
          {
            \"name\": \"vite-app\",
            \"image\": \"${ACR_IMAGE}\",
            \"resources\": {
              \"cpu\": 1.0,
              \"memory\": \"2Gi\"
            },
            \"env\": []
          }
        ],
        \"ingress\": {
          \"targetPort\": 5173
        },
        \"registryCredentials\": {
          \"server\": \"${ACR_SERVER}\",
          \"username\": \"${ACR_USERNAME}\",
          \"passwordSecretRef\": \"acr-password\"
        }
      },
      \"secrets\": [
        {
          \"name\": \"acr-password\",
          \"value\": \"${ACR_PASSWORD}\"
        }
      ],
      \"sessionNetworkConfiguration\": {
        \"status\": \"EgressEnabled\"
      }
    }
  }" \
  --output none

echo "        ✓ Session Pool creation initiated"

# ---- Step 6: Wait for provisioning --------------------------------

echo "  [6/7] Waiting for Session Pool to provision..."

SUBSCRIPTION_ID=$(az account show --query id -o tsv)
SESSION_POOL_URL="https://management.azure.com/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RESOURCE_GROUP}/providers/Microsoft.App/sessionPools/${SESSION_POOL_NAME}?api-version=2024-10-02-preview"

for i in $(seq 1 20); do
  sleep 15
  POOL_STATE=$(az rest --method GET --url "$SESSION_POOL_URL" --query "properties.provisioningState" -o tsv 2>/dev/null || echo "Checking")
  echo "        State: $POOL_STATE (${i}x15s)"
  if [ "$POOL_STATE" = "Succeeded" ]; then
    break
  fi
  if [ "$POOL_STATE" = "Failed" ]; then
    echo "        ✗ Session Pool provisioning failed!"
    echo "        Check the Azure portal for details."
    exit 1
  fi
done

if [ "$POOL_STATE" != "Succeeded" ]; then
  echo "        ⚠ Timed out waiting for pool (state: $POOL_STATE)"
  exit 1
fi

echo "        ✓ Session Pool '$SESSION_POOL_NAME' is ready"

# ---- Step 7: Assign Session Executor role -------------------------

echo "  [7/7] Assigning 'Azure ContainerApps Session Executor' role..."

SUBSCRIPTION_ID=$(az account show --query id -o tsv)
SESSION_POOL_ID="/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RESOURCE_GROUP}/providers/Microsoft.App/sessionPools/${SESSION_POOL_NAME}"
CURRENT_USER_ID=$(az ad signed-in-user show --query id -o tsv 2>/dev/null || true)

if [ -n "$CURRENT_USER_ID" ]; then
  az role assignment create \
    --assignee "$CURRENT_USER_ID" \
    --role "Azure ContainerApps Session Executor" \
    --scope "$SESSION_POOL_ID" \
    --output none 2>/dev/null \
  || az role assignment create \
    --assignee "$CURRENT_USER_ID" \
    --role "0fb8eba5-a2bb-4abe-b1c1-faea3bc8917f" \
    --scope "$SESSION_POOL_ID" \
    --output none 2>/dev/null \
  || echo "        ⚠  Could not assign role. Assign manually:"
  echo "        ✓ Session Executor role assigned to current user"
else
  echo "        ⚠  Could not determine current user. Assign the role manually:"
  echo "           az role assignment create --assignee <user-id> --role 'Azure ContainerApps Session Executor' --scope $SESSION_POOL_ID"
fi

# ---- Build the pool endpoint URL --------------------------------

POOL_ENDPOINT="https://${AZURE_LOCATION}.dynamicsessions.io/subscriptions/${SUBSCRIPTION_ID}/resourceGroups/${RESOURCE_GROUP}/providers/Microsoft.App/sessionPools/${SESSION_POOL_NAME}"

# ---- Done --------------------------------------------------------

echo ""
echo "  ✦  Deployment complete!"
echo "  ─────────────────────────────────────────────────────"
echo ""
echo "  Add this to your .env file:"
echo ""
echo "    RUNTIME=aca"
echo "    ACA_POOL_ENDPOINT=${POOL_ENDPOINT}"
echo ""
echo "  Then authenticate and start the server:"
echo ""
echo "    az login"
echo "    npm run setup:aca"
echo "    npm run dev"
echo ""
echo "  Resources created:"
echo "    Resource Group : $RESOURCE_GROUP"
echo "    ACR            : ${ACR_NAME}.azurecr.io"
echo "    ACA Environment: $ACA_ENV_NAME"
echo "    Session Pool   : $SESSION_POOL_NAME"
echo ""
