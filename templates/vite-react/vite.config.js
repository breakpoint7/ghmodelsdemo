import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    watch: {
      // Use polling for file watching inside Docker containers.
      // Windows bind mounts don't propagate filesystem events to Linux.
      usePolling: true,
      interval: 1000,
    },
  },
});
