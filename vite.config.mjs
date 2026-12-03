import dotenv from 'dotenv';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

dotenv.config({ quiet: true });

export default defineConfig(() => {
  const apiPort = Number(process.env.PORT || 3000);
  const api = `http://127.0.0.1:${apiPort}`;
  return {
    // .env is for Express; disable Vite's automatic client-side env loading.
    envDir: false,
    plugins: [react()],
    publicDir: false,
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': api,
        '/healthz': api,
        '/readyz': api,
        '/organization': api,
        '/superadmin': api,
        '/legacy': api,
        '/logo.png': api,
        '/favicon.png': api,
        '/favicon.ico': api
      }
    },
    build: { outDir: 'dist', emptyOutDir: true }
  };
});
