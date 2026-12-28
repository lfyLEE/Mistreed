import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';

export const mainBuild = {
  entryPoints: {
    main: 'src/main/main.ts',
    preload: 'src/preload/preload.ts',
    sandbox: 'src/preload/sandbox.ts',
    page: 'src/preload/page.ts',
  },
  outdir: 'dist-electron',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  loader: { '.js': 'js', '.txt': 'text' },
  sourcemap: false,
  logLevel: 'warning',
  plugins: [{ name: 'icon', setup(b) { b.onEnd(() => copyFileSync('build/icon.png', 'dist-electron/icon.png')); } }],
};

if (process.argv[1]?.endsWith('build-main.mjs')) await build(mainBuild);
