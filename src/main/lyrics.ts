import type { Catalog } from './catalog';
import type { PluginManager } from './plugins/manager';
import type { Resolver } from './sources/resolver';
import { decryptLyrics } from './decrypt';
import { getJSON, request } from './http';
import { parseLyrics, type ParsedLyrics } from '../shared/lyrics';
import { bestMatch } from '../shared/match';
import { foreignSong, songJSON, str } from '../shared/models';
import { songKey, type Song } from '../shared/types';

export type LyricResult = ParsedLyrics & { origin?: string };

export function fromPlugin(v: any): ParsedLyrics {
  if (!v) return { lines: [] };
  if (v.instrumental === true) return { lines: [], instrumental: true };
  let lrc = str(v.lrc) || undefined;
  let main: Parameters<typeof parseLyrics>[0]['main'];
  const text = str(v.main?.text);
  if (text) {
    const format = (str(v.main.format) || 'lrc').toLowerCase();
    if (format === 'qrc' || format === 'krc') main = { format, text: v.main.encrypted === true ? decryptLyrics(format, text) : text };
    else if (format === 'yrc' || format === 'lrcx' || format === 'ttml') main = { format, text };
    else lrc = text;
  } else if (str(v.yrc)) main = { format: 'yrc', text: str(v.yrc) };
  return parseLyrics({ lrc, main, translation: str(v.translation) || undefined, romanization: str(v.romanization) || undefined });
}

const hasWords = (l: ParsedLyrics) => l.lines.some((x) => x.words?.length);

export class LyricsService {
  private cache = new Map<string, LyricResult>();
  constructor(private plugins: PluginManager, private catalog: Catalog, private resolver: Resolver, private fallback: () => boolean) {}

  async get(song: Song): Promise<LyricResult> {
    const key = songKey(song);
    const hit = this.cache.get(key);
    if (hit) return hit;
    let result: LyricResult = { lines: [] };
    if (this.catalog.has(song.source, 'lyrics@1', 'getLyrics')) {
      try {
        result = { ...fromPlugin(await this.catalog.call(song.source, 'lyrics@1', 'getLyrics', [songJSON(song)])), origin: this.plugins.platform(song.source)?.name };
      } catch {}
    }
    if (this.fallback() && !result.instrumental && !hasWords(result)) {
      const amll = await this.amll(song).catch(() => null);
      if (amll?.lines.length) {
        if (result.lines.length) mergeTranslation(amll, result);
        result = amll;
      } else if (!result.lines.length) {
        result = (await this.others(song)) ?? result;
      }
    }
    if (result.lines.length || result.instrumental) {
      if (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, result);
    }
    return result;
  }

  private async others(song: Song): Promise<LyricResult | null> {
    const attempts: Promise<LyricResult>[] = this.plugins.platforms().filter((p) => p.id !== song.source && p.caps['lyrics@1']?.members.includes('getLyrics')).map(async (p) => {
      const foreign = p.sourceOnly || p.caps['playback.audio@1']?.values.foreignSongs === true;
      const target = foreign ? foreignSong(song) : await this.resolver.match(p.id, song, 'lyrics').then((m) => (m ? songJSON(m) : null));
      if (!target) throw new Error('none');
      const l = fromPlugin(await this.catalog.call(p.id, 'lyrics@1', 'getLyrics', [target]));
      if (!l.lines.length) throw new Error('none');
      return { ...l, origin: p.name };
    });
    attempts.push(this.lrclib(song));
    return Promise.any(attempts).catch(() => null);
  }

  private async lrclib(song: Song): Promise<LyricResult> {
    const q = new URLSearchParams({ track_name: song.title, artist_name: song.artists[0]?.name ?? '' });
    const list: any[] = await getJSON(`https://lrclib.net/api/search?${q}`);
    const hit = bestMatch({ title: song.title, artists: song.artists.map((a) => a.name), album: song.album, durationMs: song.durationMs },
      (Array.isArray(list) ? list : []).filter((x) => x.syncedLyrics),
      (x) => ({ title: x.trackName ?? '', artists: [x.artistName ?? ''], album: x.albumName, durationMs: (x.duration ?? 0) * 1000 }), 'lyrics');
    if (!hit) throw new Error('none');
    return { ...parseLyrics({ lrc: hit.syncedLyrics }), origin: 'LRCLIB' };
  }

  private async amll(song: Song): Promise<LyricResult | null> {
    const folder = song.source === 'netease' ? 'ncm-lyrics' : song.source === 'qq' ? 'qq-lyrics' : null;
    if (!folder) return null;
    const id = song.source === 'qq' ? str(song.data?.qqMid) || song.id : song.id;
    for (const base of ['https://amlldb.bikonoo.com/', 'https://cdn.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/']) {
      try {
        const res = await request({ url: `${base}${folder}/${encodeURIComponent(id)}.ttml`, timeout: 5000 });
        if (res.status === 404) return null;
        if (res.status !== 200) continue;
        const l = parseLyrics({ main: { format: 'ttml', text: res.body.toString('utf8') } });
        return l.lines.length ? { ...l, origin: 'AMLL' } : null;
      } catch {}
    }
    return null;
  }
}

function mergeTranslation(target: ParsedLyrics, from: ParsedLyrics) {
  for (const line of target.lines) {
    if (line.translation) continue;
    const near = from.lines.find((l) => Math.abs(l.start - line.start) < 800 && l.translation);
    if (near) line.translation = near.translation;
  }
}
