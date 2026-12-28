import { api, errText, on, type Lyrics, type ResolveOptions } from './api';
import { app, createStore, setSettings, toast } from './store';
import { artistNames, songKey, type ResolvedStream, type Song } from '../shared/types';

export type Repeat = 'all' | 'one' | 'off';
export type Feed = { kind: 'fm'; source: string } | { kind: 'scene' | 'radio'; source: string; req: any; title: string };

interface PlayerState {
  queue: Song[];
  index: number;
  playing: boolean;
  loading: boolean;
  stream: ResolvedStream | null;
  error: string | null;
  repeat: Repeat;
  shuffle: boolean;
  feed: Feed | null;
  lyrics: Lyrics | null;
  lyricsLoading: boolean;
  context: string;
}

export const player = createStore<PlayerState>({
  queue: [], index: -1, playing: false, loading: false, stream: null, error: null, repeat: 'all', shuffle: false,
  feed: null, lyrics: null, lyricsLoading: false, context: '',
});
export const clock = createStore({ pos: 0, dur: 0 });
export const usePlayer = player.use;
export const useClock = clock.use;
export const currentSong = (s: PlayerState = player.get()): Song | undefined => s.queue[s.index];

const decks = [new Audio(), new Audio()];
decks.forEach((d) => { d.preload = 'auto'; });
let deck = 0;
const active = () => decks[deck];
let gen = 0;
let exclude: string[] = [];
let listened = 0;
let lastTick = 0;
let reported: Song | null = null;
let fade: { from: HTMLAudioElement; start: number; ms: number; timer: any } | null = null;
let prefetch: { key: string; p: Promise<ResolvedStream> } | null = null;
let nextShuffle: number | null = null;
let failures = 0;
let resumeAt = 0;
let feedBusy = false;
let volume = 0.8;

function applyVolume() {
  if (fade) {
    const t = Math.max(0, Math.min(1, (performance.now() - fade.start) / fade.ms));
    active().volume = volume * Math.sin((t * Math.PI) / 2);
    fade.from.volume = volume * Math.cos((t * Math.PI) / 2);
    if (t >= 1) endFade();
  } else active().volume = volume;
}
function endFade() {
  if (!fade) return;
  clearInterval(fade.timer);
  fade.from.pause();
  fade.from.removeAttribute('src');
  fade.from.load();
  fade = null;
  active().volume = volume;
}

function finishReport(completed: boolean) {
  const song = reported;
  if (!song) return;
  reported = null;
  const { pos, dur } = clock.get();
  if (listened >= 5000) void api.history.record(song, listened);
  void api.catalog.report(song, { type: 'end', position: pos / 1000, progress: pos / 1000, duration: dur / 1000, completed });
  listened = 0;
}

function nextIndex(auto: boolean): number {
  const { queue, index, repeat, shuffle, feed } = player.get();
  if (!queue.length) return -1;
  if (auto && repeat === 'one') return index;
  if (shuffle && !feed && queue.length > 1) {
    if (nextShuffle === null || nextShuffle >= queue.length || nextShuffle === index) {
      do nextShuffle = Math.floor(Math.random() * queue.length); while (nextShuffle === index);
    }
    return nextShuffle;
  }
  if (index + 1 < queue.length) return index + 1;
  if (feed) return -1;
  return repeat === 'off' && auto ? -1 : 0;
}

async function load(index: number, opts: { fadeMs?: number; at?: number; resolve?: ResolveOptions; autoplay?: boolean; keepLyrics?: boolean } = {}) {
  const song = player.get().queue[index];
  if (!song) return;
  const g = ++gen;
  finishReport(!!opts.fadeMs);
  endFade();
  if (opts.fadeMs && !active().paused) {
    const from = active();
    deck = 1 - deck;
    fade = { from, start: Infinity, ms: opts.fadeMs, timer: setInterval(applyVolume, 50) };
  } else {
    active().pause();
    active().removeAttribute('src');
    active().load();
  }
  if (!opts.resolve?.exclude) exclude = [];
  resumeAt = opts.at ?? 0;
  listened = 0;
  nextShuffle = null;
  clock.set({ pos: resumeAt, dur: song.durationMs });
  player.set({ index, loading: true, error: null, stream: null, playing: opts.autoplay !== false, ...(opts.keepLyrics ? {} : { lyrics: null, lyricsLoading: true }) });
  if (!opts.keepLyrics) {
    const key = songKey(song);
    api.player.lyrics(song).then((l) => l, () => ({ lines: [] })).then((lyrics) => {
      const c = currentSong();
      if (c && songKey(c) === key) player.set({ lyrics, lyricsLoading: false });
    });
  }
  updateSession(song);
  void topUp();
  try {
    const key = songKey(song);
    const pre = !opts.resolve && prefetch?.key === key ? prefetch.p : null;
    prefetch = null;
    const stream = await (pre ? pre.catch(() => api.player.resolve(song)) : api.player.resolve(song, opts.resolve));
    if (g !== gen) return;
    player.set({ stream });
    const a = active();
    a.src = stream.url;
    applyVolume();
    if (resumeAt) a.addEventListener('loadedmetadata', () => { if (g === gen) a.currentTime = resumeAt / 1000; }, { once: true });
    if (player.get().playing) await a.play().catch((e) => { if (e?.name !== 'AbortError') throw e; });
    if (g !== gen) return;
    if (fade) fade.start = performance.now();
    player.set({ loading: false });
    reported = song;
    void api.catalog.report(song, { type: 'start', position: resumeAt / 1000, quality: stream.quality ?? null });
    if (stream.trial) toast('当前音源仅提供试听片段');
  } catch (e) {
    if (g === gen) fail(errText(e));
  }
}

function fail(message: string) {
  const s = player.get();
  const stream = s.stream;
  if (stream && exclude.length < 3) {
    exclude = [...exclude, stream.sourceId];
    void load(s.index, { at: clock.get().pos, resolve: { exclude }, keepLyrics: true });
    return;
  }
  endFade();
  failures++;
  player.set({ loading: false, playing: false, error: message });
  toast(`无法播放：${message}`);
  if (failures < 3 && s.queue.length > 1) {
    const g = gen;
    setTimeout(() => { if (g === gen) next(true); }, 1200);
  }
}

async function topUp() {
  const s = player.get();
  const feed = s.feed;
  if (!feed || feedBusy || s.index < s.queue.length - 3) return;
  feedBusy = true;
  try {
    let songs: Song[];
    if (feed.kind === 'fm') songs = await api.catalog.fm(feed.source);
    else {
      if (feed.req.state.hasMore === false) return;
      const r = await api.catalog.sceneFeed(feed.source, { ...feed.req, excluding: s.queue.slice(-30).map((x) => x.id) });
      songs = r.songs;
      feed.req = { ...feed.req, state: r.state };
    }
    if (player.get().feed !== feed) return;
    const have = new Set(player.get().queue.map(songKey));
    const add = songs.filter((x) => !have.has(songKey(x)));
    if (add.length) player.set((p) => ({ queue: [...p.queue, ...add] }));
  } catch {} finally { feedBusy = false; }
}

for (const a of decks) {
  a.addEventListener('timeupdate', () => {
    if (a !== active()) return;
    const now = performance.now();
    if (!a.paused && lastTick) listened += Math.min(1000, now - lastTick);
    lastTick = now;
    const pos = a.currentTime * 1000;
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration * 1000 : clock.get().dur;
    clock.set({ pos, dur });
    if (pos > 2000) failures = 0;
    if (!dur || a.paused) return;
    const left = dur - pos;
    const cf = app.get().settings.crossfade * 1000;
    const s = player.get();
    if (left < Math.max(20000, cf + 8000) && s.repeat !== 'one') {
      const n = nextIndex(true);
      const ns = s.queue[n];
      if (ns && prefetch?.key !== songKey(ns)) {
        const p = api.player.resolve(ns);
        p.catch(() => {});
        prefetch = { key: songKey(ns), p };
      }
      if (cf > 0 && ns && left <= cf && dur > cf * 3 && !fade && !s.loading) void load(n, { fadeMs: cf });
    }
  });
  a.addEventListener('ended', () => {
    if (a !== active()) return;
    finishReport(true);
    next(true);
  });
  a.addEventListener('error', () => {
    if (a !== active() || !a.getAttribute('src') || !player.get().stream) return;
    fail('音频加载失败');
  });
  a.addEventListener('waiting', () => { if (a === active() && player.get().playing) player.set({ loading: true }); });
  a.addEventListener('pause', () => {
    if (a === active() && a.paused && !a.ended && a.getAttribute('src') && player.get().stream && !player.get().loading) player.set({ playing: false });
  });
  a.addEventListener('playing', () => { if (a === active()) { lastTick = performance.now(); player.set({ loading: false, playing: true }); } });
}

export function playList(songs: Song[], start = 0, context = '', feed: Feed | null = null) {
  if (!songs.length) return;
  failures = 0;
  player.set({ queue: songs.slice(), context, feed });
  void load(Math.max(0, Math.min(start, songs.length - 1)));
}

export function shufflePlay(songs: Song[], context = '') {
  if (!songs.length) return;
  player.set({ shuffle: true });
  playList(songs, Math.floor(Math.random() * songs.length), context);
}

export async function startFm(source: string) {
  try {
    const songs = await api.catalog.fm(source);
    if (!songs.length) return toast('暂时没有推荐歌曲');
    playList(songs, 0, '私人漫游', { kind: 'fm', source });
  } catch (e) { toast(errText(e)); }
}

export async function startScene(source: string, scene: { title: string; mode: string; sceneId?: number }) {
  const req = { kind: 'scene', scene, state: { startedAt: Math.floor(Date.now() / 1000), requestCount: 0, cursor: '', hasMore: true } };
  try {
    const r = await api.catalog.sceneFeed(source, req);
    if (!r.songs.length) return toast('此场景暂无推荐歌曲');
    playList(r.songs, 0, scene.title, { kind: 'scene', source, title: scene.title, req: { ...req, state: r.state } });
  } catch (e) { toast(errText(e)); }
}

export function radioFeed(source: string, title: string, r: any): Feed {
  return {
    kind: 'radio', source, title,
    req: {
      kind: 'radio', radio: { id: String(r.radio.id), flowType: r.radio.flowType ?? 2, triggerInfo: r.radio.triggerInfo ?? '' },
      state: { startedAt: r.startedAt ?? Math.floor(Date.now() / 1000), requestCount: r.requestCount ?? 1, cursor: r.cursor ?? '', hasMore: r.hasMore ?? true },
    },
  };
}

export function toggle() {
  const s = player.get();
  if (!currentSong(s)) return;
  if (!s.stream) {
    if (s.loading) { player.set({ playing: !s.playing }); return; }
    failures = 0;
    void load(s.index, { at: clock.get().pos, keepLyrics: !!s.lyrics });
    return;
  }
  const a = active();
  if (a.paused) { void a.play().catch(() => {}); player.set({ playing: true }); }
  else { endFade(); a.pause(); player.set({ playing: false }); }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = player.get().playing ? 'playing' : 'paused';
}

export function next(auto = false) {
  const n = nextIndex(auto);
  if (n < 0) {
    const s = player.get();
    if (s.feed) {
      void topUp().then(() => { const t = player.get(); if (t.index + 1 < t.queue.length) void load(t.index + 1); else player.set({ playing: false }); });
      return;
    }
    player.set({ playing: false });
    return;
  }
  if (!auto) failures = 0;
  void load(n);
}

export function prev() {
  const s = player.get();
  if (!s.queue.length) return;
  if (clock.get().pos > 4000) return seek(0);
  void load(s.index > 0 ? s.index - 1 : s.queue.length - 1);
}

export function jump(i: number) { failures = 0; void load(i); }

export function seek(ms: number) {
  const a = active();
  clock.set({ pos: ms });
  if (player.get().stream && a.readyState > 0) a.currentTime = ms / 1000;
  else resumeAt = ms;
}

export function setVolume(v: number, persist = false) {
  volume = Math.max(0, Math.min(1, v));
  applyVolume();
  app.set((s) => ({ settings: { ...s.settings, volume } }));
  if (persist) void setSettings({ volume });
}

export function cycleRepeat() {
  const order: Repeat[] = ['all', 'one', 'off'];
  player.set((s) => ({ repeat: order[(order.indexOf(s.repeat) + 1) % 3] }));
}
export const toggleShuffle = () => player.set((s) => ({ shuffle: !s.shuffle }));

export function playNext(song: Song) {
  const s = player.get();
  if (!s.queue.length || s.index < 0) return playList([song]);
  const k = songKey(song);
  if (songKey(s.queue[s.index]) === k) return;
  const cur = s.queue[s.index];
  const q = s.queue.filter((x) => songKey(x) !== k);
  const i = q.indexOf(cur);
  q.splice(i + 1, 0, song);
  player.set({ queue: q, index: i });
  nextShuffle = i + 1;
  prefetch = null;
  toast('已添加到下一首播放');
}

export function removeFromQueue(i: number) {
  const s = player.get();
  const q = s.queue.filter((_, j) => j !== i);
  if (!q.length) return clearQueue();
  if (i === s.index) { player.set({ queue: q }); void load(Math.min(i, q.length - 1)); return; }
  player.set({ queue: q, index: i < s.index ? s.index - 1 : s.index });
}

export function clearQueue() {
  gen++;
  finishReport(false);
  endFade();
  active().pause();
  active().removeAttribute('src');
  player.set({ queue: [], index: -1, playing: false, loading: false, stream: null, lyrics: null, feed: null, error: null });
  clock.set({ pos: 0, dur: 0 });
}

export function switchSource(pick: NonNullable<ResolveOptions['pick']>) {
  const s = player.get();
  void load(s.index, { at: clock.get().pos, resolve: { pick }, keepLyrics: true });
}

export async function dislikeCurrent() {
  const s = player.get();
  const song = currentSong(s);
  if (!song) return;
  try {
    const replacement = await api.catalog.dislike(song, s.feed?.kind === 'fm' ? 'fm' : 'daily');
    if (replacement) player.set((p) => ({ queue: [...p.queue, replacement] }));
    removeFromQueue(s.index);
  } catch (e) { toast(errText(e)); }
}

function updateSession(song: Song) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song.title, artist: artistNames(song), album: song.album,
    artwork: song.coverUrl ? [{ src: song.coverUrl, sizes: '512x512' }] : [],
  });
  navigator.mediaSession.playbackState = 'playing';
}

export async function initPlayer() {
  volume = app.get().settings.volume;
  applyVolume();
  const saved = await api.app.loadState().catch(() => null);
  if (saved?.queue?.length && saved.index >= 0 && saved.index < saved.queue.length) {
    const song: Song = saved.queue[saved.index];
    player.set({ queue: saved.queue, index: saved.index, repeat: saved.repeat ?? 'all', shuffle: !!saved.shuffle, context: saved.context ?? '' });
    clock.set({ pos: saved.pos ?? 0, dur: song.durationMs });
    updateSession(song);
    navigator.mediaSession.playbackState = 'paused';
  }
  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => { if (!player.get().playing) toggle(); });
    ms.setActionHandler('pause', () => { if (player.get().playing) toggle(); });
    ms.setActionHandler('nexttrack', () => next());
    ms.setActionHandler('previoustrack', prev);
    ms.setActionHandler('seekto', (d) => { if (d.seekTime != null) seek(d.seekTime * 1000); });
  }
  on('media', (cmd: string) => {
    if (cmd === 'toggle') toggle();
    else if (cmd === 'next') next();
    else if (cmd === 'prev') prev();
    else if (cmd === 'search') { app.set({ nowPlaying: false }); document.querySelector<HTMLInputElement>('[data-testid="shell_topbar_search_input"]')?.focus(); }
  });
  const save = () => {
    const s = player.get();
    const from = Math.max(0, Math.min(s.index - 100, s.queue.length - 300));
    void api.app.saveState({ queue: s.queue.slice(from, from + 300), index: s.index - from, repeat: s.repeat, shuffle: s.shuffle, context: s.context, pos: clock.get().pos });
  };
  let last = '';
  player.subscribe(() => {
    const s = player.get();
    const k = `${s.index}|${s.queue.length}|${s.repeat}|${s.shuffle}|${s.playing}|${currentSong(s)?.id}`;
    if (k !== last) { last = k; save(); }
  });
  setInterval(() => { if (player.get().playing) save(); }, 10000);
  window.addEventListener('beforeunload', () => { finishReport(false); save(); });
}

export function ensureLyrics() {
  const s = player.get();
  const song = currentSong(s);
  if (!song || s.lyrics || s.lyricsLoading) return;
  player.set({ lyricsLoading: true });
  api.player.lyrics(song).then((l) => l, () => ({ lines: [] })).then((lyrics) => {
    if (currentSong() === song) player.set({ lyrics, lyricsLoading: false });
  });
}

export const livePosition = () => (player.get().stream && active().readyState > 0 ? active().currentTime * 1000 : clock.get().pos);
