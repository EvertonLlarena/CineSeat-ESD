import { defineConfig } from 'vitest/config';

// Unit tests only. Tests that need Postgres, Redis or RabbitMQ end in .int.test.ts.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'services/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
  },
});
