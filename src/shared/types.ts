export const QUALITIES = ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'] as const;
export type Quality = (typeof QUALITIES)[number];

export const QUALITY_NAMES: Record<Quality, string> = {
  standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损',
  hires: 'Hi-Res', jyeffect: '高清臻音', sky: '全景声', jymaster: '母带',
};

export function qualityRank(q?: string | null): number {
  switch (q) {
    case 'standard': return 1;
    case 'higher': return 2;
    case 'exhigh': return 3;
    case 'lossless': return 4;
    case 'jyeffect': return 5;
    case 'hires': return 6;
    case 'sky': return 6;
    case 'jymaster': return 7;
    default: return 0;
  }
}

export interface Credit { id?: string; name: string }

export interface Song {
  source: string;
  id: string;
  title: string;
  artists: Credit[];
  album: string;
  albumId?: string;
  durationMs: number;
  coverUrl?: string;
  fee: number;
  data: Record<string, any>;
}

export interface Playlist {
  source: string;
  id: string;
  title: string;
  coverUrl?: string;
  trackCount: number;
  ownerId?: string;
  isOwned?: boolean;
  isSubscribed?: boolean;
  isLiked?: boolean;
  type: string;
  subtitle?: string;
  playCount?: number;
  creatorName?: string;
  description?: string;
  data: Record<string, any>;
}

export interface Album {
  source: string;
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  trackCount?: number;
  releaseDate?: number;
  releaseType?: string;
  description?: string;
}

export interface Artist {
  source: string;
  id: string;
  name: string;
  coverUrl?: string;
  description?: string;
  songCount?: number;
  albumCount?: number;
}

export const songKey = (s: { source: string; id: string }) => `${s.source}:${s.id}`;
export const artistNames = (s: Song) => s.artists.map((a) => a.name).join(' / ');

export interface Capability { members: string[]; values: Record<string, any> }

export interface PlatformInfo {
  id: string;
  pluginId: string;
  name: string;
  shortName: string;
  color: string;
  caps: Record<string, Capability>;
  state: SourceState;
  sourceOnly: boolean;
}

export type SourceState = 'enabled' | 'matchOnly' | 'disabled';

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  permissions: string[];
  hosts: string[];
  sources: { id: string; name: string; requires: string[]; state: SourceState; notice?: string }[];
  status: 'stopped' | 'starting' | 'running' | 'failed';
  error?: string;
  approved: boolean;
  signed: boolean;
  origin: string;
  update?: { version: string; url: string; sha256?: string };
}

export interface StagedInfo {
  token: string;
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  permissions: string[];
  hosts: string[];
  sources: { id: string; name: string; requires: string[]; notice?: string }[];
  signed: boolean;
  replacing?: string;
}

export interface IndexEntry { id: string; name: string; version: string; description?: string; author?: string; url: string; sha256?: string }
export interface PluginIndex { url: string; name: string; entries: IndexEntry[] }

export interface AccountInfo {
  id: string;
  provider: string;
  userID: string;
  nickname: string;
  avatarURL?: string;
  membership?: string;
  active: boolean;
}

export interface Comment {
  id: string;
  content: string;
  time: number;
  likedCount: number;
  liked: boolean;
  user: { id?: string; nickname: string; avatarUrl?: string };
  replyTo?: { nickname: string; content: string };
}

export type SourceMode = 'auto' | 'official' | 'custom';

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  quality: Quality;
  sourceMode: SourceMode;
  preferSpatial: boolean;
  crossfade: number;
  cacheLimitMB: number;
  cacheEnabled: boolean;
  downloadDir: string;
  downloadQuality: Quality;
  showTranslation: boolean;
  showRomanization: boolean;
  lyricFallback: boolean;
  lyricFontSize: number;
  closeToTray: boolean;
  volume: number;
  platform: string;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  quality: 'exhigh',
  sourceMode: 'auto',
  preferSpatial: false,
  crossfade: 0,
  cacheLimitMB: 2048,
  cacheEnabled: true,
  downloadDir: '',
  downloadQuality: 'lossless',
  showTranslation: true,
  showRomanization: false,
  lyricFallback: true,
  lyricFontSize: 30,
  closeToTray: false,
  volume: 0.8,
  platform: '',
};

export interface ResolvedStream {
  token: string;
  url: string;
  sourceId: string;
  sourceName: string;
  quality?: Quality;
  title?: string;
  format?: string;
  bitrate?: number;
  local?: boolean;
  trial?: boolean;
}

export interface SourceOption {
  sourceId: string;
  sourceName: string;
  kind: 'own' | 'platform' | 'plugin' | 'custom';
  options: { quality: Quality; title: string; restriction?: string; pin?: string }[];
}

export interface CustomSourceInfo {
  id: string;
  name: string;
  version?: string;
  author?: string;
  description?: string;
  enabled: boolean;
  status: 'stopped' | 'starting' | 'ready' | 'failed';
  error?: string;
  platforms: Record<string, string[]>;
}

export interface DownloadItem {
  key: string;
  song: Song;
  quality: Quality;
  status: 'queued' | 'downloading' | 'done' | 'failed' | 'paused';
  received: number;
  total: number;
  file?: string;
  ext?: string;
  error?: string;
  addedAt: number;
}

export interface PlayRecord {
  key: string;
  at: number;
  ms: number;
}

export interface ListeningReport {
  totalMs: number;
  plays: number;
  songs: number;
  artists: number;
  days: { day: string; ms: number }[];
  hours: number[];
  topSongs: { song: Song; plays: number; ms: number }[];
  topArtists: { name: string; plays: number; ms: number; coverUrl?: string }[];
  topAlbums: { name: string; plays: number; ms: number; coverUrl?: string }[];
}

export interface HomeSection {
  id: string;
  title: string;
  kind: 'songs' | 'playlists' | 'albums' | 'artists';
  items: any[];
}

export interface HomeData {
  daily: Song[];
  dailyTitle: string;
  fm: boolean;
  radar: Playlist[];
  scenes: { title: string; mode: string; sceneId?: number }[];
  sections: HomeSection[];
}
