import { CodaError, errorMessage } from './store';
import type { PluginManager } from './plugins/manager';
import type { Accounts } from './accounts';
import * as M from '../shared/models';
import type { Album, Artist, HomeData, HomeSection, Playlist, Song } from '../shared/types';

export class Catalog {
  constructor(private plugins: PluginManager, private accounts: Accounts) {}

  has(source: string, cap: string, member?: string) { return !!this.plugins.runtime(source)?.has(source, cap, member); }
  value(source: string, cap: string, name: string) { return this.plugins.runtime(source)?.value(source, cap, name); }

  async call(source: string, cap: string, member: string, args: any[] = [], timeout?: number) {
    await this.accounts.ready(source);
    const rt = this.plugins.require(source);
    if (!rt.has(source, cap, member)) throw new CodaError('unsupported', '当前音乐平台暂不支持此功能');
    return rt.invoke(source, cap, member, args, timeout);
  }

  private async maybe<T>(source: string, cap: string, member: string, args: any[], map: (v: any) => T, fallback: T): Promise<T> {
    if (!this.has(source, cap, member)) return fallback;
    try { return map(await this.call(source, cap, member, args)); } catch { return fallback; }
  }

  private async fill(source: string, songs: Song[]) {
    const missing = songs.filter((s) => !s.title);
    if (!missing.length || !this.has(source, 'songs@1', 'getSongs')) return songs;
    const found = new Map<string, Song>();
    for (let i = 0; i < missing.length; i += 500) {
      try {
        const v = await this.call(source, 'songs@1', 'getSongs', [missing.slice(i, i + 500).map(M.songJSON)]);
        for (const s of M.toSongs(v, source)) found.set(s.id, s);
      } catch { break; }
    }
    return songs.map((s) => found.get(s.id) ?? s);
  }

  async search(source: string, kind: 'songs' | 'albums' | 'artists' | 'playlists', keyword: string, offset = 0, limit = 30) {
    const member = { songs: 'searchSongs', albums: 'searchAlbums', artists: 'searchArtists', playlists: 'searchPlaylists' }[kind];
    const v = await this.call(source, 'search@1', member, [keyword, limit, offset]);
    const map = { songs: M.toSongs, albums: M.toAlbums, artists: M.toArtists, playlists: (x: any, s: string) => M.toPlaylists(x, s) }[kind];
    const list: any[] = map(v, source);
    const total = v?.total != null ? M.num(v.total) : undefined;
    const hasMore = typeof v?.hasMore === 'boolean' ? v.hasMore : total != null ? offset + list.length < total : list.length >= limit;
    return { items: list, total, hasMore: hasMore && list.length > 0 };
  }

  async suggestions(source: string, keyword: string) {
    return this.maybe(source, 'search@1', 'suggestions', [keyword, 8], (v) => M.items(v).map(M.str).filter(Boolean), [] as string[]);
  }

  async home(source: string, refresh = false): Promise<HomeData> {
    const signed = !!this.accounts.userId(source);
    const songs = (v: any) => M.toSongs(v, source);
    const lists = (v: any) => M.toPlaylists(v, source);
    const home = this.plugins.runtime(source)?.registrations.get(source)?.capabilities['coda.home@1']?.values ?? {};
    const blocks: any[] = (Array.isArray(home.blocks) ? home.blocks : []).filter((b: any) => b?.slot && (!b.requiresLogin || signed));
    const errors: string[] = [];
    const track = async <T>(p: Promise<T>, fb: T) => { try { return await p; } catch (e) { errors.push(errorMessage(e)); return fb; } };
    const get = <T>(cap: string, member: string, args: any[], map: (v: any) => T, fb: T) => (this.has(source, cap, member) ? track(this.call(source, cap, member, args).then(map), fb) : Promise.resolve(fb));

    const dailyMember = this.has(source, 'recommendations@1', 'getDailySongs') ? 'getDailySongs' : 'getRecommendedSongs';
    const [daily, radar, scenes, feed, rec, albums, artists, charts, homeSongs, hq] = await Promise.all([
      get('recommendations@1', dailyMember, [], songs, []),
      get('coda.browse@1', 'getRadarPlaylists', [], lists, []),
      get('coda.home@1', 'getListeningScenes', [], (v) => M.items(v).filter((s: any) => s?.mode).map((s: any) => ({ title: M.str(s.title), mode: M.str(s.mode), sceneId: s.sceneId ?? undefined })), []),
      blocks.length ? get('coda.home@1', 'getHomeFeed', [refresh], (v) => v ?? {}, {} as any) : Promise.resolve({} as any),
      get('recommendations@1', 'getRecommendedCollections', [18], lists, []),
      get('coda.browse@1', 'getNewAlbums', [12, 0], (v) => M.toAlbums(v, source), []),
      get('coda.browse@1', 'getTopArtists', [12], (v) => M.toArtists(v, source), []),
      get('coda.charts@1', 'getToplists', [], (v) => M.toPlaylists(v, source, 'chart'), []),
      get('coda.home@1', 'getHomeSongs', [0], songs, []),
      get('coda.browse@1', 'getHighQualityPlaylists', ['全部', 12, 0], lists, []),
    ]);
    const byId = new Map<string, HomeSection>();
    for (const b of blocks) {
      const kind = b.layout === 'songs' ? 'songs' : 'playlists';
      const items = kind === 'songs' ? songs(feed[b.slot]) : lists(feed[b.slot]);
      if (items.length) byId.set(b.slot, { id: b.slot, title: M.str(b.title), kind, items });
    }
    if (albums.length) byId.set('albums', { id: 'albums', title: '新碟上架', kind: 'albums', items: albums });
    if (artists.length) byId.set('artists', { id: 'artists', title: '热门歌手', kind: 'artists', items: artists });
    const order: string[] = Array.isArray(home.modules) ? home.modules.map(String) : [...byId.keys()];
    const sections: HomeSection[] = [];
    for (const k of order) { const s = byId.get(k); if (s) { sections.push(s); byId.delete(k); } }
    sections.push(...byId.values());
    if (homeSongs.length) sections.unshift({ id: 'homeSongs', title: '推荐歌曲', kind: 'songs', items: homeSongs });
    if (rec.length) sections.push({ id: 'recommended', title: '推荐歌单', kind: 'playlists', items: rec });
    if (hq.length) sections.push({ id: 'hq', title: '精品歌单', kind: 'playlists', items: hq });
    if (charts.length) {
      await Promise.all(charts.slice(0, 8).filter((c) => !c.coverUrl).map(async (c) => {
        c.coverUrl = await this.maybe(source, 'coda.charts@1', 'getToplistPreview', [M.playlistJSON(c)], (v) => { const r = M.items(v)[0]; return r ? M.toSong(r.song ?? r, source)?.coverUrl : undefined; }, undefined as string | undefined)
          ?? await this.maybe(source, 'catalog@1', 'getPlaylistCover', [M.playlistJSON(c)], (v) => M.httpUrl(v), undefined as string | undefined);
      }));
      sections.push({ id: 'charts', title: '排行榜', kind: 'playlists', items: charts });
    }
    if (!daily.length && !sections.length && !radar.length && !scenes.length && errors.length) throw new Error(errors[0]);
    return {
      daily, dailyTitle: M.str(home.dailyTitle) || M.str(this.value(source, 'recommendations@1', 'dailyTitle')) || '每日推荐',
      fm: this.has(source, 'recommendations@1', 'getPersonalFm'), radar, scenes, sections,
    };
  }

  async fm(source: string) { return M.toSongs(await this.call(source, 'recommendations@1', 'getPersonalFm'), source); }
  async dislike(song: Song, from: 'daily' | 'fm') {
    const v = await this.call(song.source, 'recommendations@1', 'dislikeSong', [M.songJSON(song), from]);
    return M.toSong(v, song.source);
  }
  async intelligence(song: Song, playlist: Playlist | null) {
    return M.toSongs(await this.call(song.source, 'recommendations@1', 'getIntelligenceList', [M.songJSON(song), playlist ? M.playlistJSON(playlist) : null]), song.source);
  }
  async similarSongs(song: Song) { return M.toSongs(await this.call(song.source, 'catalog@1', 'getSimilarSongs', [M.songJSON(song), 12]), song.source); }

  async sceneFeed(source: string, req: any) {
    const v = await this.call(source, 'coda.home@1', 'getSceneFeed', [req]);
    return { songs: M.toSongs(v?.songs, source), state: { ...req.state, ...(v?.state ?? {}) } };
  }

  async charts(source: string) {
    const charts = M.toPlaylists(await this.call(source, 'coda.charts@1', 'getToplists'), source, 'chart');
    const previews = await Promise.all(charts.slice(0, 12).map((c) => this.maybe(source, 'coda.charts@1', 'getToplistPreview', [M.playlistJSON(c)],
      (v) => M.items(v).slice(0, 3).map((r: any) => M.toSong(r.song ?? r, source)).filter((s): s is Song => !!s), [] as Song[])));
    return charts.map((c, i) => ({ chart: c, preview: previews[i] ?? [] }));
  }

  async shelves(source: string) {
    let list = await this.maybe(source, 'explore@1', 'getShelves', [], (v) => M.items(v), [] as any[]);
    if (!list.length) list = this.value(source, 'explore@1', 'shelves') ?? [];
    return list.filter((s: any) => s?.id).map((s: any) => ({ id: String(s.id), title: M.str(s.title), tier: M.str(s.tier) || 'styles' }));
  }

  async shelf(source: string, id: string, offset = 0) {
    if (id === 'recommended' && !this.has(source, 'explore@1', 'getSectionItems')) {
      return { items: offset ? [] : M.toPlaylists(await this.call(source, 'recommendations@1', 'getRecommendedCollections', [50]), source), hasMore: false };
    }
    const v = await this.call(source, 'explore@1', 'getSectionItems', [id, offset, 50]);
    const items = M.toPlaylists(v, source);
    return { items, hasMore: v?.hasMore ?? items.length >= 50 };
  }

  async library(source: string) {
    const playlists = await this.maybe(source, 'library@1', 'getUserPlaylists', [], (v) => M.toPlaylists(v, source), [] as Playlist[]);
    const uid = this.accounts.userId(source);
    for (const p of playlists) if (p.isOwned === undefined) p.isOwned = p.ownerId ? p.ownerId === uid : !!p.isLiked || !p.isSubscribed;
    return playlists;
  }

  async liked(source: string) {
    if (this.has(source, 'library@1', 'getLikedSongs')) return this.fill(source, M.toSongs(await this.call(source, 'library@1', 'getLikedSongs'), source));
    const liked = (await this.library(source)).find((p) => p.isLiked);
    return liked ? (await this.playlist(liked)).songs : [];
  }

  async recent(source: string) {
    const limit = M.num(this.value(source, 'library@1', 'recentPlaysLimit'), 100) || 100;
    return this.maybe(source, 'library@1', 'getRecentSongs', [limit], (v) => M.items(v).map((x: any) => M.toSong(x.song ?? x, source)).filter((s): s is Song => !!s), [] as Song[]);
  }

  async collections(source: string) {
    const [albums, artists] = await Promise.all([
      this.maybe(source, 'library@1', 'getUserAlbums', [], (v) => M.toAlbums(v, source), [] as Album[]),
      this.maybe(source, 'library@1', 'getFollowedArtists', [], (v) => M.toArtists(v, source), [] as Artist[]),
    ]);
    return { albums, artists };
  }

  async playlist(p: Playlist) {
    const v = await this.call(p.source, 'catalog@1', 'getPlaylistDetail', [M.playlistJSON(p)]);
    const fresh = M.toPlaylist(v?.playlist, p.source);
    const uid = this.accounts.userId(p.source);
    const merged: Playlist = { ...p };
    if (fresh) {
      merged.title = fresh.title || p.title;
      merged.coverUrl = fresh.coverUrl ?? p.coverUrl;
      merged.ownerId = fresh.ownerId ?? p.ownerId;
      merged.creatorName = fresh.creatorName ?? p.creatorName;
      merged.playCount = fresh.playCount ?? p.playCount;
      merged.description = fresh.description ?? p.description;
      merged.data = { ...p.data, ...fresh.data };
      if (p.type === 'chart') merged.data._kind = 'chart';
    }
    merged.isLiked = v?.isLiked ?? fresh?.isLiked ?? p.isLiked;
    merged.isOwned = v?.isOwned ?? (uid ? (merged.ownerId ? merged.ownerId === uid : !!merged.isLiked || !!p.isOwned) : false);
    merged.isSubscribed = v?.isSubscribed ?? fresh?.isSubscribed ?? p.isSubscribed;
    const songs = await this.fill(p.source, M.toSongs(v?.songs ?? v, p.source));
    merged.trackCount = songs.length || merged.trackCount;
    merged.coverUrl ??= songs[0]?.coverUrl;
    const radio = v?.qishuiFeed?.radio?.id ? v.qishuiFeed : undefined;
    return { playlist: merged, songs, radio };
  }

  async album(a: Album) {
    const v = await this.call(a.source, 'catalog@1', 'getAlbumDetail', [M.albumJSON(a)]);
    const f = M.toAlbum(v?.album, a.source);
    const album: Album = f ? { ...a, ...Object.fromEntries(Object.entries(f).filter(([, x]) => x !== undefined && x !== '')) } as Album : a;
    const songs = M.toSongs(v?.songs, a.source);
    const artist = M.toArtists(v?.album?.artists ?? (v?.album?.artist && typeof v.album.artist === 'object' ? [v.album.artist] : []), a.source)[0];
    return { album, songs, artist };
  }

  async artist(a: Artist) {
    const j = M.artistJSON(a);
    const [v, albums, similar] = await Promise.all([
      this.call(a.source, 'catalog@1', 'getArtistDetail', [j]),
      this.maybe(a.source, 'catalog@1', 'getArtistAlbums', [j, 30, 0], (x) => ({ items: M.toAlbums(x, a.source), hasMore: x?.hasMore ?? M.items(x).length >= 30 }), { items: [] as Album[], hasMore: false }),
      this.maybe(a.source, 'catalog@1', 'getSimilarArtists', [j], (x) => M.toArtists(x, a.source), [] as Artist[]),
    ]);
    const f = M.toArtist(v?.artist, a.source);
    const artist: Artist = f ? { ...a, ...Object.fromEntries(Object.entries(f).filter(([, x]) => x !== undefined && x !== '')) } as Artist : a;
    return { artist, songs: M.toSongs(v?.songs, a.source), albums: albums.items, moreAlbums: albums.hasMore, similar };
  }

  async artistAlbums(a: Artist, offset: number) {
    const v = await this.call(a.source, 'catalog@1', 'getArtistAlbums', [M.artistJSON(a), 30, offset]);
    const items = M.toAlbums(v, a.source);
    return { items, hasMore: v?.hasMore ?? items.length >= 30 };
  }

  async artistTracks(a: Artist, offset: number) {
    const v = await this.call(a.source, 'catalog@1', 'getArtistTracks', [M.artistJSON(a), 100, offset]);
    const items = M.toSongs(v, a.source);
    return { items, hasMore: v?.hasMore ?? items.length >= 100 };
  }

  async like(song: Song, liked: boolean) { await this.call(song.source, 'mutations@1', 'likeSong', [M.songJSON(song), liked]); }
  async createPlaylist(source: string, name: string, isPrivate = false) {
    const p = M.toPlaylist(await this.call(source, 'mutations@1', 'createPlaylist', [name, isPrivate]), source);
    if (!p) throw new Error('创建歌单失败');
    return { ...p, isOwned: true };
  }
  async deletePlaylist(p: Playlist) { await this.call(p.source, 'mutations@1', 'deletePlaylist', [M.playlistJSON(p)]); }
  async renamePlaylist(p: Playlist, name: string) { return M.str(await this.call(p.source, 'mutations@1', 'renamePlaylist', [M.playlistJSON(p), name])) || name; }
  async updateTracks(p: Playlist, songs: Song[], adding: boolean) {
    await this.call(p.source, 'mutations@1', 'updatePlaylistTracks', [M.playlistJSON(p), songs.map(M.songJSON), adding]);
  }
  async subscribePlaylist(p: Playlist, on: boolean) { await this.call(p.source, 'mutations@1', 'subscribePlaylist', [M.playlistJSON(p), on]); }
  async subscribeAlbum(a: Album, on: boolean) { await this.call(a.source, 'mutations@1', 'subscribeAlbum', [M.albumJSON(a), on]); }
  async albumSaved(a: Album) {
    if (this.has(a.source, 'mutations@1', 'isAlbumSubscribed')) return !!(await this.call(a.source, 'mutations@1', 'isAlbumSubscribed', [M.albumJSON(a)]).catch(() => false));
    return (await this.collections(a.source)).albums.some((x) => x.id === a.id);
  }
  async followArtist(a: Artist, on: boolean) { await this.call(a.source, 'mutations@1', 'followArtist', [M.artistJSON(a), on]); }
  async artistFollowed(a: Artist) {
    if (this.has(a.source, 'mutations@1', 'isArtistFollowed')) return !!(await this.call(a.source, 'mutations@1', 'isArtistFollowed', [M.artistJSON(a)]).catch(() => false));
    return (await this.collections(a.source)).artists.some((x) => x.id === a.id || x.name === a.name);
  }

  async comments(song: Song, sort: 'hot' | 'latest', offset = 0, before = 0) {
    const v = await this.call(song.source, 'coda.comments@1', 'getComments', [M.songJSON(song), sort, offset, 20, before]);
    const comments = M.toComments(v?.comments);
    return { comments, hot: v?.hotComments ? M.toComments(v.hotComments) : [], total: M.num(v?.total, comments.length), hasMore: comments.length > 0 && (v?.more ?? v?.hasMore ?? comments.length >= 20) };
  }
  async postComment(song: Song, content: string, replyTo: string | null) { await this.call(song.source, 'coda.comments@1', 'postComment', [M.songJSON(song), content, replyTo]); }
  async likeComment(song: Song, id: string, liked: boolean) { await this.call(song.source, 'coda.comments@1', 'likeComment', [M.songJSON(song), id, liked]); }
  async deleteComment(song: Song, id: string) { await this.call(song.source, 'coda.comments@1', 'deleteComment', [M.songJSON(song), id]); }

  async cloud(source: string) {
    const v = await this.call(source, 'coda.cloud@1', 'getCloudTracks');
    const entries = M.items(v).map((x: any) => ({
      song: x.song === undefined ? M.toSong(x, source) : M.toSong(x.song, source),
      cloudId: x.cloudId ?? null, fileSize: M.num(x.fileSize), fileName: M.str(x.fileName), fileId: M.str(x.fileId),
    }));
    return { entries, size: M.num(v?.size), maxSize: M.num(v?.maxSize) };
  }
  async uploadCloud(source: string, file: string) {
    const handle = this.plugins.require(source).registerFile(file);
    await this.call(source, 'coda.cloud@1', 'uploadCloudFile', [handle], 30 * 60 * 1000);
  }
  async deleteCloud(song: Song, cloudId: any) { await this.call(song.source, 'coda.cloud@1', 'deleteCloudTrack', [M.songJSON(song), cloudId ?? null]); }

  async ranking(source: string, period: number) {
    const periods = this.value(source, 'coda.stats@1', 'periods');
    const v = Array.isArray(periods) && periods.length && this.has(source, 'coda.stats@1', 'getListeningRank')
      ? await this.call(source, 'coda.stats@1', 'getListeningRank', [period])
      : await this.call(source, 'coda.stats@1', 'getPlayRanking', [null, period === 1]);
    return M.items(v).map((x: any) => ({ song: M.toSong(x.song ?? x, source), playCount: M.num(x.playCount) })).filter((x) => x.song) as { song: Song; playCount: number }[];
  }
  async profileStats(source: string) {
    const uid = this.accounts.userId(source);
    return uid ? this.maybe(source, 'coda.stats@1', 'getProfileStatistics', [uid], (v) => v ?? {}, {}) : {};
  }

  report(song: Song, event: Record<string, any>) {
    if (!this.accounts.userId(song.source)) return;
    if (this.has(song.source, 'reports@1', 'reportPlayback')) void this.call(song.source, 'reports@1', 'reportPlayback', [{ ...event, song: M.songJSON(song) }]).catch(() => {});
    if (event.type === 'start' && this.has(song.source, 'reports@1', 'recentPlay')) void this.call(song.source, 'reports@1', 'recentPlay', [M.songJSON(song)]).catch(() => {});
  }
}
