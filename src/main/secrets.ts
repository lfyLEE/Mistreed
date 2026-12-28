import fs from 'node:fs';
import { safeStorage } from 'electron';
import { dataPath, writeFileAtomic } from './store';

/** Credentials encrypted with the OS keychain / DPAPI through Electron safeStorage. */
let cache: Record<string, any> | null = null;

function file() { return dataPath('secrets.bin'); }

function load(): Record<string, any> {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(file());
    const text = raw.subarray(0, 5).toString() === 'plain' ? raw.subarray(5).toString('utf8') : safeStorage.decryptString(raw);
    cache = JSON.parse(text);
  } catch (e: any) {
    if (e?.code !== 'ENOENT') {
      // Keep the unreadable file instead of overwriting it.
      try { fs.renameSync(file(), `${file()}.unreadable-${Date.now()}`); } catch {}
    }
    cache = {};
  }
  return cache!;
}

function save() {
  const text = JSON.stringify(cache ?? {});
  if (safeStorage.isEncryptionAvailable()) writeFileAtomic(file(), safeStorage.encryptString(text));
  else writeFileAtomic(file(), Buffer.concat([Buffer.from('plain'), Buffer.from(text)]));
}

export function getSecret<T>(key: string, fallback: T): T {
  const v = load()[key];
  return v === undefined ? fallback : v;
}

export function setSecret(key: string, value: unknown) {
  const all = load();
  if (value === undefined || value === null) delete all[key];
  else all[key] = value;
  save();
}
