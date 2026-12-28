import type * as T from '../shared/types';
import type { ParsedLyrics } from '../shared/lyrics';
import type { Catalog } from '../main/catalog';
import type { History } from '../main/history';

interface Bridge {
  platform: string;
  invoke(method: string, ...args: unknown[]): Promise<any>;
  on(channel: string, fn: (payload: any) => void): () => void;
  pathFor(file: File): string;
}
declare global { interface Window { coda: Bridge } }

type Remote<O> = { [K in keyof O]: O[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never };

export type Lyrics = ParsedLyrics & { origin?: string };
export interface ResolveOptions { quality?: T.Quality; exclude?: string[]; pick?: { sourceId: string; quality: T.Quality; pin?: string } }
export interface LogLine { at: number; level: string; message: string }

interface Api {
  app: {
    info(): Promise<{ version: string; platform: string; pendingFile?: string }>;
    openExternal(url: string): Promise<void>;
    showFile(file: string): Promise<void>;
    openDataDir(): Promise<string>;
    loadState(): Promise<any>;
    saveState(s: any): Promise<void>;
  };
  settings: { get(): Promise<T.Settings>; set(p: Partial<T.Settings>): Promise<T.Settings>; chooseDownloadDir(): Promise<string | null> };
  plugins: {
    list(): Promise<T.PluginInfo[]>; platforms(): Promise<T.PlatformInfo[]>;
    choose(dir?: boolean): Promise<T.StagedInfo | null>; stageFile(f: string): Promise<T.StagedInfo>;
    stageUrl(url: string, sha?: string, index?: string): Promise<T.StagedInfo>; stageLink(url: string): Promise<T.StagedInfo | null>;
    install(token: string): Promise<string>; discard(token: string): Promise<void>;
    setState(source: string, state: T.SourceState): Promise<void>; uninstall(id: string): Promise<void>;
    clearData(id: string): Promise<void>; restart(id: string): Promise<void>; logs(id: string): Promise<LogLine[]>;
    indexes(): Promise<T.PluginIndex[]>; addIndex(url: string): Promise<void>; removeIndex(url: string): Promise<void>;
    checkUpdates(): Promise<number>;
  };
  accounts: {
    list(): Promise<T.AccountInfo[]>; begin(p: string): Promise<void>; end(p: string, key?: string): Promise<void>;
    createQr(p: string, ch?: string): Promise<{ key: string; image: string; prompt: string }>;
    checkQr(p: string, key: string): Promise<{ status: string; message?: string }>;
    sendSms(p: string, phone: string): Promise<number>; smsLogin(p: string, phone: string, code: string): Promise<void>;
    webLogin(p: string): Promise<void>; use(id: string): Promise<void>; signOut(p: string): Promise<void>;
    remove(id: string): Promise<void>; export(): Promise<boolean>; import(): Promise<number | null>;
  };
  catalog: Remote<Omit<Catalog, 'call' | 'has' | 'value' | 'uploadCloud'>>;
  player: {
    resolve(s: T.Song, o?: ResolveOptions): Promise<T.ResolvedStream>;
    options(s: T.Song): Promise<T.SourceOption[]>;
    lyrics(s: T.Song): Promise<Lyrics>;
  };
  custom: {
    list(): Promise<T.CustomSourceInfo[]>; importFile(): Promise<any>; importPath(f: string): Promise<any>;
    importUrl(url: string): Promise<any>; setEnabled(id: string, on: boolean): Promise<void>;
    reload(id: string): Promise<void>; remove(id: string): Promise<void>;
  };
  downloads: {
    list(): Promise<T.DownloadItem[]>; add(songs: T.Song[]): Promise<number>; pause(k: string): Promise<void>;
    resume(k: string): Promise<void>; remove(k: string): Promise<void>; cacheSize(): Promise<number>; clearCache(): Promise<void>;
  };
  history: Remote<History>;
  cloud: { upload(source: string): Promise<number> };
}

const group = (g: string) => new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => window.coda.invoke(`${g}.${name}`, ...args) });
export const api = new Proxy({}, { get: (_, g: string) => group(g) }) as Api;
export const on = (channel: string, fn: (payload: any) => void) => window.coda.on(channel, fn);
export const isMac = window.coda.platform === 'darwin';
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
