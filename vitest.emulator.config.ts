import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['**/*.emulator.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
