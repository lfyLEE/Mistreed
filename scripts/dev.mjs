import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { createServer } from 'vite';
import electron from 'electron';
import { mainBuild } from './build-main.mjs';

await build(mainBuild);
const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: { ...process.env, CODA_DEV_URL: 'http://localhost:5199' },
});
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
