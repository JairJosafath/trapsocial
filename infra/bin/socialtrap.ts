import { PRODUCT_NAME } from '@socialtrap/core';
import { App } from 'aws-cdk-lib';
import { SocialTrapStack } from '../lib/socialtrap-stack.js';

const app = new App();
new SocialTrapStack(app, PRODUCT_NAME);
