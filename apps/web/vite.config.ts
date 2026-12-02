import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API is the gateway on port 3000, so the app keeps same-origin paths.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': 'http://127.0.0.1:3000', '/auth': 'http://127.0.0.1:3000' },
  },
});
