import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests for the repo's own scripts (not a workspace package).
export default defineConfig({
  root: dirname(fileURLToPath(import.meta.url)),
  // These tests start node over the built package: seconds on a busy runner, past the 5 s default.
  test: { include: ['**/*.test.mjs'], exclude: ['fixtures/**', '**/node_modules/**'], testTimeout: 60_000 },
});
