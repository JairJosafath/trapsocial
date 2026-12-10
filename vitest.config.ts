import { defineConfig } from 'vitest/config';

// One Vitest run for the whole repository. Each workspace is a project with
// its own vitest.config.ts (or vite.config.ts for the web app).
export default defineConfig({
  test: {
    projects: ['packages/*', 'infra'],
  },
});
