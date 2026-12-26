import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Keep the dev proxy pointed at whatever PORT the API server uses (server/.env).
function apiPort() {
  if (process.env.API_PORT) return Number(process.env.API_PORT);
  try {
    const env = fs.readFileSync(path.resolve(__dirname, '../server/.env'), 'utf8');
    const match = env.match(/^\s*PORT\s*=\s*(\d+)/m);
    if (match) return Number(match[1]);
  } catch {
    // fall through to default
  }
  return 5000;
}

// Strict CSP only on production bundles; Vite's dev client relies on inline scripts.
// frame-ancestors is omitted on purpose: browsers ignore it in <meta> and the server sends X-Frame-Options: DENY.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https: http:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function cspPlugin() {
  return {
    name: 'inject-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`
      );
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [react(), cspPlugin()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target:
          process.env.VITE_API_TARGET || (command === 'serve' ? `http://127.0.0.1:${apiPort()}` : 'http://127.0.0.1:5000'),
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort()}`,
        changeOrigin: true,
      },
    },
  },
}));
