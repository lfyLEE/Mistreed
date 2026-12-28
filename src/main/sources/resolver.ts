import crypto from 'node:crypto';
import type { Catalog } from '../catalog';
import type { PluginManager } from '../plugins/manager';
import type { CustomSources } from './lx';
import { getJSON } from '../http';
import { errorMessage } from '../store';
import { readHead, splitFragment, tierOf, withKey, type MediaServer, type StreamSpec, flacInfo } from '../media';
import type { AudioCache, Downloads } from '../offline';
import { bestMatch } from '../../shared/match';
import { foreignSong, items, num, songJSON, str, toSongs } from '../../shared/models';
import { QUALITIES, QUALITY_NAMES, qualityRank, songKey, type PlatformInfo, type Quality, type ResolvedStream, type Settings, type Song, type SourceOption } from '../../shared/types';

export interface Candidate {
  sourceId: string;
  sourceName: string;
  spec: StreamSpec;
  quality?: Quality;
  title?: string;
  bitrate?: number;
  trial?: boolean;
}

const LX_PLATFORM: Record<string, string> = { wy: 'netease', tx: 'qq', kg: 'kugou', kw: 'bodian', qs: 'qishui' };
export const LX_NAMES: Record<string, string> = { wy: '网易云', tx: 'QQ', kg: '酷狗', kw: '酷我', mg: '咪咕', qs: '汽水' };
const TOKENS: [string, Quality, string?][] = [
  ['128k', 'standard'], ['192k', 'higher'], ['320k', 'exhigh'], ['flac', 'lossless'], ['flac24bit', 'hires'], ['24bit', 'hires', 'flac24bit'],
  ['hires', 'hires'], ['jyeffect', 'jyeffect'], ['spatial', 'sky'], ['sky', 'sky'], ['atmos', 'sky'], ['atmos_plus', 'sky'], ['master', 'jymaster'], ['jymaster', 'jymaster', 'master'],
];
const LADDER = ['128k', '192k', '320k', 'flac', 'flac24bit', 'hires', 'master'];
const SPATIAL = ['atmos_plus', 'atmos', 'sky', 'spatial'];

export function lxTokenQuality(token: string): Quality | undefined { return TOKENS.find((t) => t[0] === token)?.[1]; }

function spoken(declared: string[]) {
  const out: Record<string, string> = {};
  for (const [t, , alias] of TOKENS) {
    if (!declared.includes(t)) continue;
    const c = alias ?? t;
    if (alias && declared.includes(alias)) continue;
    out[c] ??= t;
  }
  return out;
}

export function lxTokens(q: Quality, declared: string[], spatial = false): string[] {
  const sp = spoken(declared);
  const known = declared.length ? LADDER.filter((t) => sp[t]) : ['128k', '320k', 'flac', 'flac24bit'];
  const word = (t: string) => sp[t] ?? t;
  let wanted = ({ standard: '128k', higher: '192k', exhigh: '320k', lossless: 'flac', hires: 'hires', jyeffect: 'hires', sky: 'hires', jymaster: 'master' } as Record<Quality, string>)[q];
  if (wanted === '192k' && !known.includes('192k')) wanted = '320k';
  const limit = LADDER.indexOf(wanted);
  let list = known.filter((t) => LADDER.indexOf(t) <= limit).reverse().map(word);
  if (!list.length) list = known.length ? [word(known[0])] : [declared[0] ?? '128k'];
  if (q === 'jyeffect' && sp.jyeffect) list.unshift(sp.jyeffect);
  if (spatial || q === 'sky') list = [...SPATIAL.filter((t) => sp[t]).map(word), ...list];
  return list;
}

const view = (s: Song) => ({ title: s.title, artists: s.artists.map((a) => a.name), album: s.album, durationMs: s.durationMs });
const keyword = (s: Song) => `${s.title} ${s.artists[0]?.name ?? ''}`.trim();
const isQuality = (q: any): q is Quality => (QUALITIES as readonly string[]).includes(q);

function timeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`${label}超时`)), ms); })]).finally(() => clearTimeout(t));
}

export class Resolver {
  private matches = new Map<string, { at: number; p: Promise<any> }>();
  private failures = new Map<string, number>();

  constructor(private plugins: PluginManager, private catalog: Catalog, private custom: CustomSources, private media: MediaServer,
    private cache: AudioCache, private downloads: () => Downloads, private settings: () => Settings) {}

  private cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.matches.get(key);
    if (hit && Date.now() - hit.at < 600000) return hit.p;
    if (this.matches.size > 400) this.matches.clear();
    const p = fn();
    this.matches.set(key, { at: Date.now(), p });
    p.catch(() => this.matches.delete(key));
    return p;
  }

  async match(source: string, song: Song, policy: 'playback' | 'lyrics' = 'playback'): Promise<Song | null> {
    if (source === song.source) return song;
    if (!this.catalog.has(source, 'search@1', 'searchSongs')) return null;
    return this.cached(`${policy}|${source}|${songKey(song)}`, async () => {
      const v = await this.catalog.call(source, 'search@1', 'searchSongs', [keyword(song), 10, 0]);
      return bestMatch(view(song), toSongs(v, source).slice(0, 10), view, policy);
    });
  }

  private foreign(p: PlatformInfo) { return p.sourceOnly || p.caps['playback.audio@1']?.values.foreignSongs === true; }

  private async pluginSong(p: PlatformInfo, song: Song) {
    if (p.id === song.source) return songJSON(song);
    if (this.foreign(p)) return foreignSong(song);
    const m = await this.match(p.id, song);
    if (!m) throw new Error('没有找到同一首歌');
    return songJSON(m);
  }

  private async pluginCandidate(p: PlatformInfo, song: Song, q: Quality): Promise<Candidate> {
    const rt = this.plugins.require(p.id);
    if (rt.registrations.get(p.id)?.hasAvailability) {
      const a = await rt.invoke(p.id, '', 'getAvailability', [], 5000).catch(() => true);
      if ((a?.configured ?? a) === false) throw new Error(a?.message || '音源不可用');
    }
    const target = await this.pluginSong(p, song);
    const v = await this.catalog.call(p.id, 'playback.audio@1', 'getAudioSource', [target, q], rt.streamTimeout(p.id));
    const address = str(v?.url);
    const inline = /^data:audio\/[\w.+-]+;base64,/i.test(address);
    if (!inline && !/^https?:\/\//i.test(address)) throw new Error('没有可用的播放地址');
    const split = inline ? { url: address, encryption: undefined } : splitFragment(address);
    const enc = v.encryption;
    const encryption = enc?.scheme === 'qmc' || (enc?.scheme === 'qishui' && enc.key) ? { scheme: enc.scheme, key: str(enc.key) } : split.encryption;
    const spec = inline ? { url: address, wholeFile: true, format: str(v.format).toLowerCase() || undefined } : await withKey({ url: split.url, encryption, native: p.caps['playback.audio@1']?.values.wholeFile !== true, wholeFile: p.caps['playback.audio@1']?.values.wholeFile === true, format: str(v.format).toLowerCase() || undefined });
    const dur = num(v.durationMs);
    const quality = isQuality(v.quality) ? v.quality : undefined;
    const br = num(v.bitrate);
    return {
      sourceId: p.id, sourceName: p.name, spec, quality,
      title: str(v.title) || (quality ? QUALITY_NAMES[quality] : undefined),
      bitrate: br ? (br < 10000 ? br * 1000 : br) : undefined,
      trial: dur > 0 && song.durationMs > 90000 && dur < song.durationMs * 0.6,
    };
  }

  private async musicInfo(platform: string, song: Song): Promise<any> {
    const secs = Math.floor(song.durationMs / 1000);
    const info: any = {
      name: song.title, singer: song.artists.map((a) => a.name).join('、'), albumName: song.album,
      interval: `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`,
      source: platform, img: song.coverUrl ?? '', albumId: '', types: [], _types: {}, typeUrl: {},
    };
    if (platform === 'mg') {
      const m = await this.cached(`mg|${songKey(song)}`, () => migu(song));
      if (!m) throw new Error('没有找到同一首歌');
      return Object.assign(info, m);
    }
    const provider = LX_PLATFORM[platform];
    const s = provider ? await this.match(provider, song) : null;
    if (!s) throw new Error(provider && !this.catalog.has(provider, 'search@1', 'searchSongs') ? `需要启用${LX_NAMES[platform]}平台插件来找歌` : '没有找到同一首歌');
    const d = s.data ?? {};
    switch (platform) {
      case 'wy': info.songmid = s.id; break;
      case 'tx': {
        const mid = str(d.qqMid) || s.id;
        info.songmid = mid; info.strMediaMid = str(d.qqMediaMid) || mid;
        info.songId = /^\d+$/.test(s.id) ? Number(s.id) : num(d.qqSongId);
        break;
      }
      case 'kg': {
        const hash = (str(d.kugouHash) || s.id).toUpperCase();
        const aid = str(d.kugouAlbumAudioId);
        info.hash = hash; info.songmid = aid || hash; info.albumAudioId = aid;
        break;
      }
      case 'kw': info.songmid = str(d.musicID) || s.id; break;
      case 'qs': info.songmid = str(d.trackID) || s.id; info.id = info.songmid; break;
    }
    return info;
  }

  private async lxCandidate(src: ReturnType<CustomSources['ready']>[number], platform: string, song: Song, tokens: string[]): Promise<Candidate> {
    const info = await this.musicInfo(platform, song);
    let fallback: Candidate | null = null;
    let last: unknown = new Error('没有可用音质');
    for (const token of tokens) {
      const sourceId = `lx:${src.id}:${platform}:${token}`;
      if ((this.failures.get(`${songKey(song)}|${sourceId}`) ?? 0) > Date.now()) continue;
      try {
        const address = await src.runtime.musicUrl(platform, token, info);
        const split = splitFragment(address);
        const spec = await withKey({ url: split.url, encryption: split.encryption });
        const asked = lxTokenQuality(token);
        const base: Candidate = { sourceId, sourceName: `${src.name} · ${LX_NAMES[platform]}`, spec, quality: asked, title: asked ? QUALITY_NAMES[asked] : token };
        let probe: Awaited<ReturnType<typeof readHead>>;
        try { probe = await timeout(readHead(spec), 6000, '检查'); } catch (e) {
          if (/^HTTP 4/.test(errorMessage(e))) throw e;
          fallback ??= base;
          continue;
        }
        const t = tierOf(probe.head, probe.size, song.durationMs);
        if (!t.format) throw new Error('返回的内容不是音频');
        if (t.bitrate && t.bitrate < (t.format === 'm4a' || t.format === 'aac' ? 48000 : 96000)) throw new Error('返回的是试听片段');
        let served = t.tier ?? asked;
        if (asked === 'jymaster' && served === 'hires') served = 'jymaster';
        if (asked === 'sky' && ((flacInfo(probe.head)?.channels ?? 0) > 2 || t.format === 'm4a')) served = 'sky';
        if (asked === 'jyeffect') served = 'jyeffect';
        return { ...base, spec: { ...spec, format: t.format }, quality: served, title: served ? QUALITY_NAMES[served] : token, bitrate: t.bitrate };
      } catch (e) { last = e; }
    }
    if (fallback) return fallback;
    throw last;
  }

  private sources(song: Song) {
    const mode = this.settings().sourceMode;
    const plugins = mode === 'custom' ? [] : this.plugins.platforms().filter((p) => p.caps['playback.audio@1']?.members.includes('getAudioSource') && (p.id === song.source || this.foreign(p) || p.caps['search@1']?.members.includes('searchSongs')));
    const own = Object.entries(LX_PLATFORM).find(([, v]) => v === song.source)?.[0];
    const order = [...(own ? [own] : []), ...['wy', 'tx', 'kg', 'kw', 'mg', 'qs'].filter((p) => p !== own)];
    const lx = mode === 'official' ? [] : this.custom.ready().flatMap((src) => order.filter((p) => src.platforms[p]).map((platform) => ({ src, platform })));
    return { plugins, lx };
  }

  async race(song: Song, q: Quality, exclude: string[] = []): Promise<Candidate> {
    const st = this.settings();
    const { plugins, lx } = this.sources(song);
    const tasks: { name: string; run: () => Promise<Candidate>; custom?: boolean }[] = [];
    for (const p of plugins) {
      if (exclude.includes(p.id)) continue;
      const ms = p.caps['playback.audio@1'].values.wholeFile ? 20000 : 10000;
      const want: Quality = st.preferSpatial && p.id === song.source ? 'sky' : q;
      tasks.push({ name: p.name, run: () => timeout(this.pluginCandidate(p, song, want).catch((e) => (want !== q ? this.pluginCandidate(p, song, q) : Promise.reject(e))), Math.max(ms, this.plugins.runtime(p.id)?.streamTimeout(p.id) ?? ms), p.name) });
    }
    for (const { src, platform } of lx) {
      const prefix = `lx:${src.id}:${platform}:`;
      if (exclude.some((e) => e.startsWith(prefix))) continue;
      tasks.push({ name: `${src.name} · ${LX_NAMES[platform]}`, custom: true, run: () => timeout(this.lxCandidate(src, platform, song, lxTokens(q, src.platforms[platform], st.preferSpatial)), 25000, src.name) });
    }
    if (!tasks.length) throw new Error(st.sourceMode === 'custom' ? '没有可用的自定义音源' : '没有可用的音源');

    return new Promise<Candidate>((resolve, reject) => {
      const found: Candidate[] = [];
      const errors: string[] = [];
      let trial: Candidate | undefined;
      let left = tasks.length;
      let customLeft = tasks.filter((t) => t.custom).length;
      let done = false;
      let timer = setTimeout(finish, 6000);
      const want = st.preferSpatial ? 'sky' : q;
      const satisfies = (c: Candidate) => !!c.quality && (want === 'sky' ? c.quality === 'sky' : qualityRank(c.quality) >= qualityRank(want));
      function finish() {
        if (done) return;
        const best = [...found].sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality))[0];
        if (!best && left > 0) return;
        done = true;
        clearTimeout(timer);
        if (best) resolve(best);
        else if (trial) resolve(trial);
        else reject(new Error(errors.slice(0, 4).join('；') || '没有找到可播放的音源'));
      }
      for (const t of tasks) {
        t.run().then((c) => {
          if (done) return;
          if (c.trial) { trial ??= c; errors.push(`${t.name}：只有试听片段`); return; }
          found.push(c);
          if (satisfies(c)) { done = true; clearTimeout(timer); resolve(c); }
        }, (e) => { errors.push(`${t.name}：${errorMessage(e)}`); }).finally(() => {
          left--;
          if (t.custom) customLeft--;
          if (done) return;
          if (left === 0) finish();
          else if (found.length && left === customLeft && !t.custom) { clearTimeout(timer); timer = setTimeout(finish, 2500); }
        });
      }
    });
  }

  async resolve(song: Song, opts: { quality?: Quality; exclude?: string[]; pick?: { sourceId: string; quality: Quality; pin?: string } } = {}): Promise<ResolvedStream> {
    const key = songKey(song);
    const q = opts.quality ?? this.settings().quality;
    if (opts.pick) return this.serve(key, await this.pick(song, opts.pick));
    const exclude = opts.exclude ?? [];
    if (!exclude.length) {
      const local = this.downloads().local(key);
      if (local?.file) return this.serveLocal(local.file, 'download', '已下载', local.quality);
      if (this.settings().cacheEnabled) {
        const c = this.cache.find(key, q);
        if (c) return this.serveLocal(c.file, c.sourceId, `${c.sourceName}（缓存）`, c.quality);
      }
    }
    for (const e of exclude) if (e.startsWith('lx:')) this.failures.set(`${key}|${e}`, Date.now() + 600000);
    try {
      return this.serve(key, await this.race(song, q, exclude));
    } catch (e) {
      const c = this.cache.find(key);
      if (c && !exclude.includes('cache')) return this.serveLocal(c.file, 'cache', `${c.sourceName}（缓存）`, c.quality);
      throw e;
    }
  }

  private async pick(song: Song, pick: { sourceId: string; quality: Quality; pin?: string }) {
    if (pick.sourceId.startsWith('lx:')) {
      const [, id, platform] = pick.sourceId.split(':');
      const src = this.custom.ready().find((s) => s.id === id);
      if (!src) throw new Error('自定义音源未运行');
      return this.lxCandidate(src, platform, song, [pick.pin ?? lxTokens(pick.quality, src.platforms[platform] ?? [])[0]]);
    }
    const p = this.plugins.platform(pick.sourceId);
    if (!p) throw new Error('音源不可用');
    return this.pluginCandidate(p, song, pick.quality);
  }

  private serve(key: string, c: Candidate): ResolvedStream {
    const spec: StreamSpec = { ...c.spec, cacheKey: c.trial ? undefined : { key, quality: c.quality, sourceId: c.sourceId, sourceName: c.sourceName } };
    const { token, url } = this.media.add(spec);
    return { token, url, sourceId: c.sourceId, sourceName: c.sourceName, quality: c.quality, title: c.title, format: c.spec.format, bitrate: c.bitrate, trial: c.trial };
  }

  private serveLocal(file: string, sourceId: string, sourceName: string, quality?: Quality): ResolvedStream {
    const { token, url } = this.media.add({ url: '', file });
    return { token, url, sourceId, sourceName, quality, title: quality ? QUALITY_NAMES[quality] : undefined, local: true };
  }

  async options(song: Song): Promise<SourceOption[]> {
    const all = this.plugins.platforms().filter((p) => p.caps['playback.audio@1']?.members.includes('getAudioSource'));
    const pluginOpts = await Promise.all(all.map(async (p): Promise<SourceOption | null> => {
      const cap = p.caps['playback.audio@1'];
      let options: SourceOption['options'] = [];
      try {
        if (cap.members.includes('qualityOptions')) {
          const target = await timeout(this.pluginSong(p, song), 8000, p.name);
          const v = await timeout(this.catalog.call(p.id, 'playback.audio@1', 'qualityOptions', [target]), 8000, p.name);
          options = items(v).flatMap((o: any) => {
            const quality = o?.quality ?? o;
            return isQuality(quality) ? [{ quality, title: str(o?.title) || QUALITY_NAMES[quality], restriction: str(o?.restriction) || undefined }] : [];
          });
        } else {
          if (p.id !== song.source && !this.foreign(p) && !(await timeout(this.match(p.id, song), 8000, p.name))) return null;
          const list: any[] = Array.isArray(cap.values.qualities) && cap.values.qualities.length ? cap.values.qualities : ['standard', 'exhigh', 'lossless'];
          options = list.filter(isQuality).map((quality) => ({ quality, title: QUALITY_NAMES[quality] }));
        }
      } catch { return null; }
      return { sourceId: p.id, sourceName: p.name, kind: p.id === song.source ? 'own' : this.foreign(p) ? 'plugin' : 'platform', options: options.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality)) };
    }));
    const out = pluginOpts.filter((x): x is SourceOption => !!x).sort((a, b) => (a.kind === 'own' ? -1 : b.kind === 'own' ? 1 : 0));
    for (const src of this.custom.ready()) {
      for (const [platform, declared] of Object.entries(src.platforms)) {
        const tokens = Object.values(spoken(declared.length ? declared : ['128k', '320k', 'flac', 'flac24bit']));
        out.push({
          sourceId: `lx:${src.id}:${platform}`, sourceName: `${src.name} · ${LX_NAMES[platform] ?? platform}`, kind: 'custom',
          options: tokens.map((t) => ({ quality: lxTokenQuality(t)!, title: `${QUALITY_NAMES[lxTokenQuality(t)!]} (${t})`, pin: t })).reverse(),
        });
      }
    }
    return out;
  }

  async forDownload(song: Song, q: Quality) {
    const c = await this.race(song, q);
    if (c.trial) throw new Error('只有试听片段，无法下载');
    return { spec: c.spec, quality: c.quality };
  }
}

const MIGU_DEVICE = '963B7AA0D21511ED807EE5846EC87D20';
async function migu(song: Song) {
  const kw = keyword(song);
  const time = String(Date.now());
  const sign = crypto.createHash('md5').update(`${kw}6cdc72a439cef99a3418d2a78aa28c73yyapp2d16148780a1dcc7408e06336b98cfd50${MIGU_DEVICE}${time}`).digest('hex');
  const params = new URLSearchParams({
    isCorrect: '0', isCopyright: '1', searchSwitch: '{"song":1,"album":0,"singer":0,"tagSong":1,"mvSong":0,"bestShow":1,"songlist":0,"lyricSong":0}',
    pageSize: '10', text: kw, pageNo: '1', sort: '0', sid: 'USS',
  });
  const json = await getJSON(`https://jadeite.migu.cn/music_search/v3/search/searchAll?${params}`, {
    uiVersion: 'A_music_3.6.1', deviceId: MIGU_DEVICE, timestamp: time, sign, channel: '0146921',
    'user-agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
  });
  if (json?.code !== '000000') throw new Error(`咪咕音乐搜索失败：${json?.info ?? ''}`);
  const list = (json.songResultData?.resultList ?? []).flat().filter((x: any) => x?.songId && x?.copyrightId);
  const hit: any = bestMatch(view(song), list, (x: any) => ({ title: x.name ?? '', artists: (x.singerList ?? []).map((s: any) => s.name), album: x.album, durationMs: num(x.duration) * 1000 }));
  return hit ? { songmid: String(hit.songId), copyrightId: String(hit.copyrightId), albumId: str(hit.albumId) } : null;
}
