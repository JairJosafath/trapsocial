import { describe, expect, it } from 'vitest';
import { SERVICE_NAME } from './index.js';

describe('backend', () => {
  it('builds its name from the shared core package', () => {
    expect(SERVICE_NAME).toBe('SocialTrap backend');
  });
});
