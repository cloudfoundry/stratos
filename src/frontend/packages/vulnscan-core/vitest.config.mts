import { defineConfig } from 'vitest/config';
import { join } from 'path';

// Framework-free package: no Angular plugin and no workspace TestBed setup.
export default defineConfig({
  test: {
    root: join(import.meta.dirname),
    name: 'vulnscan-core',
    globals: false,
    environment: 'happy-dom',
    pool: 'forks',
    maxWorkers: 3,
    isolate: true,
    include: ['src/**/*.spec.ts'],
    exclude: ['node_modules', 'dist', 'out-tsc'],
    reporters: ['default'],
  },
});
