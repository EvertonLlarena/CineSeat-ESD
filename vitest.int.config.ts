import { defineConfig } from 'vitest/config';

// Integration tests against the infrastructure in docker-compose.test.yml.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.int.test.ts', 'services/*/test/**/*.int.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
