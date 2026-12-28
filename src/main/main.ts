import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, protocol, session, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { dataPath, errorMessage, flushAll, initStore, readJSON, writeJSON, writeLater } from './store';
import { PluginManager } from './plugins/manager';
import { setParentWindow } from './plugins/web';
import { Accounts } from './accounts';
import { Catalog } from './catalog';
import { CustomSources } from './sources/lx';
import { Resolver } from './sources/resolver';
import { MediaServer } from './media';
import { AudioCache, Downloads } from './offline';
import { LyricsService } from './lyrics';
import { History } from './history';
import { DEFAULT_SETTINGS, type Settings, type Song } from '../shared/types';

app.setName('Mistreed');
if (process.platform === 'win32') app.setAppUserModelId('app.mistreed.desktop');
if (process.env.CODA_USER_DATA) app.setPath('userData', process.env.CODA_USER_DATA);
protocol.registerSchemesAsPrivileged([{ scheme: 'coda-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let pendingFile: string | undefined = process.argv.find((a) => a.endsWith('.codaplugin'));

const emit = (channel: string, payload?: unknown) => { if (win && !win.isDestroyed()) win.webContents.send(`coda:${channel}`, payload); };

if (!process.env.CODA_USER_DATA && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => {
  const f = argv.find((a) => a.endsWith('.codaplugin'));
  showWindow();
  if (f) emit('open-plugin', f);
});
app.on('open-file', (e, f) => {
  e.preventDefault();
  if (win) emit('open-plugin', f); else pendingFile = f;
});

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function pick(opts: Electron.OpenDialogOptions) {
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? [] : r.filePaths;
}

function boot() {
  initStore(app.getPath('userData'));
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(__dirname, 'icon.png'));
  const settingsFile = dataPath('settings.json');
  let settings: Settings = { ...DEFAULT_SETTINGS, downloadDir: path.join(app.getPath('music'), 'Mistreed'), ...readJSON<Partial<Settings>>(settingsFile, {}) };
  nativeTheme.themeSource = settings.theme;

  const plugins = new PluginManager();
  const accounts = new Accounts(plugins);
  const catalog = new Catalog(plugins, accounts);
  const custom = new CustomSources();
  const media = new MediaServer();
  const cache = new AudioCache(() => settings.cacheLimitMB);
  const history = new History();
  const resolver = new Resolver(plugins, catalog, custom, media, cache, () => downloads, () => settings);
  const downloads = new Downloads(() => settings.downloadDir || path.join(app.getPath('music'), 'Mistreed'), (s, q) => resolver.forDownload(s, q));
  const lyrics = new LyricsService(plugins, catalog, resolver, () => settings.lyricFallback);

  media.register();
  media.cacheEnabled = () => settings.cacheEnabled;
  media.onCached = (info, file, ext) => cache.put(info, file, ext);
  const toast = (t: string) => emit('toast', t);
  plugins.onChange = () => emit('plugins');
  plugins.onToast = toast;
  plugins.onSourceReady = (s) => accounts.restore(s);
  accounts.onChange = () => emit('accounts');
  custom.onChange = () => emit('custom');
  custom.onToast = toast;
  downloads.onChange = () => emit('downloads');

  let playerState: any;
  const api = {
    app: {
      info: () => ({ version: app.getVersion(), platform: process.platform, pendingFile: (() => { const f = pendingFile; pendingFile = undefined; return f; })() }),
      openExternal: (url: string) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); },
      showFile: (file: string) => shell.showItemInFolder(file),
      openDataDir: () => shell.openPath(app.getPath('userData')),
      loadState: () => readJSON<any>(dataPath('player.json'), null),
      saveState: (s: any) => { playerState = s; writeLater(dataPath('player.json'), () => playerState, 800); },
    },
    settings: {
      get: () => settings,
      set: (patch: Partial<Settings>) => {
        settings = { ...settings, ...patch };
        nativeTheme.themeSource = settings.theme;
        writeJSON(settingsFile, settings);
        if (patch.cacheLimitMB !== undefined) cache.trim();
        updateTray();
        return settings;
      },
      chooseDownloadDir: async () => (await pick({ properties: ['openDirectory', 'createDirectory'] }))[0] ?? null,
    },
    plugins: {
      list: () => plugins.list(),
      platforms: () => plugins.platforms(),
      choose: async (dir = false) => {
        const [f] = await pick(dir ? { properties: ['openDirectory'] } : { properties: ['openFile'], filters: [{ name: '音乐插件', extensions: ['codaplugin', 'zip'] }] });
        return f ? plugins.stageFile(f) : null;
      },
      stageFile: (f: string) => plugins.stageFile(f),
      stageUrl: (url: string, sha?: string, index?: string) => plugins.stageRemote(url, sha, index),
      stageLink: (url: string) => plugins.stageLink(url),
      install: (token: string) => plugins.install(token),
      discard: (token: string) => plugins.discard(token),
      setState: plugins.setState.bind(plugins),
      uninstall: (id: string) => plugins.uninstall(id),
      clearData: (id: string) => plugins.clearData(id),
      restart: (id: string) => plugins.restart(id),
      logs: (id: string) => plugins.logs.get(id) ?? [],
      indexes: () => plugins.indexes(),
      addIndex: (url: string) => plugins.addIndex(url),
      removeIndex: (url: string) => plugins.removeIndex(url),
      checkUpdates: () => plugins.checkUpdates(),
    },
    accounts: {
      list: () => accounts.list(),
      begin: (p: string) => accounts.beginLogin(p),
      end: (p: string, key?: string) => accounts.endLogin(p, key),
      createQr: (p: string, ch?: string) => accounts.createQr(p, ch),
      checkQr: (p: string, key: string) => accounts.checkQr(p, key),
      sendSms: (p: string, phone: string) => accounts.sendSms(p, phone),
      smsLogin: (p: string, phone: string, code: string) => accounts.smsLogin(p, phone, code),
      webLogin: (p: string) => accounts.webLogin(p),
      use: (id: string) => accounts.use(id),
      signOut: (p: string) => accounts.signOut(p),
      remove: (id: string) => accounts.remove(id),
      export: async () => {
        const data = accounts.exportData();
        const r = await dialog.showSaveDialog(win!, { defaultPath: 'mistreed-login.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
        if (r.canceled || !r.filePath) return false;
        fs.writeFileSync(r.filePath, data, { mode: 0o600 });
        return true;
      },
      import: async () => {
        const [f] = await pick({ properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
        if (!f) return null;
        if (fs.statSync(f).size > 5_000_000) throw new Error('文件过大');
        return accounts.importData(fs.readFileSync(f, 'utf8'));
      },
    },
    catalog: bindAll(catalog),
    player: {
      resolve: resolver.resolve.bind(resolver),
      options: (s: Song) => resolver.options(s),
      lyrics: (s: Song) => lyrics.get(s),
    },
    custom: {
      list: () => custom.list(),
      importFile: async () => {
        const [f] = await pick({ properties: ['openFile'], filters: [{ name: 'LX 音源脚本', extensions: ['js'] }] });
        return f ? custom.importFile(f) : null;
      },
      importPath: (f: string) => custom.importFile(f),
      importUrl: (url: string) => custom.importUrl(url),
      setEnabled: (id: string, on: boolean) => custom.setEnabled(id, on),
      reload: (id: string) => custom.start(id),
      remove: (id: string) => custom.remove(id),
    },
    downloads: {
      list: () => downloads.list(),
      add: (songs: Song[]) => downloads.add(songs, settings.downloadQuality),
      pause: (k: string) => downloads.pause(k),
      resume: (k: string) => downloads.resume(k),
      remove: (k: string) => downloads.remove(k),
      cacheSize: () => cache.size(),
      clearCache: () => cache.clear(),
    },
    history: bindAll(history),
    cloud: {
      upload: async (source: string) => {
        const files = await pick({ properties: ['openFile', 'multiSelections'], filters: [{ name: '音频', extensions: ['mp3', 'flac', 'm4a', 'wav', 'ogg', 'aac', 'ape'] }] });
        for (const f of files) await catalog.uploadCloud(source, f);
        return files.length;
      },
    },
  };

  ipcMain.handle('coda:call', async (e, method: string, args: any[]) => {
    if (!win || e.sender !== win.webContents) return { ok: false, error: 'denied' };
    const [group, name] = String(method).split('.');
    const g = (api as any)[group];
    const fn = g && Object.prototype.hasOwnProperty.call(g, name) ? g[name] : undefined;
    if (typeof fn !== 'function') return { ok: false, error: `unknown ${method}` };
    try { return { ok: true, value: await fn(...(Array.isArray(args) ? args : [])) }; }
    catch (err) { return { ok: false, error: errorMessage(err) }; }
  });

  function updateTray() {
    if (settings.closeToTray && !tray) {
      const iconFile = path.join(__dirname, 'icon.png');
      const icon = fs.existsSync(iconFile) ? nativeImage.createFromPath(iconFile).resize({ width: 18, height: 18 }) : nativeImage.createEmpty();
      tray = new Tray(icon);
      tray.setToolTip('Mistreed');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: '显示 Mistreed', click: showWindow },
        { label: '播放 / 暂停', click: () => emit('media', 'toggle') },
        { label: '下一首', click: () => emit('media', 'next') },
        { type: 'separator' },
        { label: '退出', click: () => { quitting = true; app.quit(); } },
      ]));
      tray.on('click', showWindow);
    } else if (!settings.closeToTray && tray) { tray.destroy(); tray = null; }
  }

  const createWindow = () => {
    const mac = process.platform === 'darwin';
    win = new BrowserWindow({
      width: 1280, height: 820, minWidth: 960, minHeight: 620, show: false, title: 'Mistreed', icon: path.join(__dirname, 'icon.png'),
      titleBarStyle: mac ? 'hiddenInset' : 'default',
      trafficLightPosition: mac ? { x: 16, y: 18 } : undefined,
      vibrancy: mac ? 'sidebar' : undefined,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7',
      autoHideMenuBar: !mac,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    });
    win.once('ready-to-show', () => { if (!process.env.CODA_HIDDEN) win?.show(); });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('close', (e) => {
      if (!quitting && settings.closeToTray) { e.preventDefault(); win?.hide(); }
    });
    win.on('closed', () => { win = null; if (!mac) app.quit(); });
    if (process.env.CODA_DEV_URL) void win.loadURL(process.env.CODA_DEV_URL);
    else void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  };

  setParentWindow(() => win);
  session.defaultSession.setPermissionRequestHandler((_w, perm, cb) => cb(perm === 'fullscreen' || perm === 'clipboard-sanitized-write'));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : [{ role: 'fileMenu' as const }]),
    { role: 'editMenu' },
    { label: '播放', submenu: [
      { label: '播放 / 暂停', accelerator: 'CmdOrCtrl+P', click: () => emit('media', 'toggle') },
      { label: '下一首', accelerator: 'CmdOrCtrl+Right', click: () => emit('media', 'next') },
      { label: '上一首', accelerator: 'CmdOrCtrl+Left', click: () => emit('media', 'prev') },
      { label: '搜索', accelerator: 'CmdOrCtrl+F', click: () => emit('media', 'search') },
    ] },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
  createWindow();
  updateTray();
  app.on('activate', () => { if (!win) createWindow(); else showWindow(); });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { plugins.shutdown(); custom.shutdown(); flushAll(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

  void plugins.bootstrap().then(() => emit('plugins'));
  custom.bootstrap();
  if (process.env.CODA_SMOKE) (globalThis as any).__codaApi = api;
}

function bindAll<T extends object>(obj: T): { [K in keyof T]: T[K] } {
  const out: any = {};
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(obj))) {
    if (name === 'constructor' || name.startsWith('_')) continue;
    const fn = (obj as any)[name];
    if (typeof fn === 'function') out[name] = fn.bind(obj);
  }
  for (const hidden of ['call', 'has', 'value', 'maybe', 'fill', 'uploadCloud', 'save']) delete out[hidden];
  return out;
}

void app.whenReady().then(boot);
