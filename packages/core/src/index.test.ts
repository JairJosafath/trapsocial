import { describe, expect, it } from 'vitest';
import { PRODUCT_NAME } from './index.js';

describe('core', () => {
  it('names the product', () => {
    expect(PRODUCT_NAME).toBe('SocialTrap');
  });
});
