import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { sparkApi } from './spark-api-plugin.js';

export default defineConfig({
  plugins: [react(), sparkApi()],
  server: {
    host: '0.0.0.0',
    port: 5174,         // Internal port — aca-proxy.js listens on 5173
    strictPort: true,
    watch: {
      usePolling: true,
      interval: 1000,
    },
  },
});
