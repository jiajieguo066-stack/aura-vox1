// Packs the browser demo into one HTML file that opens without a server.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const root = fileURLToPath(new URL('..', import.meta.url));
const result = await build({
  root, configFile: false, logLevel: 'warn', plugins: [react()],
  build: { write: false, target: 'es2023', cssCodeSplit: false, modulePreload: false, rollupOptions: { input: `${root}/demo.html` } },
});
const { output } = result;
const js = output.find((o) => o.type === 'chunk').code.replaceAll('</script', '<\\/script');
const css = output.find((o) => o.fileName.endsWith('.css')).source;
const icon = await readFile(`${root}/public/icon.svg`, 'utf8');
// Replacement functions, because the bundle contains `$&` and similar sequences.
const html = output.find((o) => o.fileName.endsWith('.html')).source
  .replace(/<script type="module"[^>]*><\/script>\s*/, '')
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
  .replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(icon)}">`)
  .replace('</body>', () => `<script type="module">${js}</script>\n</body>`);
await mkdir(`${root}/dist-single`, { recursive: true });
await writeFile(`${root}/dist-single/aura-vox1-demo.html`, html);
console.log(`dist-single/aura-vox1-demo.html  ${(html.length / 1024).toFixed(0)} KB`);
