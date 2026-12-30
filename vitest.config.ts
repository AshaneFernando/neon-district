import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { testTimeout: 30_000, include: ['shared/test/**/*.test.ts', 'client/test/**/*.test.ts', 'server/test/**/*.test.ts'] } });
