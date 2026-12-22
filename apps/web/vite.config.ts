import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const page = (name: string) => resolve(import.meta.dirname, name);

export default defineConfig({
  plugins: [react()],
  base: './',
  worker: { format: 'es' },
  build: {
    target: 'es2023',
    rollupOptions: { input: { index: page('index.html'), hud: page('hud.html'), headset: page('headset.html'), demo: page('demo.html') } },
  },
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:4170', '/ws': { target: 'ws://127.0.0.1:4170', ws: true } } },
});
