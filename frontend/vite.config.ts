import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const pkgVersion: string = JSON.parse(
  fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')
).version || '2.0.0';

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

function injectProductionCsp(): Plugin {
  return {
    name: 'flowchip-inject-prod-csp',
    apply: 'build',
    transformIndexHtml(html) {
      if (html.includes('Content-Security-Policy')) return html;
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`
      );
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkgVersion),
  },
  plugins: [react(), tailwindcss(), injectProductionCsp()],
  resolve: {
    preserveSymlinks: true,
  },
  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/three/examples/') || id.includes('\\three\\examples\\')) {
            return 'three-addons';
          }
          if (id.includes('/three/') || id.includes('\\three\\')) {
            return 'three-core';
          }
          if (
            id.includes('/react/') ||
            id.includes('\\react\\') ||
            id.includes('/react-dom/') ||
            id.includes('\\react-dom\\') ||
            id.includes('/scheduler/') ||
            id.includes('\\scheduler\\')
          ) {
            return 'react-vendor';
          }
          if (id.includes('/lucide-react/') || id.includes('\\lucide-react\\')) {
            return 'icons-vendor';
          }
          if (
            id.includes('/react-markdown/') ||
            id.includes('\\react-markdown\\') ||
            id.includes('/remark-') ||
            id.includes('\\remark-') ||
            id.includes('/rehype-') ||
            id.includes('\\rehype-') ||
            id.includes('/micromark') ||
            id.includes('\\micromark') ||
            id.includes('/mdast') ||
            id.includes('\\mdast') ||
            id.includes('/hast') ||
            id.includes('\\hast') ||
            id.includes('/unist') ||
            id.includes('\\unist') ||
            id.includes('/unified') ||
            id.includes('\\unified') ||
            id.includes('/vfile') ||
            id.includes('\\vfile')
          ) {
            return 'markdown-vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:18765',
        changeOrigin: true,
      },
      '/healthz': {
        target: 'http://127.0.0.1:18765',
        changeOrigin: true,
      },
    },
  },
});
