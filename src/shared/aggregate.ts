import { normalize, parseTitle } from './match';
import type { Album, Artist, Playlist, Song } from './types';

export type SearchKind = 'songs' | 'albums' | 'artists' | 'playlists';
export type SearchItem = Song | Album | Artist | Playlist;

export const SEARCH_MEMBERS: Record<SearchKind, string> = {
  songs: 'searchSongs', albums: 'searchAlbums', artists: 'searchArtists', playlists: 'searchPlaylists',
};

interface Identity {
  base: string;
  editions: string;
  artists: Set<string>[];
  album: string;
  durationMs: number;
  tracks: number;
}

const decorated = (name: string) => /\p{So}|\p{Script=Han}[.。·,，'~_\-]+\s*$/u.test(name || '');
const PLAIN = new Set(['原版', '正式版', '完整版', '专辑版', 'albumversion', 'originalversion']);

function spellings(name: string): Set<string> {
  if (decorated(name)) return new Set([name.trim().toLowerCase()]);
  const t = parseTitle(name);
  return new Set([normalize(name), t.base, ...t.notes].filter(Boolean));
}

function credits(names: string[]): Set<string>[] {
  const out: Set<string>[] = [];
  for (const n of names) {
    const parts = (n || '').split(/[/、,，;；&＆]/).map((x) => x.trim()).filter(Boolean);
    if (parts.length > 1) {
      const first = spellings(parts[0]);
      first.add(normalize(n));
      out.push(first, ...parts.slice(1).map(spellings));
    } else out.push(spellings(n));
  }
  return out.filter((s) => s.size);
}

function identity(kind: SearchKind, item: SearchItem): Identity | null {
  if (kind === 'playlists') return null;
  if (kind === 'artists') {
    const name = (item as Artist).name;
    if (decorated(name)) return null;
    const s = spellings(name);
    return s.size ? { base: '', editions: '', artists: [s], album: '', durationMs: 0, tracks: 0 } : null;
  }
  const song = kind === 'songs' ? (item as Song) : null;
  const album = song ? parseTitle(song.album).base : '';
  if (song && !album) return null;
  const t = parseTitle((item as Song | Album).title);
  const artists = credits(song ? song.artists.map((a) => a.name) : [(item as Album).artist]);
  if (!t.base || !artists.length) return null;
  const named = t.notes.filter((n) => !PLAIN.has(n) && /(版|本|ver|version|mix|remaster(ed)?|deluxe|edition)$|^(part|pt|vol|disc)?\d+$|^第.+[集章部季辑期]/.test(n));
  const editions = [...new Set([...t.versions, ...named])].sort().join('|');
  return { base: t.base, editions, artists, album, durationMs: song?.durationMs ?? 0, tracks: song ? 0 : ((item as Album).trackCount ?? 0) };
}

const overlaps = (a: Set<string>, b: Set<string>) => [...a].some((x) => b.has(x));

function same(kind: SearchKind, a: Identity, b: Identity) {
  if (a.base !== b.base || a.editions !== b.editions) return false;
  if (kind === 'artists') return overlaps(a.artists[0], b.artists[0]);
  if (!b.artists.some((x) => overlaps(x, a.artists[0])) || !a.artists.some((x) => overlaps(x, b.artists[0]))) return false;
  if (kind === 'songs') {
    if (a.album !== b.album || a.durationMs <= 0 || b.durationMs <= 0) return false;
    return Math.abs(a.durationMs - b.durationMs) <= (a.editions.includes('live') ? 1000 : 3000);
  }
  if (a.tracks <= 0 || b.tracks <= 0) return true;
  const small = Math.min(a.tracks, b.tracks), large = Math.max(a.tracks, b.tracks);
  return large - small <= 2 ? small > 1 || large === 1 : small >= large * 0.7;
}

const bucketsOf = (kind: SearchKind, id: Identity | null) => (!id ? [] : kind === 'artists' ? [...id.artists[0]] : [id.base]);

export interface SearchPageResult { items: any[]; total?: number; hasMore: boolean }
export type SearchFetch = (source: string, offset: number, limit: number) => Promise<SearchPageResult>;

interface Hit { item: SearchItem; rank: number; id: Identity | null }
interface Group { hits: Hit[]; shown: SearchItem }
interface Source { offset: number; hasMore: boolean; seen: Set<string>; total?: number; error?: string; inflight?: Promise<void> }

export interface SearchResult { item: any; versions: any[] }
export interface SearchSnapshot {
  results: SearchResult[];
  loading: boolean;
  pending: string[];
  failed: { source: string; error: string }[];
  hasMore: boolean;
  total?: number;
}

/** Searches several platforms at once and merges the same song, album or artist into one result. */
export class SearchFeed {
  private sources = new Map<string, Source>();
  private groups: Group[] = [];
  private buckets = new Map<string, number[]>();
  private arrived: Hit[] = [];
  private round: Promise<void> | null = null;
  private wake?: () => void;
  private subs = new Set<() => void>();
  private snap: SearchSnapshot;
  private started = false;
  private readonly merge: boolean;
  private readonly limit: number;

  constructor(
    private kind: SearchKind,
    private order: string[],
    private fetch: SearchFetch,
    private opts: { grace?: number; prefers?: (item: any) => boolean } = {},
  ) {
    this.merge = order.length > 1 && kind !== 'playlists';
    this.limit = kind === 'songs' || order.length < 2 ? 30 : 20;
    for (const s of order) this.sources.set(s, { offset: 0, hasMore: true, seen: new Set() });
    this.snap = this.build();
  }

  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  snapshot = () => this.snap;

  start() {
    if (this.started) return;
    this.started = true;
    void this.next();
  }

  next(): Promise<void> {
    if (this.round) return this.round;
    const todo = this.order.filter((s) => { const x = this.sources.get(s)!; return x.hasMore && !x.inflight && !x.error; });
    return this.run(todo);
  }

  retry(): Promise<void> {
    if (this.round) return this.round;
    const todo = this.order.filter((s) => this.sources.get(s)!.error);
    for (const s of todo) this.sources.get(s)!.error = undefined;
    return this.run(todo);
  }

  /** Shows another platform's version of a merged result. */
  pick(index: number, source: string) {
    const g = this.groups[index];
    const h = g?.hits.find((x) => x.item.source === source);
    if (!h) return;
    g.shown = h.item;
    this.publish();
  }

  private run(todo: string[]) {
    if (!todo.length) return Promise.resolve();
    let answered = false;
    let elapsed = false;
    this.round = new Promise<void>((done) => {
      const timer = setTimeout(() => { elapsed = true; this.wake?.(); }, this.opts.grace ?? 2500);
      this.wake = () => {
        const busy = todo.some((s) => this.sources.get(s)!.inflight);
        if (busy && !(elapsed && answered)) return;
        clearTimeout(timer);
        this.wake = undefined;
        this.round = null;
        this.flush();
        done();
      };
      for (const s of todo) this.load(s, () => { answered = true; });
    });
    this.publish();
    return this.round;
  }

  private load(source: string, onAnswer: () => void) {
    const x = this.sources.get(source)!;
    const offset = x.offset;
    x.inflight = this.fetch(source, offset, this.limit).then((page) => {
      let added = 0;
      page.items.forEach((item, i) => {
        if (x.seen.has(item.id)) return;
        x.seen.add(item.id);
        added++;
        this.arrived.push({ item, rank: offset + i, id: this.merge ? identity(this.kind, item) : null });
      });
      x.offset = offset + page.items.length;
      x.total = page.total;
      x.hasMore = page.hasMore && added > 0;
      onAnswer();
    }, (e) => {
      x.error = e instanceof Error ? e.message : String(e);
    }).finally(() => {
      x.inflight = undefined;
      if (this.wake) this.wake();
      else this.flush();
    });
  }

  private find(hit: Hit, groups: Group[], buckets: Map<string, number[]>) {
    if (!hit.id) return -1;
    const seen = new Set<number>();
    for (const b of bucketsOf(this.kind, hit.id)) for (const i of buckets.get(b) ?? []) seen.add(i);
    for (const i of [...seen].sort((a, b) => a - b)) {
      const g = groups[i];
      if (!same(this.kind, g.hits[0].id!, hit.id)) continue;
      if (this.kind !== 'songs' && g.hits.some((h) => h.item.source === hit.item.source)) return -1;
      return i;
    }
    return -1;
  }

  private index(groups: Group[], buckets: Map<string, number[]>, g: Group) {
    const i = groups.push(g) - 1;
    for (const b of bucketsOf(this.kind, g.hits[0].id)) {
      const list = buckets.get(b);
      if (list) list.push(i); else buckets.set(b, [i]);
    }
  }

  private flush() {
    const pos = (h: Hit) => this.order.indexOf(h.item.source);
    const batch = this.arrived.sort((a, b) => a.rank - b.rank || pos(a) - pos(b));
    this.arrived = [];
    const fresh: Group[] = [];
    const freshBuckets = new Map<string, number[]>();
    for (const h of batch) {
      const old = this.find(h, this.groups, this.buckets);
      if (old >= 0) { this.groups[old].hits.push(h); continue; }
      const now = this.find(h, fresh, freshBuckets);
      if (now >= 0) { fresh[now].hits.push(h); continue; }
      this.index(fresh, freshBuckets, { hits: [h], shown: h.item });
    }
    const score = (g: Group) => {
      const best = new Map<string, number>();
      for (const h of g.hits) best.set(h.item.source, Math.min(best.get(h.item.source) ?? Infinity, h.rank));
      let s = 0;
      for (const r of best.values()) s += 1 / (10 + r);
      return s;
    };
    const prefers = this.opts.prefers ?? (() => true);
    fresh.map((g, i) => ({ g, i, s: score(g) })).sort((a, b) => b.s - a.s || a.i - b.i).forEach(({ g }) => {
      const byPlatform = [...g.hits].sort((a, b) => pos(a) - pos(b) || a.rank - b.rank);
      g.shown = (byPlatform.find((h) => prefers(h.item)) ?? byPlatform[0]).item;
      this.index(this.groups, this.buckets, g);
    });
    this.publish();
  }

  private build(): SearchSnapshot {
    const list = this.order.map((s) => [s, this.sources.get(s)!] as const);
    const pending = list.filter(([, x]) => x.inflight).map(([s]) => s);
    const failed = list.filter(([, x]) => x.error).map(([source, x]) => ({ source, error: x.error! }));
    const hasMore = list.some(([, x]) => x.hasMore && !x.error && !x.inflight);
    const results = this.groups.map((g) => {
      const versions = [g.shown];
      for (const s of this.order) {
        if (s === g.shown.source) continue;
        const h = g.hits.find((x) => x.item.source === s);
        if (h) versions.push(h.item);
      }
      return { item: g.shown, versions };
    });
    const total = this.order.length === 1 ? list[0][1].total : !hasMore && !pending.length && !failed.length ? results.length : undefined;
    return { results, loading: !!this.round || !this.started, pending, failed, hasMore, total };
  }

  private publish() {
    this.snap = this.build();
    this.subs.forEach((f) => f());
  }
}
