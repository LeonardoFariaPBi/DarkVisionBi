import { defineConfig } from 'vitest/config';

// Unit tests run in node against the pure core modules (no DOM, no engine).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});