import { defineConfig } from '@playwright/test';

// The suites drive a running dev server (they read the dev-only store hooks). By default that is the one on 5173,
// started here when it is not up yet. Set E2E_URL to aim at another one; it must already be running, ideally without
// hot reload so edits made during a run cannot reload a page mid-test.
const target = process.env.E2E_URL;
const baseURL = target ?? 'http://localhost:5173';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] },
  },
  webServer: target ? undefined : { command: 'npx vite --port 5173 --strictPort', url: baseURL, reuseExistingServer: true, timeout: 60_000 },
});
