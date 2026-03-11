#!/usr/bin/env bash
# ================================================================
# teardown.sh — Remove all Azure resources created by deploy.sh
# ================================================================
set -euo pipefail

RESOURCE_GROUP="${1:-copilot-spark-rg}"

echo ""
echo "  ✦  Copilot Spark — Teardown"
echo "  ─────────────────────────────────────────────────────"
echo "  This will DELETE the resource group: $RESOURCE_GROUP"
echo "  All resources inside it will be permanently removed."
echo ""
read -p "  Type 'yes' to confirm: " CONFIRM

if [ "$CONFIRM" != "yes" ]; then
  echo "  Cancelled."
  exit 0
fi

echo ""
echo "  Deleting resource group '$RESOURCE_GROUP'..."
az group delete --name "$RESOURCE_GROUP" --yes --no-wait
echo "  ✓ Deletion initiated (runs in background)"
echo ""
echo "  Don't forget to update your .env:"
echo "    RUNTIME=docker"
echo "    # ACA_POOL_ENDPOINT=..."
echo ""
