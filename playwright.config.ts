import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  use: { baseURL: 'http://localhost:5219', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npx vite --port 5219 --strictPort', url: 'http://localhost:5219', reuseExistingServer: true, timeout: 60_000 },
});
