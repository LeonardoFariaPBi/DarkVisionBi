import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { pgBridgePlugin } from './server/pg-bridge';

// App build config. Vitest config lives in vitest.config.ts (separate file:
// vitest bundles its own vite types, which clash with vite 6 plugin types).
//
// Optional AI proxy: local AI servers (Strata, llama.cpp, vLLM…) usually send
// no CORS headers, so the browser blocks direct calls from the app. Set
// DV_AI_PROXY in .env.local (e.g. DV_AI_PROXY=http://127.0.0.1:1005) and use
// http://localhost:1000/dv-ai/v1 as the AI base URL in Configurations.
// The proxy also carries the Host header the server expects (changeOrigin).
//
// PostgreSQL bridge: server/pg-bridge.ts serves a read-only API under /api/pg
// on this same server (dev and preview). Credentials are entered in the app UI
// or auto-loaded from DVB_* variables in .env.local.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const aiTarget = env.DV_AI_PROXY?.trim();
  const aiProxy = aiTarget
    ? {
        '/dv-ai': {
          target: aiTarget,
          changeOrigin: true,
          rewrite: (p: string) => p.replace(/^\/dv-ai/, ''),
        },
      }
    : undefined;
  return {
    plugins: [react(), pgBridgePlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    worker: {
      format: 'es',
    },
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 4000,
    },
    server: {
      host: true, // escuta em 0.0.0.0: permite acesso pela rede local (http://<ip>:1000)
      port: 1000,
      // Vite bloqueia Host headers desconhecidos (proteção contra DNS rebinding).
      // true = aceita qualquer host/domínio (DDNS, IPs, subdomínios novos).
      allowedHosts: true,
      proxy: aiProxy,
    },
    preview: {
      host: true, // 0.0.0.0: rede local e externo (mesma regra de porta do dev)
      port: 1000,
      // Producao: falhar alto se a porta estiver ocupada, em vez de servir
      // silenciosamente em outra porta.
      strictPort: true,
      // Mesma política do server: aceita qualquer host (DDNS, IPs).
      allowedHosts: true,
      proxy: aiProxy,
    },
  };
});