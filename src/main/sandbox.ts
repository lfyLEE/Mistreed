import { BrowserWindow, ipcMain, session } from 'electron';
import path from 'node:path';

export interface SandboxHandler {
  sync(name: string, args: any[]): any;
  send(kind: string, payload: any): void;
  crashed(reason: string): void;
}

const handlers = new Map<number, SandboxHandler>();
let installed = false;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'"></head><body></body></html>`;

function install() {
  if (installed) return;
  installed = true;
  const s = session.fromPartition('coda-sandbox');
  s.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  s.setPermissionCheckHandler(() => false);
  s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('data:') }));
  ipcMain.on('sb:sync', (event, name, args) => {
    const h = handlers.get(event.sender.id);
    if (!h) { event.returnValue = { ok: false, code: 'not-running', message: '插件未运行' }; return; }
    try {
      event.returnValue = { ok: true, value: h.sync(String(name), Array.isArray(args) ? args : []) };
    } catch (e: any) {
      event.returnValue = { ok: false, code: e?.code && typeof e.code === 'string' ? e.code : 'host', message: String(e?.message ?? e) };
    }
  });
  ipcMain.on('sb:send', (event, kind, payload) => {
    const h = handlers.get(event.sender.id);
    try { h?.send(String(kind), payload); } catch (e) { console.error('sandbox message', e); }
  });
}

/** An isolated renderer process that runs untrusted scripts with no Node access and no direct network. */
export class Sandbox {
  private win: BrowserWindow;
  private id: number;
  closed = false;

  constructor(handler: SandboxHandler) {
    install();
    this.win = new BrowserWindow({
      show: false,
      width: 100,
      height: 100,
      webPreferences: {
        preload: path.join(__dirname, 'sandbox.js'),
        partition: 'coda-sandbox',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webgl: false,
        spellcheck: false,
        images: false,
      },
    });
    const wc = this.win.webContents;
    this.id = wc.id;
    handlers.set(this.id, handler);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('render-process-gone', (_e, d) => {
      if (!this.closed) handler.crashed(d.reason);
    });
  }

  async load() {
    await this.win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  }

  async run(code: string, sourceURL: string) {
    const wrapped = `(() => { try { (0, eval)(${JSON.stringify(`${code}\n//# sourceURL=${sourceURL}`)}); return null; } catch (e) { return String(e && e.stack || e); } })()`;
    const err = await this.win.webContents.executeJavaScript(wrapped, true);
    if (err) throw new Error(err);
  }

  post(msg: any) {
    if (!this.closed && !this.win.isDestroyed()) this.win.webContents.send('sb:msg', msg);
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    handlers.delete(this.id);
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

/** Removes browser networking primitives before untrusted code runs. */
export const LOCKDOWN = `
for (const name of ['XMLHttpRequest','WebSocket','EventSource','WebTransport','RTCPeerConnection','webkitRTCPeerConnection','Worker','SharedWorker','BroadcastChannel','indexedDB','caches','open','alert','confirm','prompt','Notification','importScripts','fetchLater']) {
  try { Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false }); } catch (e) {}
}
`;
