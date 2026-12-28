import { BrowserWindow, dialog, ipcMain, Menu, session, type Session } from 'electron';
import crypto from 'node:crypto';
import path from 'node:path';
import { CodaError, errorMessage } from '../store';
import { request } from '../http';
import { allowsHost, localized, type Manifest } from './manifest';
import { parseSetCookie } from './stores';

let parentWindow: () => BrowserWindow | null = () => null;
export function setParentWindow(fn: () => BrowserWindow | null) { parentWindow = fn; }

function isolatedSession(): Session {
  const s = session.fromPartition(`coda-web-${crypto.randomUUID()}`);
  s.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  s.setUserAgent(s.getUserAgent().replace(/\s(Electron|Mistreed|mistreed)\/\S+/g, ''));
  return s;
}

async function cookieList(s: Session) {
  return (await s.cookies.get({})).map((c) => ({ name: c.name, value: c.value, domain: c.domain ?? '', path: c.path ?? '/' }));
}

const list = (v: any): string[] => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

let activeSession: (() => void) | null = null;

export async function openWebSession(o: any, pluginName: string) {
  activeSession?.();
  const s = isolatedSession();
  const start = new URL(o.url);
  for (const c of o.cookies ?? []) {
    if (!c?.name) continue;
    const domain = String(c.domain || start.hostname);
    try { await s.cookies.set({ url: `https://${domain.replace(/^\./, '')}`, name: String(c.name), value: String(c.value ?? ''), domain, path: c.path || '/' }); } catch {}
  }
  const finish = o.finish ?? o.finishWhen ?? {};
  const finishCookies = list(finish.cookie);
  const prefixes = list(finish.urlPrefix).filter(Boolean);
  const win = new BrowserWindow({
    width: 900, height: 700, parent: parentWindow() ?? undefined,
    title: `${o.title || `${pluginName} 登录`}（由插件「${pluginName}」打开）`,
    webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  const wc = win.webContents;
  if (o.userAgent) wc.setUserAgent(String(o.userAgent));

  return new Promise<{ url: string; cookies: any[] }>((resolve, reject) => {
    let done = false;
    let watch: NodeJS.Timeout | undefined;
    const end = (fn: () => void) => {
      if (done) return;
      done = true;
      clearInterval(watch);
      activeSession = null;
      fn();
      if (!win.isDestroyed()) win.destroy();
      void s.clearStorageData();
    };
    const cancel = () => end(() => reject(new CodaError('cancelled', '已取消')));
    const complete = async (address?: string) => {
      if (done) return;
      const url = address ?? (wc.getURL() || o.url);
      const cookies = await cookieList(s);
      end(() => resolve({ url, cookies }));
    };
    activeSession = cancel;
    const check = (e: Electron.Event, url: string) => {
      if (prefixes.some((p) => url.startsWith(p))) { e.preventDefault(); void complete(url); return; }
      if (!/^https?:/i.test(url)) e.preventDefault();
    };
    wc.on('will-navigate', (e, url) => check(e, url));
    wc.on('will-redirect', (e, url) => check(e, url));
    wc.on('did-navigate-in-page', (_e, url, main) => { if (main && prefixes.some((p) => url.startsWith(p))) void complete(url); });
    wc.setWindowOpenHandler(({ url }) => {
      if (prefixes.some((p) => url.startsWith(p))) void complete(url);
      else if (url.startsWith('https:')) void wc.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
    win.on('closed', cancel);
    if (finish.button) {
      const menu = Menu.buildFromTemplate([{ label: String(finish.button), click: () => void complete() }]);
      win.setMenu(menu);
      if (process.platform === 'darwin') {
        // macOS has no per-window menu bar; offer the finish action from the context menu.
        wc.on('context-menu', () => menu.popup({ window: win }));
        win.setTitle(`${win.getTitle()} · 右键选择「${finish.button}」`);
      }
    }
    if (finishCookies.length) {
      watch = setInterval(async () => {
        const all = await s.cookies.get({});
        if (!done && all.some((c) => c.value && finishCookies.includes(c.name))) {
          clearInterval(watch);
          setTimeout(() => void complete(), 400);
        }
      }, 500);
    }
    void win.loadURL(start.toString()).catch(() => {});
  });
}

export function cancelWebSession() { activeSession?.(); }

export interface PluginPage {
  load(): Promise<void>;
  evaluate(script: string, args: Record<string, any>): Promise<any>;
  runScript(src: string): Promise<void>;
  cookies(): Promise<any[]>;
  show(title?: string): void;
  hide(): void;
  close(): void;
}

const fetchers = new Map<number, (body: any) => Promise<any>>();
let fetchInstalled = false;

export function openPage(url: URL, userAgent: string | undefined, fetchHosts: Set<string>, manifest: Manifest, signingIn: () => boolean): PluginPage {
  if (!fetchInstalled) {
    fetchInstalled = true;
    ipcMain.handle('page:fetch', (e, body) => {
      const f = fetchers.get(e.sender.id);
      if (!f || e.senderFrame !== e.sender.mainFrame) throw new Error('rejected');
      return f(body);
    });
  }
  const s = isolatedSession();
  const win = new BrowserWindow({
    show: false, width: 900, height: 640, parent: parentWindow() ?? undefined,
    webPreferences: {
      session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      preload: path.join(__dirname, 'page.js'), additionalArguments: fetchHosts.size ? ['--coda-fetch'] : [],
    },
  });
  const wc = win.webContents;
  if (userAgent) wc.setUserAgent(String(userAgent));
  let closed = false;
  let lost = false;
  const guard = (e: Electron.Event, target: string) => {
    try { if (new URL(target).origin !== url.origin) e.preventDefault(); } catch { e.preventDefault(); }
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', (e, target, _inPlace, isMain) => { if (isMain) guard(e, target); });
  wc.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    try {
      const u = new URL(e.url);
      if (u.protocol === 'about:') return;
      if (u.protocol !== 'https:' || !allowsHost(manifest, u.hostname)) e.preventDefault();
    } catch { e.preventDefault(); }
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('render-process-gone', () => { lost = true; if (!win.isDestroyed()) win.hide(); });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (closed) return;
    e.preventDefault();
    win.hide();
    void wc.executeJavaScript("window.dispatchEvent(new Event('coda:dismiss'))").catch(() => {});
  });
  if (fetchHosts.size) {
    fetchers.set(wc.id, async (body) => {
      if (closed || new URL(wc.getURL()).origin !== url.origin) throw new Error('rejected');
      const target = new URL(String(body?.url));
      const method = String(body?.method ?? 'GET').toUpperCase();
      if (target.protocol !== 'https:' || target.username || target.password || (target.port && target.port !== '443') || !fetchHosts.has(target.hostname.toLowerCase()) || !['GET', 'POST'].includes(method)) throw new Error('rejected');
      const reserved = new Set(['cookie', 'cookie2', 'host', 'origin', 'referer', 'content-length', 'connection', 'user-agent']);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.headers ?? {})) if (!reserved.has(k.toLowerCase()) && !k.toLowerCase().startsWith('sec-')) headers[k] = String(v);
      if (body.userAgent) headers['user-agent'] = String(body.userAgent);
      headers.origin = url.origin;
      headers.referer = `${url.origin}/`;
      const jar = await s.cookies.get({ url: target.toString() });
      if (jar.length) headers.cookie = jar.map((c) => `${c.name}=${c.value}`).join('; ');
      const res = await request({ url: target.toString(), method, headers, body: method === 'POST' && typeof body.body === 'string' ? Buffer.from(body.body) : null, redirect: 'manual', timeout: 30000 });
      for (const raw of res.setCookies) {
        const c = parseSetCookie(raw, target);
        if (c) await s.cookies.set({ url: target.toString(), name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, expirationDate: c.expires ? c.expires / 1000 : undefined }).catch(() => {});
      }
      const { 'set-cookie': _, ...rest } = res.headers;
      return { status: res.status, body: res.body.toString('utf8'), url: res.url, headers: rest };
    });
  }
  const running = async <T>(fn: () => Promise<T>) => {
    if (closed) throw new CodaError('cancelled', '网页已关闭');
    if (lost) throw new CodaError('page-lost', '网页已被系统中断');
    try { return await fn(); } catch (e) {
      if (closed) throw new CodaError('cancelled', '网页已关闭');
      throw new CodaError('page-script', errorMessage(e));
    }
  };
  return {
    async load() {
      if (closed) throw new CodaError('cancelled', '网页已关闭');
      lost = false;
      let timer: NodeJS.Timeout;
      try {
        await Promise.race([
          win.loadURL(url.toString()).catch((e: any) => { if (e?.code !== 'ERR_ABORTED') throw new CodaError('network', errorMessage(e)); }),
          new Promise((_, rej) => { timer = setTimeout(() => { wc.stop(); rej(new CodaError('timeout', '插件没有在限定时间内响应')); }, 15000); }),
        ]);
      } finally { clearTimeout(timer!); }
    },
    evaluate(script, args) {
      return running(async () => {
        const keys = Object.keys(args).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k));
        const code = `(async function(${keys.join(',')}) { ${script}\n })(${keys.map((k) => JSON.stringify(args[k])).join(',')}).then(v => ({ ok: true, v: v === undefined ? null : JSON.parse(JSON.stringify(v)) }), e => ({ ok: false, e: String(e && e.message || e) }))`;
        const r = await wc.executeJavaScript(code, true);
        if (!r.ok) throw new Error(r.e);
        return r.v;
      });
    },
    runScript(src) { return running(async () => { await wc.executeJavaScript(`${src}\n;true`, true); }); },
    cookies: () => cookieList(s),
    show(title) {
      if (closed) throw new CodaError('cancelled', '网页已关闭');
      if (!signingIn()) throw new CodaError('unavailable', '只能在登录页打开时显示网页');
      win.setTitle(`${title || localized(manifest.name)}（由插件「${localized(manifest.name)}」打开）`);
      win.show();
    },
    hide() { if (!win.isDestroyed()) win.hide(); },
    close() {
      if (closed) return;
      closed = true;
      if (!win.isDestroyed()) { fetchers.delete(wc.id); win.destroy(); }
      void s.clearStorageData();
    },
  };
}

export async function pickFile(types: string[], pluginName: string): Promise<string | null> {
  const audio = ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'ape', 'wma'];
  const exts = types.flatMap((t) => (t === 'audio' || t === 'public.audio' ? audio : /^[a-z0-9]{1,6}$/i.test(t) ? [t] : []));
  const opts: Electron.OpenDialogOptions = {
    message: `「${pluginName}」请求选择一个文件`, properties: ['openFile'],
    filters: exts.length ? [{ name: '文件', extensions: exts }] : [],
  };
  const p = parentWindow();
  const r = p ? await dialog.showOpenDialog(p, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : r.filePaths[0] ?? null;
}
