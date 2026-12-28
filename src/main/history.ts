import { dataPath, readJSON, writeLater } from './store';
import { buildReport } from '../shared/report';
import { songKey, type PlayRecord, type Song } from '../shared/types';

interface HistoryData { songs: Record<string, Song>; records: PlayRecord[]; favorites: Song[]; searches: string[] }

export class History {
  private data: HistoryData;
  constructor() { this.data = { songs: {}, records: [], favorites: [], searches: [], ...readJSON<Partial<HistoryData>>(this.file, {}) }; }
  private get file() { return dataPath('history.json'); }
  private save() { writeLater(this.file, () => this.data, 1000); }

  record(song: Song, ms: number) {
    if (ms < 5000) return;
    const key = songKey(song);
    this.data.songs[key] = song;
    this.data.records.push({ key, at: Date.now(), ms: Math.round(ms) });
    if (this.data.records.length > 50000) this.data.records.splice(0, this.data.records.length - 50000);
    this.save();
  }

  recent(limit = 100): Song[] {
    const seen = new Set<string>();
    const out: Song[] = [];
    for (let i = this.data.records.length - 1; i >= 0 && out.length < limit; i--) {
      const k = this.data.records[i].key;
      if (seen.has(k) || !this.data.songs[k]) continue;
      seen.add(k);
      out.push(this.data.songs[k]);
    }
    return out;
  }

  report(days: number) { return buildReport(this.data.records, this.data.songs, days); }
  clear() { this.data.records = []; this.data.songs = {}; this.save(); }

  favorites() { return this.data.favorites; }
  setFavorite(song: Song, on: boolean) {
    const k = songKey(song);
    this.data.favorites = this.data.favorites.filter((s) => songKey(s) !== k);
    if (on) this.data.favorites.unshift(song);
    this.save();
  }

  searches() { return this.data.searches; }
  addSearch(q: string) {
    const t = q.trim();
    if (!t) return;
    this.data.searches = [t, ...this.data.searches.filter((s) => s !== t)].slice(0, 12);
    this.save();
  }
  clearSearches() { this.data.searches = []; this.save(); }
}
