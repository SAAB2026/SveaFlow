import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  use: {
    baseURL: 'http://127.0.0.1:5197',
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: { command: 'npx vite --port 5197 --strictPort --host 127.0.0.1', url: 'http://127.0.0.1:5197', reuseExistingServer: true, timeout: 60_000 },
});
