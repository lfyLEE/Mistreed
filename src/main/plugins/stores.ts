import path from 'node:path';
import { readJSON, writeLater } from '../store';

export interface Cookie { name: string; value: string; domain: string; path: string; expires?: number; secure?: boolean }

const bare = (d: string) => d.toLowerCase().replace(/^\.+/, '');

export function parseSetCookie(header: string, url: URL): Cookie | null {
  const [pair, ...attrs] = header.split(';');
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const c: Cookie = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: url.hostname, path: '/' };
  let maxAge: number | undefined;
  for (const a of attrs) {
    const i = a.indexOf('=');
    const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
    const v = i < 0 ? '' : a.slice(i + 1).trim();
    if (k === 'domain' && v) {
      const d = bare(v);
      if (url.hostname !== d && !url.hostname.endsWith(`.${d}`)) return null;
      c.domain = `.${d}`;
    } else if (k === 'path' && v.startsWith('/')) c.path = v;
    else if (k === 'expires') { const t = Date.parse(v); if (!Number.isNaN(t)) c.expires = t; }
    else if (k === 'max-age' && /^-?\d+$/.test(v)) maxAge = Number(v);
    else if (k === 'secure') c.secure = true;
  }
  if (maxAge !== undefined) c.expires = Date.now() + maxAge * 1000;
  return c;
}

const expired = (c: Cookie) => c.expires !== undefined && c.expires < Date.now();

export class CookieJar {
  private file: string;
  private cookies: Cookie[];
  constructor(dir: string) {
    this.file = path.join(dir, 'cookies.json');
    this.cookies = readJSON<Cookie[]>(this.file, []).filter((c) => !expired(c));
  }
  private save() { writeLater(this.file, () => this.cookies); }
  header(url: URL): string | undefined {
    const host = url.hostname.toLowerCase();
    const list = this.cookies.filter((c) => {
      const d = bare(c.domain);
      return (host === d || host.endsWith(`.${d}`)) && !expired(c) && (!c.secure || url.protocol === 'https:') && (url.pathname || '/').startsWith(c.path);
    });
    return list.length ? list.map((c) => `${c.name}=${c.value}`).join('; ') : undefined;
  }
  put(c: Cookie) {
    this.cookies = this.cookies.filter((x) => !(x.name === c.name && bare(x.domain) === bare(c.domain) && x.path === c.path));
    if (!expired(c)) this.cookies.push(c);
    this.save();
  }
  list(domain?: string | null) {
    const d = domain?.toLowerCase();
    return this.cookies.filter((c) => {
      if (expired(c)) return false;
      if (!d) return true;
      const own = bare(c.domain);
      return own === d || d.endsWith(`.${own}`) || own.endsWith(`.${d}`);
    }).map(({ secure, ...c }) => c);
  }
  remove(name?: string | null, domain?: string | null) {
    this.cookies = this.cookies.filter((c) => !((name == null || c.name === name) && (domain == null || bare(c.domain) === bare(domain))));
    this.save();
  }
}

export class PluginStorage {
  private file: string;
  private values: Record<string, any>;
  constructor(dir: string) {
    this.file = path.join(dir, 'storage.json');
    this.values = readJSON(this.file, {});
  }
  has(k: string) { return Object.prototype.hasOwnProperty.call(this.values, k); }
  get(k: string) { return this.has(k) ? this.values[k] : undefined; }
  keys() { return Object.keys(this.values).sort(); }
  set(k: string, v: any) {
    const next = { ...this.values };
    if (v === undefined) delete next[k]; else next[k] = v;
    if (Buffer.byteLength(JSON.stringify(next)) > 4 * 1024 * 1024) throw new Error('storage is full (4 MB)');
    this.values = next;
    writeLater(this.file, () => this.values);
  }
}
