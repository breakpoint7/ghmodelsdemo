# ACA Dynamic Sessions — Deployment Guide

> Deploy the Azure infrastructure needed to run Copilot Spark with ACA Dynamic Sessions instead of local Docker.

## Architecture

```
Your Machine                               Azure
┌───────────────────────────┐              ┌─────────────────────────────────┐
│ Express server (port 3001) │   REST API  │  ACA Session Pool               │
│   └─ file push via GET     │────────────▶│  ┌───────────────────────────┐  │
│      /__api/write/         │             │  │ Session (per project)     │  │
│                            │             │  │  node:20-alpine           │  │
│ Preview proxy (port 3002)  │────────────▶│  │  aca-proxy (:5173)       │  │
│   └─ proxies iframe reqs   │             │  │  └─▶ Vite (:5174)        │  │
│                            │             │  │      + spark-api plugin   │  │
│ React client (port 5174)   │             │  └───────────────────────────┘  │
│   └─ iframe → localhost:3002│             │                                 │
└───────────────────────────┘              │  Azure Container Registry       │
                                           │  (stores vite-react image)      │
                                           └─────────────────────────────────┘
```

### Key Design Details

- **Preview proxy (port 3002):** The Express server runs a second app that proxies iframe requests to the ACA session. This gives the iframe its own origin so Vite's absolute paths (`/src/main.jsx`, `/node_modules/.vite/...`) resolve correctly.
- **GET-only file writes:** The ACA data plane only forwards GET requests to custom containers.  POST/PUT/DELETE return 404. The `spark-api-plugin.js` exposes `GET /__api/write/{path}?c={base64url}` for pushing files.
- **aca-proxy.cjs:** A lightweight reverse proxy inside the container (port 5173 → Vite port 5174) that strips `?identifier=` and `?api-version=` params injected by the ACA data plane.
- **Protected files:** Only `src/App.jsx` and `src/App.css` are uploaded to sessions. Template files (`vite.config.js`, `index.html`, `package.json`, `src/main.jsx`) are baked into the image and must not be overwritten.

## What Gets Created

| Resource | Purpose | Est. Cost |
|----------|---------|-----------|
| **Resource Group** | Container for all resources | Free |
| **Azure Container Registry** (Basic) | Stores the `copilot-spark-base` image | ~$5/mo |
| **Container Apps Environment** | Network/logging plane for sessions | Free (included) |
| **Session Pool** | On-demand sandboxed containers | ~$0.000012/vCPU-s |

**Estimated monthly cost for light testing:** $5–10 (mostly the ACR; sessions are pay-per-second).

## Prerequisites

1. **Azure CLI** — [Install](https://learn.microsoft.com/cli/azure/install-azure-cli)
2. **Azure subscription** — [Free tier](https://azure.microsoft.com/free/) works
3. **Logged in:**
   ```bash
   az login
   az account set --subscription <your-subscription-id>
   ```

> **Note:** Docker Desktop is NOT required. The image is built remotely using ACR Tasks.

## Deploy

### PowerShell (Windows)

```powershell
.\infra\deploy.ps1
```

With custom settings:

```powershell
.\infra\deploy.ps1 -Location eastus2 -ResourceGroup my-spark-rg
```

### Bash (macOS/Linux/WSL)

```bash
chmod +x infra/deploy.sh
./infra/deploy.sh
```

With custom settings:

```bash
AZURE_LOCATION=eastus2 RESOURCE_GROUP=my-spark-rg ./infra/deploy.sh
```

### What the script does

1. Creates a resource group
2. Creates an Azure Container Registry (Basic SKU)
3. Builds the `vite-react` Dockerfile in the cloud via ACR Tasks (no local Docker needed)
4. Creates a Container Apps Environment
5. Creates a Session Pool with:
   - Custom container from your ACR image
   - Port 5173 exposed via per-session ingress
   - 10 max concurrent sessions, 1 warm standby
   - 5-minute cooldown before session cleanup
   - Egress enabled (for npm install to fetch packages)

## Configure

After deployment, the script outputs the `ACA_POOL_ENDPOINT`. Add it to your `.env`:

```ini
RUNTIME=aca
ACA_POOL_ENDPOINT=https://eastus.dynamicsessions.io/subscriptions/<sub>/resourceGroups/copilot-spark-rg/providers/Microsoft.App/sessionPools/copilot-spark-sessions
```

Then install the Azure authentication library:

```bash
npm run setup:aca
```

## Run

```bash
# Make sure you're logged in to Azure
az login

# Start the app
npm run dev
```

The server will use `DefaultAzureCredential` from `@azure/identity`, which automatically picks up your `az login` session. In production, you'd use a managed identity or service principal instead.

## Authentication Methods

`DefaultAzureCredential` tries these in order:

| Method | When to use |
|--------|-------------|
| `az login` | Local development |
| Managed Identity | Running on Azure (App Service, VM, etc.) |
| Service Principal | CI/CD pipelines |
| Environment variables | `AZURE_TENANT_ID` + `AZURE_CLIENT_ID` + `AZURE_CLIENT_SECRET` |

For local development, `az login` is all you need.

## Teardown

### PowerShell

```powershell
.\infra\teardown.ps1
```

### Bash

```bash
./infra/teardown.sh [resource-group-name]
```

This deletes the **entire resource group** and all resources inside it. The deletion runs asynchronously in Azure.

After teardown, switch back to Docker mode:

```ini
RUNTIME=docker
# ACA_POOL_ENDPOINT=...
```

## Troubleshooting

### "ACA_POOL_ENDPOINT is not set"
→ You haven't updated `.env` with the endpoint from the deploy script output.

### "Azure authentication failed"
→ Run `az login` and make sure you have access to the subscription.

### "@azure/identity not found"
→ Run `npm run setup:aca` or `cd server && npm install @azure/identity`.

### Code changes don't appear in the preview
The ACA container image may be outdated (missing the `spark-api-plugin.js` with GET write support). Rebuild:
```bash
# Re-run deploy to rebuild the image and update the session pool
.\infra\deploy.ps1          # PowerShell
./infra/deploy.sh           # Bash
```
Then create a **new project** — existing sessions still run the old image.

### Sessions take too long to start
The first session after a cold start may take 30-60 seconds (image pull + startup). Subsequent sessions use the warm pool (`readySessionInstances: 1`) and start faster.

### "Failed to create ACA session (403)"
Your Azure account needs Contributor role on the resource group. Check:
```bash
az role assignment list --resource-group copilot-spark-rg --output table
```

### Session pool creation fails
ACA Dynamic Sessions with Custom Containers may not be available in all regions. Try `eastus`, `westus2`, or `westeurope`.
