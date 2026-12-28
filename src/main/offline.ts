import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataPath, ensureDir, errorMessage, readJSON, writeLater } from './store';
import { fetchWhole, type StreamSpec } from './media';
import { artistNames, qualityRank, songKey, type DownloadItem, type Quality, type Song } from '../shared/types';

interface CacheEntry { key: string; file: string; quality?: Quality; sourceId: string; sourceName: string; size: number; used: number }

export class AudioCache {
  private entries: CacheEntry[];
  constructor(private limitMB: () => number) {
    this.entries = readJSON<CacheEntry[]>(this.index, []).filter((e) => fs.existsSync(e.file));
    fs.rmSync(dataPath('AudioCache', 'tmp'), { recursive: true, force: true });
  }
  private get index() { return dataPath('AudioCache', 'index.json'); }
  private save() { writeLater(this.index, () => this.entries); }

  find(key: string, min?: Quality): CacheEntry | undefined {
    const list = this.entries.filter((e) => e.key === key && fs.existsSync(e.file)).sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
    const hit = min ? list.find((e) => qualityRank(e.quality) >= qualityRank(min)) : list[0];
    if (hit) { hit.used = Date.now(); this.save(); }
    return hit;
  }

  put(info: NonNullable<StreamSpec['cacheKey']>, tmp: string, ext: string) {
    try {
      const name = crypto.createHash('sha1').update(`${info.key}|${info.sourceId}|${info.quality}`).digest('hex');
      const file = path.join(ensureDir(dataPath('AudioCache', 'audio')), `${name}.${ext}`);
      fs.renameSync(tmp, file);
      this.entries = this.entries.filter((e) => e.file !== file);
      this.entries.push({ ...info, file, size: fs.statSync(file).size, used: Date.now() });
      this.trim();
    } catch { fs.rmSync(tmp, { force: true }); }
  }

  trim() {
    const limit = this.limitMB() * 1024 * 1024;
    this.entries.sort((a, b) => b.used - a.used);
    let total = 0;
    this.entries = this.entries.filter((e) => {
      total += e.size;
      if (total <= limit) return true;
      fs.rmSync(e.file, { force: true });
      return false;
    });
    this.save();
  }

  size() { return this.entries.reduce((n, e) => n + e.size, 0); }
  clear() {
    for (const e of this.entries) fs.rmSync(e.file, { force: true });
    this.entries = [];
    this.save();
  }
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || 'song';

export class Downloads {
  private items: DownloadItem[];
  private active = new Map<string, AbortController>();
  onChange: () => void = () => {};
  private lastEmit = 0;

  constructor(private dir: () => string, private resolve: (song: Song, q: Quality) => Promise<{ spec: StreamSpec; quality?: Quality }>) {
    this.items = readJSON<DownloadItem[]>(this.file, []).map((d) => (d.status === 'downloading' || d.status === 'queued' ? { ...d, status: 'paused' as const } : d));
  }
  private get file() { return dataPath('downloads.json'); }
  private save(force = true) {
    writeLater(this.file, () => this.items);
    if (force || Date.now() - this.lastEmit > 300) { this.lastEmit = Date.now(); this.onChange(); }
  }

  list() { return this.items; }
  local(key: string) {
    const d = this.items.find((x) => x.key === key && x.status === 'done');
    return d?.file && fs.existsSync(d.file) ? d : undefined;
  }

  add(songs: Song[], quality: Quality) {
    let n = 0;
    for (const song of songs) {
      const key = songKey(song);
      const old = this.items.find((x) => x.key === key);
      if (old && old.status !== 'failed' && (old.status !== 'done' || (old.file && fs.existsSync(old.file)))) continue;
      this.items = this.items.filter((x) => x.key !== key);
      this.items.unshift({ key, song, quality, status: 'queued', received: 0, total: 0, addedAt: Date.now() });
      n++;
    }
    this.save();
    this.pump();
    return n;
  }

  pause(key: string) {
    const d = this.items.find((x) => x.key === key);
    if (!d || d.status === 'done') return;
    d.status = 'paused';
    this.active.get(key)?.abort();
    this.save();
  }

  resume(key: string) {
    const d = this.items.find((x) => x.key === key);
    if (!d || d.status === 'done') return;
    d.status = 'queued'; d.error = undefined; d.received = 0;
    this.save();
    this.pump();
  }

  remove(key: string, deleteFile = true) {
    const d = this.items.find((x) => x.key === key);
    if (!d) return;
    this.items = this.items.filter((x) => x.key !== key);
    this.active.get(key)?.abort();
    if (deleteFile && d.file) fs.rmSync(d.file, { force: true });
    this.save();
  }

  private pump() {
    while (this.active.size < 3) {
      const next = [...this.items].reverse().find((d) => d.status === 'queued' && !this.active.has(d.key));
      if (!next) return;
      void this.run(next);
    }
  }

  private async run(d: DownloadItem) {
    const ac = new AbortController();
    this.active.set(d.key, ac);
    d.status = 'downloading';
    this.save();
    try {
      const { spec, quality } = await this.resolve(d.song, d.quality);
      if (ac.signal.aborted) throw new Error('paused');
      const { data, ext } = await fetchWhole(spec, (done, total) => { d.received = done; d.total = total; this.save(false); }, ac.signal);
      const dir = ensureDir(this.dir());
      let file = path.join(dir, `${safeName(`${artistNames(d.song)} - ${d.song.title}`)}.${ext}`);
      if (fs.existsSync(file)) file = file.replace(new RegExp(`\\.${ext}$`), ` (${crypto.createHash('md5').update(d.key).digest('hex').slice(0, 6)}).${ext}`);
      await fs.promises.writeFile(file, data);
      Object.assign(d, { status: 'done', file, ext, received: data.length, total: data.length, quality: quality ?? d.quality });
    } catch (e) {
      if (!ac.signal.aborted) { d.status = 'failed'; d.error = errorMessage(e); }
    } finally {
      this.active.delete(d.key);
      this.save();
      this.pump();
    }
  }
}
