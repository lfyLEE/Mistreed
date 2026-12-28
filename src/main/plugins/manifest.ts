import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

/** The Coda host version plugins are checked against. */
export const HOST_VERSION = '0.1.7';

export const HOST_CAPABILITIES = new Set([
  'search@1', 'songs@1', 'playback.audio@1', 'reports@1', 'lyrics@1', 'auth@1', 'library@1', 'catalog@1',
  'recommendations@1', 'explore@1', 'mutations@1', 'covers@1',
  'coda.home@1', 'coda.charts@1', 'coda.browse@1', 'coda.comments@1', 'coda.cloud@1', 'coda.stats@1',
  'coda.settingsSync@1',
]);
export const PERMISSIONS = new Set(['net', 'storage', 'secrets', 'ui.web', 'files.pick']);

export type Text = string | Record<string, string>;
export function localized(t: Text | undefined): string {
  if (!t) return '';
  if (typeof t === 'string') return t;
  return t['zh-Hans'] ?? t['zh-CN'] ?? t.zh ?? Object.entries(t).find(([k]) => k.startsWith('zh'))?.[1] ?? t.en ?? Object.values(t)[0] ?? '';
}

export interface ManifestSource {
  id: string;
  name: Text;
  shortName?: Text;
  mark?: { image?: string; glyph?: string; palette?: string[] };
  requires: string[];
  enableNotice?: Text;
}

export interface Manifest {
  coda: number;
  id: string;
  name: Text;
  version: string;
  author?: string;
  description?: Text;
  main: string;
  host?: string;
  locales?: string;
  permissions?: string[];
  hosts?: string[];
  secrets?: string[];
  sources: ManifestSource[];
  legacy?: Record<string, { keychain?: string[] }>;
  updateURL?: string;
}

export function parseVersion(v: string): number[] | null {
  const core = String(v ?? '').trim().split('-')[0];
  const parts = core.split('.');
  if (parts.length < 1 || parts.length > 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const n = parts.map(Number);
  while (n.length < 3) n.push(0);
  return n;
}

export function compareVersion(a: string, b: string): number {
  const x = parseVersion(a) ?? [0, 0, 0];
  const y = parseVersion(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function satisfies(version: string, range: string): boolean {
  for (const term of range.split(' ').filter(Boolean)) {
    if (term === '*') continue;
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(term);
    if (!m || !parseVersion(m[2])) return false;
    const c = compareVersion(version, m[2]);
    const ok = { '>=': c >= 0, '<=': c <= 0, '>': c > 0, '<': c < 0, '=': c === 0 }[m[1] ?? '='] ?? false;
    if (!ok) return false;
  }
  return true;
}

export function safeRelative(p: string): boolean {
  if (!p || p.startsWith('/') || p.includes('\\') || /^[a-zA-Z]:/.test(p)) return false;
  return !p.split('/').some((s) => s === '..');
}

export function validateManifest(m: Manifest) {
  if (!m || typeof m !== 'object') throw new Error('plugin.json 无效');
  if (m.coda !== 1) throw new Error(`插件格式版本 ${m.coda} 不受支持`);
  if (!/^[a-z0-9-]{1,64}$/.test(m.id ?? '')) throw new Error(`插件 id 无效：${m.id}`);
  if (!parseVersion(m.version)) throw new Error(`版本号无效：${m.version}`);
  if (typeof m.main !== 'string' || !safeRelative(m.main) || m.main.includes('..') || !m.main.endsWith('.js')) throw new Error('插件入口文件无效');
  if (m.locales && !safeRelative(m.locales)) throw new Error('locales 路径无效');
  if (!Array.isArray(m.sources) || !m.sources.length) throw new Error('插件没有声明任何平台或音源');
  const seen = new Set<string>();
  for (const s of m.sources) {
    if (!/^[a-z0-9._-]{1,64}$/.test(s.id ?? '')) throw new Error(`平台 id 无效：${s.id}`);
    if (seen.has(s.id)) throw new Error(`平台 id 重复：${s.id}`);
    seen.add(s.id);
    for (const c of s.requires ?? []) if (!HOST_CAPABILITIES.has(c)) throw new Error(`当前版本的 Mistreed 不支持能力 ${c}`);
    s.requires ??= [];
  }
  for (const p of m.permissions ?? []) if (!PERMISSIONS.has(p)) throw new Error(`未知的权限：${p}`);
  if (m.host && !satisfies(HOST_VERSION, m.host)) throw new Error(`需要 Coda 插件宿主版本 ${m.host}`);
}

export function allowsHost(m: Manifest, host: string): boolean {
  const h = host.toLowerCase();
  return (m.hosts ?? []).some((raw) => {
    const p = raw.toLowerCase();
    if (p === '*') return true;
    if (p.startsWith('*.')) {
      const base = p.slice(2);
      return h === base || h.endsWith(`.${base}`);
    }
    return h === p;
  });
}

export const allows = (m: Manifest, perm: string) => (m.permissions ?? []).includes(perm);

export const ARCHIVE_LIMIT = 32 * 1024 * 1024;
export const sha256 = (d: Buffer | string | Uint8Array) => crypto.createHash('sha256').update(d).digest('hex');

export function extractArchive(data: Buffer, dir: string) {
  if (data.length > ARCHIVE_LIMIT) throw new Error('插件包超过 32 MB');
  let total = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(data), {
      filter: (f) => {
        if (f.name.endsWith('/') || f.name.startsWith('__MACOSX/')) return false;
        total += f.originalSize;
        if (total > ARCHIVE_LIMIT * 2) throw new Error('插件包超过 32 MB');
        return true;
      },
    });
  } catch (e: any) {
    throw new Error(e?.message?.includes('32 MB') ? e.message : '不是有效的插件包');
  }
  const names = Object.keys(entries);
  let prefix = '';
  if (!names.includes('plugin.json')) {
    const tops = new Set(names.filter((n) => n.includes('/')).map((n) => n.split('/')[0]));
    const [top] = [...tops];
    if (tops.size === 1 && names.includes(`${top}/plugin.json`)) prefix = `${top}/`;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    if (!safeRelative(rel)) throw new Error(`插件包含有不安全的路径：${name}`);
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entries[name]);
  }
}

export function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`插件包含有不安全的路径：${e.name}`);
    if (e.isDirectory()) out.push(...listFiles(full, base));
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

export function packageDigest(dir: string): string {
  const lines = listFiles(dir).filter((r) => r !== 'coda.sig.json')
    .map((r) => `${r}\0${sha256(fs.readFileSync(path.join(dir, r)))}`).sort();
  return sha256(lines.join('\n'));
}

export function verifiedSigner(dir: string, digest: string): string | undefined {
  try {
    const sig = JSON.parse(fs.readFileSync(path.join(dir, 'coda.sig.json'), 'utf8'));
    const raw = Buffer.from(sig.publicKey, 'base64');
    if (raw.length !== 32) return undefined;
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(digest, 'utf8'), key, Buffer.from(sig.signature, 'base64')) ? sig.publicKey : undefined;
  } catch {
    return undefined;
  }
}
