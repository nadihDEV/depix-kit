import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./', import.meta.url)),
      'server-only': fileURLToPath(new URL('./test/server-only.ts', import.meta.url)),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['../../tools/no-egress.ts'],
    coverage: {
      provider: 'v8',
      include: ['lib/view.ts', 'lib/config.ts', 'lib/utils.ts', 'lib/pt.ts'],
      thresholds: { lines: 85, branches: 80, functions: 85, statements: 85 },
    },
  },
});
