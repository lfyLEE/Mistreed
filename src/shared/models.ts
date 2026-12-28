import type { Album, Artist, Comment, Credit, Playlist, Song } from './types';

export const str = (v: any): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
export const num = (v: any, d = 0): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : d;
};
export const items = (v: any): any[] => (Array.isArray(v) ? v : Array.isArray(v?.items) ? v.items : []);
export const httpUrl = (v: any): string | undefined => {
  const s = str(v).trim();
  if (!s) return undefined;
  if (s.startsWith('//')) return `https:${s}`;
  return /^https?:\/\//i.test(s) || s.startsWith('data:image/') ? s : undefined;
};

function credits(v: any): Credit[] {
  if (typeof v === 'string') return v ? [{ name: v }] : [];
  const list = Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : [];
  return list.flatMap((c: any) => {
    if (typeof c === 'string') return c ? [{ name: c }] : [];
    const name = str(c?.name);
    if (!name) return [];
    const id = str(c?.id);
    return [id ? { id, name } : { name }];
  });
}

export function toSong(v: any, source: string): Song | null {
  const id = str(v?.id);
  if (!id) return null;
  const data: Record<string, any> = { ...(v.data && typeof v.data === 'object' ? v.data : {}), _id: id };
  const artists = credits(v.artists ?? v.artist);
  if (artists.some((a) => a.id)) data._artists = artists.map((a) => ({ id: a.id ?? null, name: a.name }));
  let album = '';
  let albumId: string | undefined;
  if (typeof v.album === 'string') album = v.album;
  else if (v.album && typeof v.album === 'object') {
    album = str(v.album.name) || str(v.album.title);
    albumId = str(v.album.id) || undefined;
    if (albumId) data._album = { id: albumId, name: album };
  }
  if (str(v.kind)) data._kind = str(v.kind);
  return {
    source, id, title: str(v.title) || str(v.name), artists, album, albumId,
    durationMs: num(v.durationMs), coverUrl: httpUrl(v.coverUrl),
    fee: v.fee != null ? num(v.fee) : v.vip === true ? 1 : 0, data,
  };
}

export const toSongs = (v: any, source: string) => items(v).map((x) => toSong(x, source)).filter((x): x is Song => !!x);

export function songJSON(s: Song) {
  const o: any = {
    id: s.id, title: s.title, album: s.album, durationMs: Math.round(s.durationMs), fee: s.fee,
    artists: s.artists.map((a) => ({ name: a.name })), data: s.data ?? { _id: s.id },
  };
  if (s.coverUrl) o.coverUrl = s.coverUrl;
  return o;
}

export function toPlaylist(v: any, source: string, kind?: string): Playlist | null {
  const id = str(v?.id);
  if (!id) return null;
  const data: Record<string, any> = { ...(v.data && typeof v.data === 'object' ? v.data : {}), _id: id };
  const type = kind ?? (str(v.type) || 'playlist');
  if (type !== 'playlist') data._kind = type;
  if (v.isLiked === true) data._liked = true;
  if (v.isDaily === true) data._daily = true;
  if (num(v.playCount) > 0) data._playCount = num(v.playCount);
  if (str(v.copywriter)) data._copywriter = str(v.copywriter);
  if (str(v.creatorName)) data._creatorName = str(v.creatorName);
  if (httpUrl(v.creatorAvatarUrl)) data._creatorAvatar = httpUrl(v.creatorAvatarUrl);
  if (v.subscribable === false) data._fixed = true;
  return {
    source, id, title: str(v.title) || str(v.name), coverUrl: httpUrl(v.coverUrl), trackCount: num(v.trackCount),
    ownerId: str(v.ownerId) || undefined,
    isOwned: typeof v.isOwned === 'boolean' ? v.isOwned : undefined,
    isSubscribed: typeof v.isSubscribed === 'boolean' ? v.isSubscribed : undefined,
    isLiked: v.isLiked === true || undefined, type,
    subtitle: str(v.subtitle) || str(v.copywriter) || undefined,
    playCount: num(v.playCount) || undefined, creatorName: str(v.creatorName) || undefined,
    description: str(v.description) || undefined, data,
  };
}

export const toPlaylists = (v: any, source: string, kind?: string) => items(v).map((x) => toPlaylist(x, source, kind)).filter((x): x is Playlist => !!x);

export function playlistJSON(p: Playlist) {
  const o: any = { id: p.id, title: p.title, trackCount: p.trackCount, type: p.data?._kind ?? p.type ?? 'playlist', data: p.data ?? { _id: p.id } };
  if (p.coverUrl) o.coverUrl = p.coverUrl;
  if (p.ownerId) o.ownerId = p.ownerId;
  if (p.isOwned !== undefined) o.isOwned = p.isOwned;
  if (p.isSubscribed !== undefined) o.isSubscribed = p.isSubscribed;
  if (p.isLiked) o.isLiked = true;
  return o;
}

export function toAlbum(v: any, source: string): Album | null {
  const id = str(v?.id);
  if (!id) return null;
  return {
    source, id, title: str(v.title) || str(v.name),
    artist: credits(v.artist ?? v.artists).map((c) => c.name).join(' / '),
    coverUrl: httpUrl(v.coverUrl), trackCount: v.trackCount != null ? num(v.trackCount) : undefined,
    releaseDate: num(v.releaseDate) || undefined, releaseType: str(v.releaseType) || undefined,
    description: str(v.description) || undefined,
  };
}
export const toAlbums = (v: any, source: string) => items(v).map((x) => toAlbum(x, source)).filter((x): x is Album => !!x);
export function albumJSON(a: Album) {
  const o: any = { id: a.id, title: a.title, artist: a.artist };
  if (a.coverUrl) o.coverUrl = a.coverUrl;
  return o;
}

export function toArtist(v: any, source: string): Artist | null {
  const id = str(v?.id);
  if (!id) return null;
  return {
    source, id, name: str(v.name), coverUrl: httpUrl(v.coverUrl), description: str(v.description) || undefined,
    songCount: num(v.songCount) || undefined, albumCount: num(v.albumCount) || undefined,
  };
}
export const toArtists = (v: any, source: string) => items(v).map((x) => toArtist(x, source)).filter((x): x is Artist => !!x);
export function artistJSON(a: Artist) {
  const o: any = { id: a.id, name: a.name };
  if (a.coverUrl) o.coverUrl = a.coverUrl;
  return o;
}

export function toComments(v: any): Comment[] {
  return items(v).map((c: any, i: number) => ({
    id: str(c.id) || `c${i}`, content: str(c.content), time: num(c.time), likedCount: num(c.likedCount), liked: c.liked === true,
    user: { id: str(c.user?.id) || undefined, nickname: str(c.user?.nickname), avatarUrl: httpUrl(c.user?.avatarUrl) },
    replyTo: c.replyTo ? { nickname: str(c.replyTo.nickname), content: str(c.replyTo.content) } : undefined,
  }));
}

export function foreignSong(s: Song) {
  const o: any = { source: s.source, id: s.id, data: s.data, title: s.title, artists: s.artists.map((a) => a.name), album: s.album, durationMs: Math.round(s.durationMs) };
  if (/^\d+$/.test(s.id) && Number(s.id) > 0) o.songId = Number(s.id);
  return o;
}

const QQ_TIERS = [68, 90, 120, 150, 180, 300, 500, 800, 1200, 1500];

/** Asks known image CDNs for a smaller copy instead of the full-size original. */
export function coverAt(src: string, size: number): string {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i.exec(src);
  if (!m) return src;
  const host = m[1].toLowerCase();
  let pathname = m[2];
  let query = m[3] ?? '';
  const on = (d: string) => host === d || host.endsWith(`.${d}`);
  if (on('music.126.net')) {
    const items = query.slice(1).split('&').filter((x) => x && !x.startsWith('param='));
    query = `?${[...items, `param=${size}y${size}`].join('&')}`;
  } else if (on('kugou.com')) {
    pathname = pathname.replace(/^\/(stdmusic|softhead|custom)\/\d+\//, `/$1/${size}/`).replace(/\{size\}|%7Bsize%7D/gi, String(size));
  } else if (host === 'y.gtimg.cn' || host.endsWith('.qpic.cn')) {
    const t = QQ_TIERS.find((x) => x >= size) ?? 1500;
    pathname = pathname.replace(/(T00[12])(?:R\d+x\d+)?(M000)/, `$1R${t}x${t}$2`);
  } else if (on('mzstatic.com')) {
    pathname = pathname.replace(/\/\d+x\d+(bb|cc|sr)(-\d+)?\.(jpg|png|webp)$/, `/${size}x${size}$1$2.$3`);
  } else return src;
  return `https://${m[1]}${pathname}${query}`;
}
