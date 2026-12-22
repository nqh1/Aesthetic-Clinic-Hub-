import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { checkFrontendEnv, frontendEnvError } from './config/build-env.js';

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // Production builds must use the real API; demo builds (--mode demo) use mock data on purpose (config/build-env.js).
  const problems = checkFrontendEnv({ command, mode, env: loadEnv(mode, process.cwd(), 'VITE_') });
  if (problems.length) throw frontendEnvError(problems, { command, mode });
  // API_PROXY_TARGET has no VITE_ prefix: it configures the dev server only and is never bundled into the client.
  const { API_PROXY_TARGET = 'http://localhost:5000' } = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    optimizeDeps: {
      // Pre-bundle lazily imported deps so the first visit to a route never triggers a dev reload.
      include: [
        'react',
        'react-dom/client',
        'react-router',
        'framer-motion',
        'lucide-react',
        'react-hook-form',
        '@hookform/resolvers/zod',
        'zod',
        'zustand',
        'zustand/middleware',
        'tailwind-merge',
      ],
    },
    build: {
      rollupOptions: {
        // The seed data (src/data/*.js) only declares data. Saying so lets a production build, which never
        // reads the mock database, leave the mock records and demo accounts out instead of keeping helper calls.
        treeshake: { moduleSideEffects: (id) => !/[\\/]src[\\/]data[\\/]/.test(id) },
        output: {
          // Long-term cacheable vendor chunks (matched by path so sub-entries such as react-dom/client are included).
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (/node_modules\/(react|react-dom|react-router|scheduler|cookie|set-cookie-parser)\//.test(id)) return 'react';
            if (/node_modules\/(framer-motion|motion-dom|motion-utils)\//.test(id)) return 'motion';
            if (/node_modules\/(react-hook-form|@hookform|zod)\//.test(id)) return 'forms';
            // One icon chunk instead of a separate ~1 KB file per icon shared between pages.
            if (/node_modules\/lucide-react\//.test(id)) return 'icons';
            return undefined;
          },
          // Merge chunks under ~12 KB into chunks that load with them (Rollup only merges where side effects are
          // unchanged). On a slow mobile connection every file costs a round trip: the Phase 6 page-load audit found
          // 35+ files of ~1 KB per page queued for ~4 s before anything rendered. (Grouping all shared app code with
          // manualChunks instead created a circular chunk import that broke start-up — do not do that.)
          experimentalMinChunkSize: 12_000,
        },
      },
    },
    server: {
      port: 5173,
      // REST calls and API-served images go to the Express API (server/), so the session cookie stays first-party.
      // Unused while every domain is on mock data.
      proxy: {
        '/api': API_PROXY_TARGET,
        '/media': API_PROXY_TARGET,
      },
    },
  };
});
