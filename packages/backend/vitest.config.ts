import { defineProject } from 'vitest/config';
import { coreSourceAlias } from '../../vitest.shared.js';

export default defineProject({
  resolve: { alias: coreSourceAlias },
  test: {
    name: 'backend',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
