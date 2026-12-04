import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const SERVER_PORT = process.env.PRINCIPIA_PORT || '4177';
const SERVER_ORIGIN = `http://127.0.0.1:${SERVER_PORT}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5177,
    proxy: {
      '/api': {
        target: SERVER_ORIGIN,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  optimizeDeps: {
    include: ['pdfjs-dist'],
  },
});
