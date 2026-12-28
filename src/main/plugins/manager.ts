import { net } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cancelLater, CodaError, dataPath, ensureDir, errorMessage, readJSON, writeJSON } from '../store';
import { setSecret } from '../secrets';
import { request } from '../http';
import { ARCHIVE_LIMIT, compareVersion, extractArchive, listFiles, localized, packageDigest, sha256, validateManifest, verifiedSigner, type Manifest } from './manifest';
import { PluginRuntime } from './runtime';
import type { IndexEntry, PlatformInfo, PluginIndex, PluginInfo, SourceState, StagedInfo } from '../../shared/types';

interface Installed {
  manifest: Manifest;
  digest: string;
  origin: string;
  installedAt: number;
  pinnedKey?: string;
  signedBy?: string;
  approvedDigest?: string;
  devDir?: string;
}

interface Registry { plugins: Installed[]; states: Record<string, SourceState>; indexes: PluginIndex[] }
interface Staged { manifest: Manifest; dir: string; digest: string; origin: string; signer?: string }

export class PluginManager {
  private reg: Registry;
  private runtimes = new Map<string, PluginRuntime>();
  private status = new Map<string, { status: PluginInfo['status']; error?: string }>();
  private staged = new Map<string, Staged>();
  private updates = new Map<string, { version: string; url: string; sha256?: string }>();
  logs = new Map<string, { at: number; level: string; message: string }[]>();
  signingIn = new Set<string>();
  onChange: () => void = () => {};
  onToast: (t: string) => void = () => {};
  onSourceReady: (source: string) => void = () => {};

  constructor() {
    this.reg = { plugins: [], states: {}, indexes: [], ...readJSON<Partial<Registry>>(this.file, {}) };
    fs.rmSync(dataPath('PluginStaging'), { recursive: true, force: true });
  }

  private get file() { return dataPath('plugins.json'); }
  private save() { writeJSON(this.file, { ...this.reg, plugins: this.reg.plugins.filter((p) => !p.devDir) }); }
  private pkg(p: Installed) { return p.devDir ?? dataPath('Plugins', p.manifest.id); }
  private find(id: string) {
    const p = this.reg.plugins.find((x) => x.manifest.id === id);
    if (!p) throw new Error('没有找到这个插件');
    return p;
  }

  async bootstrap() {
    const dev = process.env.CODA_PLUGIN_DEV_DIR;
    if (dev && fs.existsSync(dev)) {
      const dirs = fs.existsSync(path.join(dev, 'plugin.json')) ? [dev] : fs.readdirSync(dev).map((d) => path.join(dev, d)).filter((d) => fs.existsSync(path.join(d, 'plugin.json')));
      for (const d of dirs) {
        try {
          const manifest = JSON.parse(fs.readFileSync(path.join(d, 'plugin.json'), 'utf8'));
          validateManifest(manifest);
          this.reg.plugins = this.reg.plugins.filter((p) => p.manifest.id !== manifest.id);
          this.reg.plugins.push({ manifest, digest: 'dev', approvedDigest: 'dev', origin: `开发目录：${d}`, installedAt: Date.now(), devDir: d });
          for (const s of manifest.sources) this.reg.states[s.id] ??= 'enabled';
        } catch (e) { console.error('dev plugin', d, e); }
      }
    }
    await Promise.all(this.reg.plugins.filter((p) => p.approvedDigest === p.digest && this.inUse(p)).map((p) => this.start(p.manifest.id)));
  }

  private inUse(p: Installed) { return p.manifest.sources.some((s) => this.state(s.id) !== 'disabled'); }
  state(source: string): SourceState { return this.reg.states[source] ?? 'disabled'; }

  async start(id: string) {
    const p = this.find(id);
    if (p.approvedDigest !== p.digest || this.runtimes.has(id)) return;
    const dir = this.pkg(p);
    if (!p.devDir && packageDigest(dir) !== p.digest) {
      this.status.set(id, { status: 'failed', error: '插件文件已被修改，请重新安装' });
      this.onChange();
      return;
    }
    const rt = new PluginRuntime(p.manifest, dir, dataPath('PluginData', id));
    rt.onLog = (l, m) => this.log(id, l, m);
    rt.onToast = (t) => this.onToast(t);
    rt.isSigningIn = () => this.signingIn.has(id);
    rt.onCrash = (r) => { this.runtimes.delete(id); this.status.set(id, { status: 'failed', error: `插件进程已退出（${r}）` }); this.onChange(); };
    this.runtimes.set(id, rt);
    this.status.set(id, { status: 'starting' });
    this.onChange();
    try {
      await rt.start();
      if (this.runtimes.get(id) !== rt) return;
      this.status.set(id, { status: 'running' });
      rt.onRegistration = () => this.onChange();
      for (const s of rt.registrations.keys()) if (this.state(s) !== 'disabled') this.onSourceReady(s);
    } catch (e) {
      if (this.runtimes.get(id) === rt) {
        rt.stop();
        this.runtimes.delete(id);
        this.status.set(id, { status: 'failed', error: errorMessage(e) });
        this.log(id, 'error', errorMessage(e));
      }
    }
    this.onChange();
  }

  stop(id: string) {
    this.runtimes.get(id)?.stop();
    this.runtimes.delete(id);
    this.status.set(id, { status: 'stopped' });
  }

  async restart(id: string) { this.stop(id); await this.start(id); }
  shutdown() { for (const rt of this.runtimes.values()) rt.stop(); this.runtimes.clear(); }

  private log(id: string, level: string, message: string) {
    const list = this.logs.get(id) ?? [];
    list.push({ at: Date.now(), level, message: message.slice(0, 2000) });
    if (list.length > 200) list.splice(0, list.length - 200);
    this.logs.set(id, list);
  }

  runtime(source: string): PluginRuntime | undefined {
    if (this.state(source) === 'disabled') return undefined;
    for (const [id, rt] of this.runtimes) if (this.status.get(id)?.status === 'running' && rt.registrations.has(source)) return rt;
    return undefined;
  }

  require(source: string): PluginRuntime {
    const rt = this.runtime(source);
    if (!rt) throw new CodaError('not-running', '该平台的插件未启用');
    return rt;
  }

  platforms(): PlatformInfo[] {
    const out: PlatformInfo[] = [];
    for (const [id, rt] of this.runtimes) {
      if (this.status.get(id)?.status !== 'running') continue;
      for (const s of rt.manifest.sources) {
        const r = rt.registrations.get(s.id);
        const state = this.state(s.id);
        if (!r || state === 'disabled') continue;
        const keys = Object.keys(r.capabilities);
        out.push({
          id: s.id, pluginId: id, name: localized(s.name), shortName: localized(s.shortName ?? s.name),
          color: s.mark?.palette?.[0] ?? '#fa2d48', caps: r.capabilities, state,
          sourceOnly: keys.every((k) => k === 'playback.audio@1' || k === 'lyrics@1' || k.startsWith('x.')),
        });
      }
    }
    return out;
  }

  platform(source: string) { return this.platforms().find((p) => p.id === source); }

  list(): PluginInfo[] {
    return this.reg.plugins.map((p) => {
      const m = p.manifest;
      const st = this.status.get(m.id) ?? { status: 'stopped' as const };
      return {
        id: m.id, name: localized(m.name), version: m.version, author: m.author, description: localized(m.description),
        permissions: m.permissions ?? [], hosts: m.hosts ?? [],
        sources: m.sources.map((s) => ({ id: s.id, name: localized(s.name), requires: s.requires, state: this.state(s.id), notice: localized(s.enableNotice) || undefined })),
        status: st.status, error: st.error, approved: p.approvedDigest === p.digest, signed: !!p.signedBy, origin: p.origin,
        update: this.updates.get(m.id),
      };
    });
  }

  private stageDir(dir: string, origin: string): StagedInfo {
    try {
      let manifest: Manifest;
      try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); } catch { throw new Error('插件包里没有有效的 plugin.json'); }
      validateManifest(manifest);
      if (!fs.existsSync(path.join(dir, manifest.main))) throw new Error('插件包里没有入口脚本');
      const digest = packageDigest(dir);
      const signer = verifiedSigner(dir, digest);
      for (const s of manifest.sources) {
        const other = this.reg.plugins.find((p) => p.manifest.id !== manifest.id && p.manifest.sources.some((x) => x.id === s.id));
        if (other) throw new Error(`平台 ${s.id} 已由插件 ${other.manifest.id} 提供，请先卸载它`);
      }
      const old = this.reg.plugins.find((p) => p.manifest.id === manifest.id);
      if (old?.pinnedKey && old.pinnedKey !== signer) throw new Error('签名与已安装版本不符，已拒绝更新');
      const token = crypto.randomUUID();
      this.staged.set(token, { manifest, dir, digest, origin, signer });
      return {
        token, id: manifest.id, name: localized(manifest.name), version: manifest.version, author: manifest.author,
        description: localized(manifest.description), permissions: manifest.permissions ?? [], hosts: manifest.hosts ?? [],
        sources: manifest.sources.map((s) => ({ id: s.id, name: localized(s.name), requires: s.requires, notice: localized(s.enableNotice) || undefined })),
        signed: !!signer, replacing: old?.manifest.version,
      };
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }

  private stagingDir() { return ensureDir(dataPath('PluginStaging', crypto.randomUUID())); }

  stageBuffer(data: Buffer, origin: string, expected?: string) {
    if (expected && sha256(data) !== expected.toLowerCase()) throw new Error('插件包的 SHA-256 与插件源给出的不一致');
    const dir = this.stagingDir();
    try { extractArchive(data, dir); } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
    return this.stageDir(dir, origin);
  }

  stageFile(file: string): StagedInfo {
    const st = fs.statSync(file);
    if (st.isDirectory()) {
      const dir = this.stagingDir();
      let total = 0;
      for (const rel of listFiles(file)) {
        total += fs.statSync(path.join(file, rel)).size;
        if (total > ARCHIVE_LIMIT * 2) throw new Error('插件包超过 32 MB');
        const target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(file, rel), target);
      }
      return this.stageDir(dir, `目录：${path.basename(file)}`);
    }
    if (st.size > ARCHIVE_LIMIT) throw new Error('插件包超过 32 MB');
    return this.stageBuffer(fs.readFileSync(file), `文件：${path.basename(file)}`);
  }

  async stageRemote(address: string, expected?: string, index?: string) {
    const origin = index ? `插件源：${index}` : `网址：${address}`;
    let data = await download(address, expected);
    if (expected && sha256(data) !== expected.toLowerCase()) {
      // A cached index may lag behind the packages it lists.
      const owner = this.reg.indexes.find((i) => i.entries.some((e) => e.url === address));
      const entry = owner?.entries.find((e) => e.url === address);
      if (owner && entry) {
        const fresh = await fetchIndex(owner.url, true).catch(() => null);
        const next = fresh?.entries.find((e) => e.id === entry.id);
        if (fresh && next && next.sha256 && next.sha256 !== expected) {
          Object.assign(owner, fresh);
          this.save();
          this.refreshUpdates();
          expected = next.sha256;
          if (next.url !== address) data = await download(next.url, expected);
        }
      }
    }
    return this.stageBuffer(data, origin, expected);
  }

  /** A link typed by the user: a plugin package, or a plugin index to add. */
  async stageLink(address: string): Promise<StagedInfo | null> {
    const url = address.trim();
    const data = await download(url);
    const idx = parseIndex(data, url);
    if (idx) { this.keepIndex(idx); return null; }
    return this.stageBuffer(data, `网址：${url}`);
  }

  discard(token: string) {
    const s = this.staged.get(token);
    if (s) fs.rmSync(s.dir, { recursive: true, force: true });
    this.staged.delete(token);
  }

  /** The user reviewed the staged package's permissions and confirmed it. */
  async install(token: string) {
    const s = this.staged.get(token);
    if (!s) throw new Error('安装已过期，请重新选择插件');
    this.staged.delete(token);
    const id = s.manifest.id;
    const old = this.reg.plugins.find((p) => p.manifest.id === id);
    this.stop(id);
    const target = dataPath('Plugins', id);
    ensureDir(path.dirname(target));
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(s.dir, target);
    this.reg.plugins = this.reg.plugins.filter((p) => p.manifest.id !== id);
    this.reg.plugins.push({
      manifest: s.manifest, digest: s.digest, origin: s.origin, installedAt: Date.now(),
      pinnedKey: old?.pinnedKey ?? s.signer, signedBy: s.signer, approvedDigest: s.digest,
    });
    for (const src of s.manifest.sources) if (this.state(src.id) === 'disabled') this.reg.states[src.id] = 'enabled';
    this.updates.delete(id);
    this.save();
    await this.start(id);
    return id;
  }

  async setState(source: string, state: SourceState) {
    const p = this.reg.plugins.find((x) => x.manifest.sources.some((s) => s.id === source));
    if (!p) throw new Error('没有找到这个插件');
    this.reg.states[source] = state;
    this.save();
    const id = p.manifest.id;
    if (!this.inUse(p)) this.stop(id);
    else if (!this.runtimes.has(id)) await this.start(id);
    else if (state !== 'disabled') this.onSourceReady(source);
    this.onChange();
  }

  uninstall(id: string) {
    const p = this.find(id);
    this.stop(id);
    this.clearData(id, false);
    for (const s of p.manifest.sources) delete this.reg.states[s.id];
    this.reg.plugins = this.reg.plugins.filter((x) => x !== p);
    if (!p.devDir) fs.rmSync(this.pkg(p), { recursive: true, force: true });
    this.logs.delete(id);
    this.status.delete(id);
    this.save();
    this.onChange();
  }

  async clearData(id: string, restart = true) {
    const running = this.runtimes.has(id);
    this.stop(id);
    const dir = dataPath('PluginData', id);
    cancelLater(path.join(dir, 'storage.json'));
    cancelLater(path.join(dir, 'cookies.json'));
    fs.rmSync(dir, { recursive: true, force: true });
    setSecret(`plugin:${id}`, null);
    if (restart && running) await this.start(id);
    this.onChange();
  }

  indexes() { return this.reg.indexes; }

  async addIndex(address: string) {
    this.keepIndex(await fetchIndex(address.trim()));
  }

  private keepIndex(idx: PluginIndex) {
    this.reg.indexes = [...this.reg.indexes.filter((i) => i.url !== idx.url), idx];
    this.save();
    this.refreshUpdates();
  }

  removeIndex(url: string) {
    this.reg.indexes = this.reg.indexes.filter((i) => i.url !== url);
    this.save();
    this.refreshUpdates();
  }

  async checkUpdates() {
    for (const i of this.reg.indexes) {
      try { Object.assign(i, await fetchIndex(i.url)); } catch {}
    }
    this.save();
    this.refreshUpdates();
    for (const p of this.reg.plugins) {
      const m = p.manifest;
      if (p.devDir || !m.updateURL || this.updates.has(m.id)) continue;
      try {
        const o = JSON.parse((await download(m.updateURL)).toString('utf8'));
        if (o?.version && o?.url && compareVersion(o.version, m.version) > 0) this.updates.set(m.id, { version: o.version, url: o.url, sha256: o.sha256 });
      } catch {}
    }
    this.onChange();
    return this.updates.size;
  }

  private refreshUpdates() {
    this.updates.clear();
    for (const p of this.reg.plugins) for (const i of this.reg.indexes) {
      const e = i.entries.find((x) => x.id === p.manifest.id);
      if (e && compareVersion(e.version, p.manifest.version) > 0) this.updates.set(e.id, { version: e.version, url: e.url, sha256: e.sha256 });
    }
    this.onChange();
  }
}

async function fetchOnce(url: string): Promise<Buffer> {
  try {
    const res = await request({ url, timeout: 20000, maxBytes: ARCHIVE_LIMIT, allowRedirect: (u) => u.protocol === 'https:' });
    if (res.status < 200 || res.status >= 300) throw new Error(`下载失败：HTTP ${res.status}`);
    return res.body;
  } catch (e) {
    // Chromium's stack follows the system proxy, which Node's does not.
    if (/^下载失败|过大/.test(errorMessage(e))) throw e;
    return new Promise<Buffer>((resolve, reject) => {
      const req = net.request({ url, redirect: 'manual', credentials: 'omit', bypassCustomProtocolHandlers: true });
      const timer = setTimeout(() => { req.abort(); reject(new Error('请求超时')); }, 30000);
      const fail = (err: Error) => { clearTimeout(timer); req.abort(); reject(err); };
      req.on('redirect', (_s, _m, next) => (next.startsWith('https:') ? req.followRedirect() : fail(new Error('只支持 https 地址'))));
      req.on('error', fail);
      req.on('response', (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) return fail(new Error(`下载失败：HTTP ${res.statusCode}`));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > ARCHIVE_LIMIT) return fail(new Error('插件包超过 32 MB'));
          chunks.push(c);
        });
        res.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
        res.on('error', fail);
      });
      req.end();
    });
  }
}

/** The same GitHub file on the other of raw GitHub and jsDelivr. */
export function mirrorOf(address: string): string | null {
  const raw = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(address);
  if (raw && raw[3] !== 'refs') return `https://cdn.jsdelivr.net/gh/${raw[1]}/${raw[2]}@${raw[3]}/${raw[4]}`;
  const cdn = /^https:\/\/(?:cdn|fastly|gcore)\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/.exec(address);
  if (cdn) return `https://raw.githubusercontent.com/${cdn[1]}/${cdn[2]}/${cdn[3]}/${cdn[4]}`;
  return null;
}

async function download(address: string, expected?: string) {
  let url: URL;
  try { url = new URL(address.trim()); } catch { throw new Error('网址格式无效'); }
  if (url.protocol !== 'https:') throw new Error('只支持 https 地址');
  const primary = url.toString();
  const mirror = mirrorOf(primary);
  let first: Buffer | null = null;
  let failure: unknown;
  try {
    first = await fetchOnce(primary);
    if (!expected || sha256(first) === expected.toLowerCase()) return first;
  } catch (e) { failure = e; }
  if (mirror) {
    try {
      const other = await fetchOnce(mirror);
      if (!first || sha256(other) === expected!.toLowerCase()) return other;
    } catch {}
  }
  if (first) return first;
  throw failure;
}

function parseIndex(data: Buffer, address: string): PluginIndex | null {
  let doc: any;
  try { doc = JSON.parse(data.toString('utf8').replace(/^\ufeff/, '')); } catch { return null; }
  if (!Array.isArray(doc?.plugins)) return null;
  const entries: IndexEntry[] = [];
  for (const e of doc.plugins) {
    if (!e?.id || !e?.url) continue;
    try {
      entries.push({ id: String(e.id), name: localized(e.name) || String(e.id), version: String(e.version ?? ''), description: localized(e.description) || undefined, author: e.author ? String(e.author) : undefined, url: new URL(e.url, address).toString(), sha256: e.sha256 ? String(e.sha256) : undefined });
    } catch {}
  }
  return { url: address, name: localized(doc.name) || new URL(address).hostname, entries };
}

async function fetchIndex(address: string, preferMirror = false): Promise<PluginIndex> {
  const mirror = preferMirror ? mirrorOf(address) : null;
  if (mirror) {
    const fresh = await fetchOnce(mirror).then((d) => parseIndex(d, address)).catch(() => null);
    if (fresh) return fresh;
  }
  const idx = parseIndex(await download(address), address);
  if (!idx) throw new Error('插件源格式无效，请填写 index.json 的地址');
  return idx;
}
