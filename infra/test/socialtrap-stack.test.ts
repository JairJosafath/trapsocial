import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { SocialTrapStack } from '../lib/socialtrap-stack.js';

describe('infra', () => {
  it('synthesises an empty stack', () => {
    const template = Template.fromStack(new SocialTrapStack(new App(), 'Test'));
    expect(template.toJSON()).not.toHaveProperty('Resources');
  });
});
