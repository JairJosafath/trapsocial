import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { coreSourceAlias } from '../../vitest.shared.js';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// What is in `public/` and must be available offline with the app shell.
const PUBLIC_FILES = [
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/apple-touch-icon.png',
];

/**
 * Tells the service worker which files this build consists of, so it can keep
 * them for offline use, and gives each build its own cache name.
 */
function precacheList(): Plugin {
  return {
    name: 'socialtrap-precache',
    apply: 'build',
    generateBundle(_options, bundle) {
      const worker = bundle['sw.js'];
      if (worker?.type !== 'chunk') {
        this.error('the build has no sw.js');
      }
      const files = [
        './',
        ...PUBLIC_FILES,
        ...Object.keys(bundle).filter((name) => name !== 'sw.js'),
      ];
      // index.html is emitted after this hook; it is cached as `./`.
      const list = [...new Set(files.filter((name) => name !== 'index.html'))].sort();
      const id = createHash('sha256').update(list.join('\n')).update(worker.code).digest('hex');
      worker.code = worker.code
        .replaceAll('__PRECACHE__', JSON.stringify(list))
        .replaceAll('__BUILD_ID__', JSON.stringify(id.slice(0, 12)));
    },
  };
}

export default defineConfig({
  // Relative, so the built app works from any path on any static host.
  base: './',
  // The path is spelled out because the root Vitest run starts in the repository root.
  plugins: [svelte({ configFile: here('./svelte.config.js') }), svelteTesting(), precacheList()],
  resolve: { alias: coreSourceAlias },
  build: {
    rolldownOptions: {
      input: { index: here('./index.html'), sw: here('./src/sw.ts') },
      output: {
        // The service worker needs a fixed name at the top, to control the whole app.
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  preview: { port: 4173, strictPort: true },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    setupFiles: [here('./src/test-setup.ts')],
  },
});
