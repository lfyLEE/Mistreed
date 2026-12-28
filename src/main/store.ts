import fs from 'node:fs';
import path from 'node:path';

let root = '';
const pending = new Map<string, () => void>();

export function initStore(dir: string) {
  root = dir;
  fs.mkdirSync(dir, { recursive: true });
}

export function dataPath(...parts: string[]) {
  return path.join(root, ...parts);
}

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJSON<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeFileAtomic(file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function writeJSON(file: string, value: unknown) {
  writeFileAtomic(file, JSON.stringify(value));
}

/** Coalesces frequent writes of one file. */
export function writeLater(file: string, value: () => unknown, delay = 400) {
  const key = file;
  if (pending.has(key)) return;
  const flush = () => {
    clearTimeout(timer);
    pending.delete(key);
    try { writeJSON(file, value()); } catch (e) { console.error('write failed', file, e); }
  };
  const timer = setTimeout(flush, delay);
  pending.set(key, flush);
}

export function cancelLater(file: string) {
  const flush = pending.get(file);
  if (flush) flush();
}

export function flushAll() {
  for (const flush of [...pending.values()]) flush();
}

export class CodaError extends Error {
  constructor(public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as any).cause;
    if (e.message === 'fetch failed' && cause) return `网络错误：${cause.code || cause.message}`;
    if (e.name === 'TimeoutError') return '请求超时';
    return e.message;
  }
  return String(e);
}
