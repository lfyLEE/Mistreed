import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCKDOWN, Sandbox } from '../sandbox';
import { CodaError, errorMessage } from '../store';
import { getSecret, setSecret } from '../secrets';
import { parseHttpUrl, request, type HttpResponse } from '../http';
import * as decrypt from '../decrypt';
import * as C from './crypto';
import { allows, allowsHost, HOST_VERSION, localized, safeRelative, type Manifest } from './manifest';
import { CookieJar, parseSetCookie, PluginStorage } from './stores';
import type { Capability } from '../../shared/types';
import hostPreload from './host-preload.txt';
import bootstrap from './bootstrap.txt';
import { openPage, openWebSession, pickFile, type PluginPage } from './web';
import { shell } from 'electron';

export const DEFAULT_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

export interface Registration { capabilities: Record<string, Capability>; hasAvailability: boolean }

const u8 = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();

function wrap<T>(code: string, fn: () => T): T {
  try { return fn(); } catch (e: any) { throw e instanceof CodaError ? e : new CodaError(code, errorMessage(e)); }
}

export class PluginRuntime {
  registrations = new Map<string, Registration>();
  storage: PluginStorage;
  cookies: CookieJar;
  onRegistration?: (id: string, r: Registration) => void;
  onLog?: (level: string, msg: string) => void;
  onToast?: (text: string) => void;
  onCrash?: (reason: string) => void;
  isSigningIn: () => boolean = () => false;

  private sandbox: Sandbox | null = null;
  private calls = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private nextCall = 1;
  private files = new Map<string, string>();
  private pages = new Map<string, PluginPage>();
  private abort = new AbortController();
  stopped = false;

  constructor(public manifest: Manifest, public dir: string, dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.storage = new PluginStorage(dataDir);
    this.cookies = new CookieJar(dataDir);
  }

  async start() {
    const script = fs.readFileSync(path.join(this.dir, this.manifest.main), 'utf8');
    const sb = new Sandbox({
      sync: (n, a) => this.sync(n, a),
      send: (k, p) => this.send(k, p),
      crashed: (r) => { this.stop(); this.onCrash?.(r); },
    });
    this.sandbox = sb;
    await sb.load();
    await sb.run(`${bootstrap.trim()}(${JSON.stringify(this.setup())});${LOCKDOWN}`, 'coda://host/bootstrap.js');
    await sb.run(hostPreload, 'coda://host/preload.js');
    try { await sb.run(script, `coda-plugin://${this.manifest.id}/${this.manifest.main}`); }
    catch (e) { throw new CodaError('script', `脚本错误：${errorMessage(e)}`); }
    await this.call(10000, (id) => sb.post({ t: 'activate', id }));
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.sandbox?.post({ t: 'deactivate' });
    for (const c of this.calls.values()) { clearTimeout(c.timer); c.reject(new CodaError('not-running', '插件未运行')); }
    this.calls.clear();
    this.abort.abort();
    for (const p of this.pages.values()) p.close();
    this.pages.clear();
    this.files.clear();
    const sb = this.sandbox;
    this.sandbox = null;
    setTimeout(() => sb?.destroy(), 50);
  }

  has(source: string, cap: string, member?: string) {
    const c = this.registrations.get(source)?.capabilities[cap];
    return !!c && (!member || c.members.includes(member));
  }

  value(source: string, cap: string, name: string) {
    return this.registrations.get(source)?.capabilities[cap]?.values[name];
  }

  streamTimeout(source: string) {
    const d = Number(this.value(source, 'playback.audio@1', 'timeoutMs'));
    return Math.min(d > 0 ? d : 30000, 60000);
  }

  invoke(source: string, cap: string, member: string, args: any[] = [], timeout = 20000): Promise<any> {
    if (this.stopped || !this.sandbox) return Promise.reject(new CodaError('not-running', '插件未运行'));
    const sb = this.sandbox;
    return this.call(timeout, (id) => sb.post({ t: 'invoke', id, source, cap, member, args: JSON.stringify(args) }));
  }

  private call(timeout: number, begin: (id: number) => void) {
    return new Promise<any>((resolve, reject) => {
      const id = this.nextCall++;
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new CodaError('timeout', '插件没有在限定时间内响应'));
      }, timeout);
      this.calls.set(id, { resolve, reject, timer });
      begin(id);
    });
  }

  registerFile(file: string) {
    const h = crypto.randomUUID();
    this.files.set(h, file);
    return h;
  }

  private setup() {
    const sources: Record<string, any> = {};
    for (const s of this.manifest.sources) sources[s.id] = { requires: s.requires };
    const locales: Record<string, any> = {};
    if (this.manifest.locales) {
      const folder = path.join(this.dir, this.manifest.locales);
      try {
        for (const f of fs.readdirSync(folder)) if (f.endsWith('.json')) locales[f.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8'));
      } catch {}
    }
    let deviceId = this.storage.get('__coda.deviceId');
    if (!deviceId) { deviceId = crypto.randomUUID(); this.storage.set('__coda.deviceId', deviceId); }
    const language = 'zh-Hans-CN';
    return {
      pluginID: this.manifest.id, pluginVersion: this.manifest.version, hostVersion: HOST_VERSION,
      sources, language, locales,
      // Plugins only know the two Apple platforms; report the desktop one.
      device: { platform: 'macos', osVersion: os.release(), appVersion: HOST_VERSION, language, deviceId },
    };
  }

  private need(p: string) {
    if (!allows(this.manifest, p)) throw new CodaError('permission-denied', `Permission ${p} is not declared in plugin.json`);
  }

  private secretKey(slot: string) {
    if (!(this.manifest.secrets ?? []).includes(slot)) throw new CodaError('secrets', `Secret slot ${slot} is not declared in plugin.json`);
    return `plugin:${this.manifest.id}`;
  }

  private sync(name: string, a: any[]): any {
    const B = (i: number, l?: string) => wrap('invalid-argument', () => C.bytes(a[i], l));
    switch (name) {
      case 'sources.register': {
        const id = String(a[0]);
        const decl = this.manifest.sources.find((s) => s.id === id);
        if (!decl) throw new CodaError('invalid-source', 'bad registration');
        const caps: Record<string, Capability> = {};
        for (const [cap, e] of Object.entries<any>(a[1]?.capabilities ?? {})) {
          if (!cap.startsWith('x.') && !decl.requires.includes(cap)) continue;
          caps[cap] = { members: (e?.members ?? []).map(String), values: e?.values ?? {} };
        }
        const r = { capabilities: caps, hasAvailability: a[1]?.hasAvailability === true };
        this.registrations.set(id, r);
        this.onRegistration?.(id, r);
        return undefined;
      }
      case 'zlib.inflate': return u8(wrap('invalid-argument', () => C.inflate(B(0), String(a[1] ?? 'zlib'))));
      case 'zlib.deflate': return u8(wrap('invalid-argument', () => C.deflate(B(0), String(a[1] ?? 'zlib'))));
      case 'hash': return u8(wrap('invalid-argument', () => C.digest(String(a[0]), B(1))));
      case 'hmac': return u8(wrap('invalid-argument', () => C.hmac(String(a[0]), B(1, 'key'), B(2))));
      case 'cipher': {
        const o = a[0] ?? {};
        return u8(wrap('crypto', () => C.cipher(C.bytes(o.data), {
          algorithm: String(o.algorithm ?? 'aes'), mode: String(o.mode ?? 'cbc'), encrypt: o.encrypt !== false,
          padding: o.padding !== false, key: C.bytes(o.key, 'key'), iv: C.bytes(o.iv), aad: C.bytes(o.aad), tag: C.bytes(o.tag),
        })));
      }
      case 'rsa': return u8(wrap('crypto', () => C.rsa(B(0), String(a[1] ?? ''), String(a[2] ?? 'pkcs1'))));
      case 'random': return u8(crypto.randomBytes(Math.max(0, Math.min(Number(a[0]) | 0, 1 << 16))));
      case 'uuid': return crypto.randomUUID();
      case 'decrypt.schemes': return decrypt.schemes;
      case 'decrypt.lyrics': return wrap('decrypt', () => decrypt.decryptLyrics(String(a[0]), String(a[1])));
      case 'decrypt.lrcxFactors': return decrypt.lrcxFactors(String(a[0] ?? ''));
      case 'decrypt.lrcxTiming': return decrypt.lrcxWordTiming(Math.trunc(Number(a[0]) || 0), Math.trunc(Number(a[1]) || 0), Number(a[2]) || 11);
      case 'cookies.list': this.need('net'); return this.cookies.list(a[0]);
      case 'cookies.set': {
        this.need('net');
        const c = a[0];
        if (!c || typeof c.name !== 'string' || typeof c.domain !== 'string') throw new CodaError('invalid-argument', 'cookie needs name and domain');
        this.cookies.put({ name: c.name, value: String(c.value ?? ''), domain: c.domain, path: c.path || '/', expires: typeof c.expires === 'number' ? c.expires : undefined });
        return undefined;
      }
      case 'cookies.remove': this.need('net'); this.cookies.remove(a[0], a[1]); return undefined;
      case 'multipart': return wrap('invalid-argument', () => multipart(a[0]));
      case 'storage.get': this.need('storage'); return this.storage.get(String(a[0]));
      case 'storage.set': {
        this.need('storage');
        const k = String(a[0]);
        if (k.startsWith('__coda.')) throw new CodaError('invalid-argument', 'reserved key');
        wrap('storage-full', () => this.storage.set(k, a[1] == null ? undefined : JSON.parse(String(a[1]))));
        return undefined;
      }
      case 'storage.keys': this.need('storage'); return this.storage.keys().filter((k) => !k.startsWith('__coda.'));
      case 'secrets.get': {
        this.need('secrets');
        return getSecret<Record<string, string>>(this.secretKey(String(a[0])), {})[String(a[0])] ?? null;
      }
      case 'secrets.set': {
        this.need('secrets');
        const slot = String(a[0]);
        const key = this.secretKey(slot);
        const all = { ...getSecret<Record<string, string>>(key, {}) };
        if (a[1] == null) delete all[slot];
        else {
          if (Buffer.byteLength(String(a[1])) > 64 * 1024) throw new CodaError('secrets', 'Secret is larger than 64 KB');
          all[slot] = String(a[1]);
        }
        setSecret(key, all);
        return undefined;
      }
      case 'secrets.legacy': throw new CodaError('secrets', `Secret slot ${a[0]} is not declared in plugin.json`);
      case 'ui.toast': this.onToast?.(`${localized(this.manifest.name)}：${String(a[0]).slice(0, 200)}`); return undefined;
      default: throw new CodaError('unsupported', `Unknown host function ${name}`);
    }
  }

  private send(kind: string, p: any) {
    if (kind === 'log') { this.onLog?.(String(p[0]), String(p[1])); return; }
    if (kind === 'settle') {
      const [id, ok, value] = p;
      const c = this.calls.get(id);
      if (!c) return;
      this.calls.delete(id);
      clearTimeout(c.timer);
      if (ok) {
        try { c.resolve(JSON.parse(String(value))); } catch { c.resolve(null); }
      } else c.reject(new CodaError(String(value?.code ?? 'script'), String(value?.message ?? '插件出错'), value?.details ?? undefined));
      return;
    }
    if (kind === 'async') {
      const [name, id, args] = p;
      this.async(String(name), id, Array.isArray(args) ? args : []).then(
        (value) => this.sandbox?.post({ t: 'settle', id, ok: true, value: value ?? null }),
        (e: any) => this.sandbox?.post({ t: 'settle', id, ok: false, value: { code: e instanceof CodaError ? e.code : 'network', message: errorMessage(e) } }),
      );
    }
  }

  private async async(name: string, id: number, a: any[]): Promise<any> {
    switch (name) {
      case 'net.fetch': {
        this.need('net');
        const o = a[0] ?? {};
        const body = a[1] == null ? null : wrap('invalid-argument', () => C.bytes(a[1]));
        return this.fetch(o, body);
      }
      case 'net.upload': {
        this.need('net');
        const o = a[0] ?? {};
        const file = this.file(o.file);
        const size = fs.statSync(file).size;
        const offset = Math.max(0, Number(o.offset) || 0);
        const length = Number(o.length) >= 0 ? Number(o.length) : size - offset;
        const data = await readRange(file, offset, length);
        this.sandbox?.post({ t: 'progress', id, done: 0, total: data.length });
        const res = await this.fetch({ ...o, method: o.method === 'GET' ? 'POST' : o.method, timeout: o.timeout || 120000, redirect: 'manual' }, data);
        this.sandbox?.post({ t: 'progress', id, done: data.length, total: data.length });
        return res;
      }
      case 'files.pick': {
        this.need('files.pick');
        const f = await pickFile(a[0]?.types ?? ['audio'], localized(this.manifest.name));
        return f ? this.registerFile(f) : null;
      }
      case 'files.describe': return describeFile(this.file(a[0]));
      case 'files.read': {
        const file = this.file(a[0]);
        const req = Number(a[2] ?? -1);
        const len = req < 0 ? 4 * 1024 * 1024 : Math.min(req, 16 * 1024 * 1024);
        return u8(await readRange(file, Math.max(0, Number(a[1]) || 0), len));
      }
      case 'ui.webSession': {
        this.need('ui.web');
        const o = a[0] ?? {};
        wrap('invalid-argument', () => parseHttpUrl(o.url));
        return openWebSession(o, localized(this.manifest.name));
      }
      case 'ui.openPage': {
        this.need('ui.web');
        const o = a[0] ?? {};
        const url = wrap('invalid-argument', () => parseHttpUrl(o.url));
        if (url.protocol !== 'https:') throw new CodaError('invalid-argument', 'openPage needs an https url');
        const hosts: string[] = (o.fetchHosts ?? []).map((h: any) => String(h).toLowerCase());
        for (const h of [url.hostname, ...hosts]) if (!allowsHost(this.manifest, h)) throw new CodaError('permission-denied', `Host ${h} is not listed in plugin.json hosts`);
        const page = openPage(url, o.userAgent, new Set(hosts), this.manifest, () => this.isSigningIn());
        try { await page.load(); } catch (e) { page.close(); throw e; }
        if (this.stopped) { page.close(); throw new CodaError('not-running', '插件未运行'); }
        const h = crypto.randomUUID();
        this.pages.set(h, page);
        return h;
      }
      case 'page.load': case 'page.evaluate': case 'page.runScript': case 'page.cookies': case 'page.show': case 'page.hide': case 'page.close': {
        const page = this.pages.get(String(a[0]));
        if (!page) throw new CodaError('cancelled', 'The page is closed');
        switch (name) {
          case 'page.load': await page.load(); return null;
          case 'page.evaluate': return page.evaluate(String(a[1] ?? ''), a[2] && typeof a[2] === 'object' ? a[2] : {});
          case 'page.runScript': {
            const p = String(a[1] ?? '');
            if (!safeRelative(p) || !p.endsWith('.js')) throw new CodaError('invalid-argument', 'Bad script path');
            await page.runScript(fs.readFileSync(path.join(this.dir, p), 'utf8'));
            return null;
          }
          case 'page.cookies': return page.cookies();
          case 'page.show': page.show(a[1] ? String(a[1]) : undefined); return null;
          case 'page.hide': page.hide(); return null;
          default: this.pages.delete(String(a[0])); page.close(); return null;
        }
      }
      case 'ui.openExternal': {
        const url = wrap('invalid-argument', () => parseHttpUrl(a[0]));
        await shell.openExternal(url.toString());
        return null;
      }
      default: throw new CodaError('unsupported', `Unknown host function ${name}`);
    }
  }

  private file(h: any) {
    const f = this.files.get(String(h));
    if (!f) throw new CodaError('invalid-argument', 'Unknown file handle');
    return f;
  }

  private async fetch(o: any, body: Buffer | null) {
    const url = wrap('invalid-argument', () => parseHttpUrl(o.url));
    if (!allowsHost(this.manifest, url.hostname)) throw new CodaError('permission-denied', `Host ${url.hostname} is not listed in plugin.json hosts`);
    const headers: Record<string, string> = { 'user-agent': o.userAgent || DEFAULT_UA };
    for (const [k, v] of Object.entries(o.headers ?? {})) headers[k.toLowerCase()] = String(v);
    const useCookies = o.cookies !== false;
    const timeout = Number(o.timeout) > 0 ? Math.min(Number(o.timeout), 120000) : 20000;
    const redirect = o.redirect === 'manual' || o.redirect === 'error' ? o.redirect : 'follow';
    let res: HttpResponse;
    try {
      res = await request({
        url: url.toString(), method: o.method, headers, body, timeout, redirect, signal: this.abort.signal,
        allowRedirect: (u) => allowsHost(this.manifest, u.hostname),
        cookieFor: useCookies ? (u) => this.cookies.header(u) : undefined,
        onCookies: useCookies ? (list, u) => { for (const s of list) { const c = parseSetCookie(s, u); if (c) this.cookies.put(c); } } : undefined,
      });
    } catch (e) {
      throw new CodaError('network', errorMessage(e));
    }
    return {
      status: res.status, statusText: res.statusText, url: res.url, headers: res.headers,
      setCookies: res.setCookies.map((c) => c.split(';')[0].trim()), redirected: res.redirected, body: u8(res.body),
    };
  }
}

function multipart(fields: any[]) {
  const boundary = `----CodaBoundary${crypto.randomUUID().replace(/-/g, '')}`;
  const parts: Buffer[] = [];
  for (const f of fields ?? []) {
    if (!f || f.name == null) throw new Error('multipart field needs name and value');
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"`;
    if (f.filename != null) head += `; filename="${f.filename}"`;
    head += '\r\n';
    if (f.contentType != null) head += `Content-Type: ${f.contentType}\r\n`;
    parts.push(Buffer.from(`${head}\r\n`), C.bytes(f.value), Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: u8(Buffer.concat(parts)), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function readRange(file: string, offset: number, length: number) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const n = Math.max(0, Math.min(length, size - offset));
    const buf = Buffer.alloc(n);
    await fh.read(buf, 0, n, offset);
    return buf;
  } finally { await fh.close(); }
}

const AUDIO_EXT = new Set(['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'ape', 'wma', 'aiff']);
async function describeFile(file: string) {
  const hash = crypto.createHash('md5');
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) { hash.update(chunk); size += chunk.length; }
  const ext = path.extname(file).slice(1).toLowerCase();
  const info: Record<string, any> = { name: path.basename(file), extension: ext, size, md5: hash.digest('hex'), isAudio: AUDIO_EXT.has(ext) };
  if (info.isAudio) {
    const base = path.basename(file, path.extname(file));
    const [artist, title] = base.includes(' - ') ? base.split(' - ', 2) : [undefined, base];
    info.title = title;
    if (artist) info.artist = artist;
  }
  return info;
}
