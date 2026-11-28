import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Server tests run on their own: `npx vitest run --config server/vitest.config.ts`.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: { environment: 'node', include: ['**/*.test.ts'] },
});
