import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LOCKDOWN, Sandbox } from '../sandbox';
import { request } from '../http';
import { dataPath, ensureDir, errorMessage, readJSON, writeJSON } from '../store';
import * as C from '../plugins/crypto';
import lxPreload from './lx-preload.txt';
import type { CustomSourceInfo } from '../../shared/types';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const BOOT = `(function (key) {
  const B = globalThis.__coda_bridge__;
  const st = globalThis.setTimeout.bind(globalThis);
  const sync = (n, a) => { const r = B.sync(n, a); return r.ok ? r.value : null; };
  const deliver = (action, payload) => { try { globalThis.__coda_native__(key, action, payload); } catch (e) {} };
  globalThis.__coda_host__ = {
    call: (k, action, payload) => B.send('lx', [k, action, payload]),
    setTimeout: (k, id, delay) => { if (k === key) st(() => deliver('timer', JSON.stringify(id)), Math.min(Math.max(0, delay), 600000)); },
    md5: (t) => sync('md5', [t]),
    aesEncrypt: (d, k, iv, m) => sync('aes', [d, k, iv, m]),
    rsaEncrypt: (d, k) => sync('rsa', [d, k]),
  };
  globalThis.fetch = undefined;
  B.listen((m) => deliver(m.action, m.payload));
})`;

export class LXRuntime {
  private key = crypto.randomUUID();
  private sb: Sandbox | null = null;
  private calls = new Map<string, { resolve: (u: string) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private reqs = new Map<string, AbortController>();
  private init?: { resolve: (c: Record<string, string[]>) => void; reject: (e: Error) => void };
  onUpdate?: (log: string, url?: string) => void;
  onCrash?: () => void;

  async load(script: string, info: Record<string, string>): Promise<Record<string, string[]>> {
    const sb = new Sandbox({
      sync: (n, a) => this.sync(n, a),
      send: (k, p) => { if (k === 'lx' && p?.[0] === this.key) this.handle(String(p[1]), String(p[2])); },
      crashed: () => { this.close(); this.onCrash?.(); },
    });
    this.sb = sb;
    const ready = new Promise<Record<string, string[]>>((resolve, reject) => { this.init = { resolve, reject }; });
    ready.catch(() => {});
    try {
      await sb.load();
      await sb.run(`${BOOT}(${JSON.stringify(this.key)});${LOCKDOWN}`, 'coda://lx/boot.js');
      await sb.run(lxPreload, 'coda://lx/preload.js');
      await sb.run(`globalThis.__coda_setup__(${JSON.stringify(this.key)}, ${JSON.stringify(info)});`, 'coda://lx/setup.js');
      await sb.run(script, 'coda://lx/script.js');
    } catch (e) {
      this.close();
      throw new Error(`脚本错误：${errorMessage(e)}`);
    }
    const timer = setTimeout(() => this.init?.reject(new Error('脚本未在限定时间内完成初始化')), 12000);
    try { return await ready; } catch (e) { this.close(); throw e; } finally { clearTimeout(timer); this.init = undefined; }
  }

  musicUrl(platform: string, quality: string, musicInfo: any): Promise<string> {
    if (!this.sb) return Promise.reject(new Error('音源脚本未加载'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.calls.delete(id); reject(new Error('音源请求超时')); }, 20000);
      this.calls.set(id, { resolve, reject, timer });
      this.post('call', { id, source: platform, action: 'musicUrl', info: { type: quality, musicInfo } });
    });
  }

  close() {
    this.init?.reject(new Error('音源脚本未加载'));
    for (const r of this.reqs.values()) r.abort();
    this.reqs.clear();
    for (const c of this.calls.values()) { clearTimeout(c.timer); c.reject(new Error('音源脚本未加载')); }
    this.calls.clear();
    this.sb?.destroy();
    this.sb = null;
  }

  private post(action: string, payload: any) { this.sb?.post({ action, payload: JSON.stringify(payload) }); }

  private sync(name: string, a: any[]) {
    const b64 = (s: any) => Buffer.from(String(s ?? ''), 'base64');
    try {
      if (name === 'md5') return crypto.createHash('md5').update(String(a[0])).digest('hex');
      if (name === 'aes') {
        const cbc = String(a[3]).toLowerCase().includes('cbc');
        return C.cipher(b64(a[0]), { algorithm: 'aes', mode: cbc ? 'cbc' : 'ecb', encrypt: true, key: b64(a[1]), iv: cbc ? b64(a[2]) : Buffer.alloc(0), padding: cbc, aad: Buffer.alloc(0), tag: Buffer.alloc(0) }).toString('base64');
      }
      if (name === 'rsa') return C.rsa(b64(a[0]), String(a[1]), 'none').toString('base64');
    } catch {}
    return null;
  }

  private handle(action: string, payload: string) {
    let d: any;
    try { d = JSON.parse(payload) ?? {}; } catch { return; }
    if (action === 'inited') {
      const caps: Record<string, string[]> = {};
      for (const [p, v] of Object.entries<any>(d.sources ?? {})) if (v?.actions?.includes('musicUrl')) caps[p] = v.qualitys ?? [];
      this.init?.resolve(caps);
    } else if (action === 'reply') {
      const c = this.calls.get(d.id);
      if (!c) return;
      this.calls.delete(d.id);
      clearTimeout(c.timer);
      if (d.ok && typeof d.url === 'string') c.resolve(d.url); else c.reject(new Error(d.error || '音源没有返回有效地址'));
    } else if (action === 'request') void this.perform(d);
    else if (action === 'cancel') { this.reqs.get(d.id)?.abort(); this.reqs.delete(d.id); }
    else if (action === 'updateAlert') this.onUpdate?.(String(d.log ?? ''), d.updateUrl ?? undefined);
  }

  private async perform(d: any) {
    const id = String(d.id);
    const headers: Record<string, string> = { 'user-agent': UA };
    for (const [k, v] of Object.entries(d.headers ?? {})) if (v != null) headers[k.toLowerCase()] = String(v);
    let body: Buffer | null = null;
    if (d.body != null) {
      if (typeof d.body === 'string') body = Buffer.from(d.body);
      else { body = Buffer.from(JSON.stringify(d.body)); headers['content-type'] ??= 'application/json'; }
    } else if (d.form || d.formData) {
      const f = d.form || d.formData;
      body = Buffer.from(typeof f === 'string' ? f : Object.entries(f).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&'));
      headers['content-type'] ??= 'application/x-www-form-urlencoded';
    }
    const ac = new AbortController();
    this.reqs.set(id, ac);
    try {
      const res = await request({ url: d.url, method: d.method, headers, body, timeout: d.timeout > 0 ? Math.min(d.timeout, 60000) : 15000, signal: ac.signal, maxBytes: 32 * 1024 * 1024 });
      if (!this.reqs.delete(id)) return;
      const response: any = { statusCode: res.status, statusMessage: res.statusText, headers: res.headers };
      if (d.binary) response.bodyBase64 = res.body.toString('base64'); else response.body = res.body.toString('utf8');
      this.post('response', { id, response });
    } catch (e) {
      if (this.reqs.delete(id)) this.post('response', { id, error: errorMessage(e) });
    }
  }
}

interface Stored { id: string; name: string; version: string; author: string; description: string; homepage: string; enabled: boolean; platforms: Record<string, string[]>; url?: string }

export function scriptHeader(script: string): Record<string, string> {
  const m = /^\s*\/\*([\s\S]*?)\*\//.exec(script);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const t = /@(name|version|author|description|homepage)\s+(.+)/.exec(line);
    if (t) out[t[1]] = t[2].trim().slice(0, 200);
  }
  return out;
}

export class CustomSources {
  private items: Stored[];
  private runtimes = new Map<string, LXRuntime>();
  private status = new Map<string, { status: CustomSourceInfo['status']; error?: string }>();
  onChange: () => void = () => {};
  onToast: (t: string) => void = () => {};

  constructor() { this.items = readJSON(this.file, []); }
  private get file() { return dataPath('CustomSources', 'sources.json'); }
  private scriptPath(id: string) { return dataPath('CustomSources', `${id}.js`); }
  private save() { writeJSON(this.file, this.items); }

  bootstrap() { for (const s of this.items) if (s.enabled) void this.start(s.id); }

  list(): CustomSourceInfo[] {
    return this.items.map((s) => ({ ...s, ...(this.status.get(s.id) ?? { status: 'stopped' as const }) }));
  }

  ready() {
    return this.items.filter((s) => s.enabled && this.runtimes.has(s.id) && this.status.get(s.id)?.status === 'ready')
      .map((s) => ({ id: s.id, name: s.name, platforms: s.platforms, runtime: this.runtimes.get(s.id)! }));
  }

  async importFile(file: string) {
    if (fs.statSync(file).size > 5 * 1024 * 1024) throw new Error('脚本超过 5 MB');
    return this.importScript(fs.readFileSync(file, 'utf8'), path.basename(file, path.extname(file)));
  }

  async importUrl(url: string) {
    const res = await request({ url: url.trim(), timeout: 20000, maxBytes: 5 * 1024 * 1024, headers: { 'user-agent': UA } });
    if (res.status < 200 || res.status >= 300) throw new Error(`下载失败：HTTP ${res.status}`);
    return this.importScript(res.body.toString('utf8'), path.basename(new URL(url).pathname, '.js') || '自定义音源', url);
  }

  async importScript(script: string, fallback: string, url?: string) {
    if (!/\blx\b/.test(script)) throw new Error('这不是 LX Music 自定义音源脚本');
    const h = scriptHeader(script);
    const id = crypto.createHash('sha1').update(script).digest('hex').slice(0, 12);
    if (this.items.some((s) => s.id === id)) throw new Error('这个音源已经导入过了');
    ensureDir(dataPath('CustomSources'));
    fs.writeFileSync(this.scriptPath(id), script);
    this.items.push({ id, name: h.name || fallback, version: h.version || '', author: h.author || '', description: h.description || '', homepage: h.homepage || '', enabled: true, platforms: {}, url });
    this.save();
    await this.start(id);
    return id;
  }

  async start(id: string) {
    const s = this.items.find((x) => x.id === id);
    if (!s) return;
    this.stop(id);
    const rt = new LXRuntime();
    rt.onUpdate = (log) => this.onToast(`${s.name}：${log.slice(0, 120)}`);
    rt.onCrash = () => { this.runtimes.delete(id); this.status.set(id, { status: 'failed', error: '脚本进程已退出' }); this.onChange(); };
    this.runtimes.set(id, rt);
    this.status.set(id, { status: 'starting' });
    this.onChange();
    try {
      const script = fs.readFileSync(this.scriptPath(id), 'utf8');
      const caps = await rt.load(script, { name: s.name, description: s.description, version: s.version, author: s.author, homepage: s.homepage, rawScript: script });
      if (this.runtimes.get(id) !== rt) return;
      s.platforms = caps;
      this.save();
      this.status.set(id, { status: 'ready' });
    } catch (e) {
      if (this.runtimes.get(id) === rt) {
        this.runtimes.delete(id);
        this.status.set(id, { status: 'failed', error: errorMessage(e) });
      }
    }
    this.onChange();
  }

  private stop(id: string) {
    this.runtimes.get(id)?.close();
    this.runtimes.delete(id);
    this.status.delete(id);
  }

  setEnabled(id: string, enabled: boolean) {
    const s = this.items.find((x) => x.id === id);
    if (!s) return;
    s.enabled = enabled;
    this.save();
    if (enabled) void this.start(id); else this.stop(id);
    this.onChange();
  }

  remove(id: string) {
    this.stop(id);
    this.items = this.items.filter((s) => s.id !== id);
    fs.rmSync(this.scriptPath(id), { force: true });
    this.save();
    this.onChange();
  }

  shutdown() { for (const id of [...this.runtimes.keys()]) this.stop(id); }
}
