import { describe, expect, it } from 'vitest';
import { appTitle } from './title.js';

describe('web', () => {
  it('takes its title from the shared core package', () => {
    expect(appTitle).toBe('SocialTrap');
  });
});
