import { build } from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts')).map((f) => `tests/${f}`);
const outdir = '.test-build';
rmSync(outdir, { recursive: true, force: true });
await build({ entryPoints: files, outdir, bundle: true, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' }, loader: { '.txt': 'text' }, logLevel: 'warning' });
const result = spawnSync(process.execPath, ['--test', ...readdirSync(outdir).map((f) => `${outdir}/${f}`)], { stdio: 'inherit' });
rmSync(outdir, { recursive: true, force: true });
process.exit(result.status ?? 1);
