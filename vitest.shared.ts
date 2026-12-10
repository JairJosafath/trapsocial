import { fileURLToPath } from 'node:url';

// Tests and the web app's bundler read @socialtrap/core from its source, so
// neither needs `packages/core` to be built first.
export const coreSourceAlias = {
  '@socialtrap/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
};
