import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api/identity': { target: 'http://127.0.0.1:5001', changeOrigin: true },
      '/access': { target: 'http://127.0.0.1:5002', changeOrigin: true },
      '/scim': { target: 'http://127.0.0.1:5002', changeOrigin: true },
      '/api/policy': { target: 'http://127.0.0.1:5002', changeOrigin: true },
      '/api/vault': { target: 'http://127.0.0.1:5003', changeOrigin: true },
      '/api/pam': { target: 'http://127.0.0.1:5004', changeOrigin: true },
      '/api/audit': { target: 'http://127.0.0.1:5005', changeOrigin: true }
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true
  }
});
