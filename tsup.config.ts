import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    'main/main': 'src/main/index.ts',
    'preload/preload': 'src/preload/index.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  sourcemap: true,
  clean: false,
  external: ['electron', 'playwright', 'adm-zip'],
});
