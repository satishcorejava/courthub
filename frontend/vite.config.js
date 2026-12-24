import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the React app runs on Vite (port 5173) and sends /api to the Express gateway (port 4000),
// exactly as it does in production where the gateway serves the built app itself.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: false },
    },
  },
  // No source maps in the published files: they would hand out the readable source of the staff app and the console.
  build: { outDir: 'dist', sourcemap: false },
});
