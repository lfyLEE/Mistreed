import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, errText, on } from './api';
import { DEFAULT_SETTINGS, songKey, type AccountInfo, type Album, type Artist, type CustomSourceInfo, type DownloadItem, type PlatformInfo, type Playlist, type PluginInfo, type Settings, type Song, type StagedInfo } from '../shared/types';

export function createStore<S extends object>(initial: S) {
  let state = initial;
  const subs = new Set<() => void>();
  const get = () => state;
  const set = (patch: Partial<S> | ((s: S) => Partial<S>)) => {
    state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
    subs.forEach((f) => f());
  };
  const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
  function use<R>(sel: (s: S) => R): R { return useSyncExternalStore(subscribe, () => sel(state)); }
  return { get, set, use, subscribe };
}

export type Route =
  | { page: 'home' | 'explore' | 'charts' | 'liked' | 'downloads' | 'recent' | 'collections' | 'cloud' | 'accounts' | 'plugins' | 'settings' | 'report' }
  | { page: 'search'; q: string }
  | { page: 'playlist'; playlist: Playlist }
  | { page: 'album'; album: Album }
  | { page: 'artist'; artist: Artist }
  | { page: 'songs'; title: string; songs: Song[]; cover?: string }
  | { page: 'section'; title: string; kind: string; items: any[] };

export interface MenuItem { id: string; label: string; icon?: any; danger?: boolean; run: () => void }
export type Modal =
  | { kind: 'login'; source: string }
  | { kind: 'install'; staged: StagedInfo }
  | { kind: 'addTo'; songs: Song[] }
  | { kind: 'comments'; song: Song }
  | { kind: 'source' }
  | { kind: 'logs'; id: string }
  | { kind: 'prompt'; title: string; value?: string; placeholder?: string; ok?: string; submit: (v: string) => any }
  | { kind: 'confirm'; title: string; text?: string; ok?: string; submit: () => any };

interface AppState {
  ready: boolean;
  version: string;
  settings: Settings;
  plugins: PluginInfo[];
  platforms: PlatformInfo[];
  accounts: AccountInfo[];
  custom: CustomSourceInfo[];
  downloads: DownloadItem[];
  library: Playlist[];
  liked: Set<string>;
  localFavs: Song[];
  stack: Route[];
  toasts: { id: number; text: string }[];
  modal: Modal | null;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  nowPlaying: boolean;
  queueOpen: boolean;
  epoch: number;
}

export const app = createStore<AppState>({
  ready: false, version: '', settings: DEFAULT_SETTINGS, plugins: [], platforms: [], accounts: [], custom: [], downloads: [],
  library: [], liked: new Set(), localFavs: [], stack: [{ page: 'home' }], toasts: [], modal: null, menu: null,
  nowPlaying: false, queueOpen: false, epoch: 0,
});
export const useApp = app.use;

export const browsable = (s: AppState) => s.platforms.filter((p) => p.state === 'enabled' && !p.sourceOnly);
export function currentPlatform(s: AppState = app.get()): PlatformInfo | undefined {
  const list = browsable(s);
  return list.find((p) => p.id === s.settings.platform) ?? list[0];
}
export const usePlatform = () => useApp(currentPlatform);
export const platformOf = (id: string) => app.get().platforms.find((p) => p.id === id);
export const accountOf = (id?: string, s: AppState = app.get()) => s.accounts.find((a) => a.provider === id && a.active);
export function can(source: string | undefined, cap: string, member?: string) {
  const c = source ? platformOf(source)?.caps[cap] : undefined;
  return !!c && (!member || c.members.includes(member));
}
export const capValue = (source: string, cap: string, name: string) => platformOf(source)?.caps[cap]?.values[name];

let toastId = 0;
export function toast(text: string) {
  if (!text) return;
  const id = ++toastId;
  app.set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text }] }));
  setTimeout(() => app.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 3200);
}
export async function attempt<R>(fn: () => Promise<R> | R, ok?: string): Promise<R | undefined> {
  try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(errText(e)); return undefined; }
}

export const modal = (m: Modal | null) => app.set({ modal: m });
export const confirmBox = (title: string, submit: () => any, text?: string, ok = '确定') => modal({ kind: 'confirm', title, text, submit, ok });
export const promptBox = (title: string, submit: (v: string) => any, value = '', placeholder = '') => modal({ kind: 'prompt', title, submit, value, placeholder });
export function openMenu(e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[]) {
  e.preventDefault(); e.stopPropagation();
  app.set({ menu: { x: e.clientX, y: e.clientY, items } });
}

const ROOTS = new Set(['home', 'explore', 'charts', 'liked', 'downloads', 'recent', 'collections', 'cloud', 'accounts', 'plugins', 'settings', 'report', 'search']);
export function go(r: Route) {
  app.set((s) => ({ stack: ROOTS.has(r.page) ? [r] : [...s.stack, r], nowPlaying: false }));
}
export const back = () => app.set((s) => ({ stack: s.stack.length > 1 ? s.stack.slice(0, -1) : s.stack }));

export async function setSettings(patch: Partial<Settings>) {
  app.set((s) => ({ settings: { ...s.settings, ...patch } }));
  const settings = await api.settings.set(patch);
  app.set({ settings });
}

export function selectPlatform(id: string) {
  void setSettings({ platform: id });
  app.set({ stack: [{ page: 'home' }] });
}

export async function refreshPlugins() {
  const [plugins, platforms] = await Promise.all([api.plugins.list(), api.plugins.platforms()]);
  app.set({ plugins, platforms });
}
export async function refreshAccounts() { app.set({ accounts: await api.accounts.list() }); }
export async function refreshCustom() { app.set({ custom: await api.custom.list() }); }
export async function refreshDownloads() { app.set({ downloads: await api.downloads.list() }); }

let libKey = '';
const otherLikes = new Set<string>();
const otherLikeJobs = new Map<string, Promise<void>>();
export async function refreshLibrary(force = false) {
  const s = app.get();
  const p = currentPlatform(s);
  const acc = accountOf(p?.id, s);
  const key = `${p?.id ?? ''}|${acc?.id ?? ''}`;
  if (!force && key === libKey) return;
  const changed = key !== libKey;
  libKey = key;
  if (changed) { otherLikes.clear(); otherLikeJobs.clear(); app.set({ library: [], liked: new Set(s.localFavs.map(songKey)) }); }
  if (!p || !acc) return;
  const [library, liked] = await Promise.all([api.catalog.library(p.id).catch(() => []), api.catalog.liked(p.id).catch(() => [])]);
  if (libKey !== key) return;
  const others = [...app.get().liked].filter((k) => otherLikes.has(k) && !k.startsWith(`${p.id}:`));
  app.set({ library, liked: new Set([...liked, ...app.get().localFavs].map(songKey).concat(others)) });
}

/** Loads the liked songs of platforms other than the current one, for mixed-platform lists. */
export function loadOtherLikes(sources: string[]) {
  const cur = currentPlatform()?.id;
  for (const source of sources) {
    const acc = accountOf(source);
    if (!acc || source === cur || !can(source, 'library@1')) continue;
    const key = `${source}@${acc.id}`;
    if (otherLikeJobs.has(key)) continue;
    otherLikeJobs.set(key, api.catalog.liked(source).then((songs) => {
      if (accountOf(source)?.id !== acc.id) { otherLikeJobs.delete(key); return; }
      const next = new Set(app.get().liked);
      for (const s of songs) { const k = songKey(s); otherLikes.add(k); next.add(k); }
      app.set({ liked: next });
    }, () => { otherLikeJobs.delete(key); }));
  }
}

export async function toggleLike(song: Song) {
  const k = songKey(song);
  const s = app.get();
  const onNow = !s.liked.has(k);
  const next = new Set(s.liked);
  if (onNow) next.add(k); else next.delete(k);
  if (song.source !== currentPlatform(s)?.id && accountOf(song.source, s)) { if (onNow) otherLikes.add(k); else otherLikes.delete(k); }
  app.set({ liked: next });
  const remote = !!accountOf(song.source) && can(song.source, 'mutations@1', 'likeSong');
  try {
    if (remote) await api.catalog.like(song, onNow);
    if (!remote || (!onNow && s.localFavs.some((f) => songKey(f) === k))) {
      await api.history.setFavorite(song, onNow);
      app.set({ localFavs: await api.history.favorites() });
    }
    toast(onNow ? (remote ? '已添加到我喜欢的音乐' : '已收藏到本机') : '已取消喜欢');
  } catch (e) {
    app.set({ liked: s.liked });
    toast(errText(e));
  }
}

export async function download(songs: Song[]) {
  const n = await attempt(() => api.downloads.add(songs));
  if (n !== undefined) toast(n ? `已加入下载队列（${n} 首）` : '这些歌曲已在下载列表中');
}

export async function stagePlugin(p: Promise<StagedInfo | null>) {
  const staged = await attempt(() => p);
  if (staged) modal({ kind: 'install', staged });
}

export async function boot() {
  const [info, settings, localFavs] = await Promise.all([api.app.info(), api.settings.get(), api.history.favorites()]);
  app.set({ version: info.version, settings, localFavs, liked: new Set(localFavs.map(songKey)) });
  await Promise.all([refreshPlugins(), refreshAccounts(), refreshCustom(), refreshDownloads()]);
  on('plugins', () => void refreshPlugins().then(() => refreshLibrary()));
  on('accounts', () => void refreshAccounts().then(() => refreshLibrary()));
  on('custom', () => void refreshCustom());
  let dlTimer: any;
  on('downloads', () => { clearTimeout(dlTimer); dlTimer = setTimeout(() => void refreshDownloads(), 120); });
  on('toast', toast);
  on('open-plugin', (f: string) => void stagePlugin(api.plugins.stageFile(f)));
  app.subscribe(() => {
    const s = app.get();
    const p = currentPlatform(s);
    if (`${p?.id ?? ''}|${accountOf(p?.id, s)?.id ?? ''}` !== libKey) void refreshLibrary();
  });
  app.set({ ready: true });
  void refreshLibrary();
  if (info.pendingFile) void stagePlugin(api.plugins.stageFile(info.pendingFile));
}

const memo = new Map<string, any>();
export function clearMemo(prefix = '') { for (const k of [...memo.keys()]) if (k.startsWith(prefix)) memo.delete(k); }

export function useLoad<R>(key: string | null, fn: (refresh: boolean) => Promise<R>, keep = true) {
  const [state, setState] = useState<{ key: string | null; data?: R; error?: string; loading: boolean }>(() => ({ key, data: key && keep ? memo.get(key) : undefined, loading: !!key && !(keep && memo.has(key)) }));
  const ref = useRef(fn);
  ref.current = fn;
  const gen = useRef(0);
  const run = (refresh: boolean) => {
    if (!key) { setState({ key, loading: false }); return; }
    const g = ++gen.current;
    setState((s) => ({ key, data: s.key === key ? s.data : memo.get(key), loading: true }));
    ref.current(refresh).then((data) => {
      if (keep) memo.set(key, data);
      if (g === gen.current) setState({ key, data, loading: false });
    }, (e) => { if (g === gen.current) setState((s) => ({ ...s, error: errText(e), loading: false })); });
  };
  useEffect(() => {
    if (key && keep && memo.has(key)) { gen.current++; setState({ key, data: memo.get(key), loading: false }); }
    else run(false);
    return () => { gen.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const mutate = (f: (d: R) => R) => setState((s) => {
    if (s.data === undefined) return s;
    const data = f(s.data);
    if (key && keep) memo.set(key, data);
    return { ...s, data };
  });
  const stale = state.key !== key;
  return { data: stale ? (key ? memo.get(key) as R | undefined : undefined) : state.data, error: stale ? undefined : state.error, loading: stale ? !!key : state.loading, reload: () => run(true), mutate };
}

export function fmtTime(ms: number) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function fmtCount(n?: number) {
  if (!n) return '';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(n >= 1e6 ? 0 : 1)}万`;
  return String(n);
}
export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
export function fmtDuration(ms: number) {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分钟`;
}
export const tid = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'x';
