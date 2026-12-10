import { defineConfig, devices } from '@playwright/test';

const iPhone = devices['iPhone 14'];
const ci = Boolean(process.env.CI);

/**
 * The end-to-end run: the built app, served by `vite preview`, against the
 * mock API that is built in when no `VITE_API_URL` is set. Chromium with an
 * iPhone's screen, touch and user agent; a real iPhone is checked by hand.
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: './node_modules/.cache/playwright',
  fullyParallel: true,
  forbidOnly: ci,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'off',
    browserName: 'chromium',
    // The full browser in its new headless mode: the old headless shell answers
    // "denied" for notifications whatever permission the test grants.
    channel: 'chromium',
    viewport: iPhone.viewport,
    userAgent: iPhone.userAgent,
    deviceScaleFactor: iPhone.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
    permissions: ['notifications'],
  },
  webServer: {
    command: 'npm run build && npm run preview',
    url: 'http://localhost:4173',
    reuseExistingServer: !ci,
    timeout: 120_000,
  },
});
