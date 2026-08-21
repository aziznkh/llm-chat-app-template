import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // node:sqlite still prints an experimental warning; keep it out of output.
    silent: false,
  },
});
