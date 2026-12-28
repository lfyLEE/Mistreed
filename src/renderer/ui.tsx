import { memo, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Album as AlbumIcon, Download, Heart, ListEnd, ListMusic, ListPlus, Loader2, MessageSquare, Music, Play, RefreshCw, Trash2, User, X, MoreHorizontal, Pause } from 'lucide-react';
import { api } from './api';
import { app, attempt, can, download, fmtCount, fmtTime, go, modal, openMenu, tid, toggleLike, useApp, type MenuItem } from './store';
import { currentSong, playList, playNext, toggle, usePlayer } from './player';
import { coverAt } from '../shared/models';
import { artistNames, songKey, type Album, type Artist, type Playlist, type Song } from '../shared/types';

export function IconBtn({ id, label, active, className = '', children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { id: string; label: string; active?: boolean }) {
  return <button type="button" data-testid={id} title={label} aria-label={label} className={`icon-btn ${active ? 'on' : ''} ${className}`} {...rest}>{children}</button>;
}

export function Btn({ id, kind = 'ghost', icon, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { id: string; kind?: 'primary' | 'ghost' | 'soft' | 'danger'; icon?: ReactNode }) {
  return <button type="button" data-testid={id} className={`btn btn-${kind} ${className}`} {...rest}>{icon}{children}</button>;
}

export function Cover({ src, size, round, className = '', icon }: { src?: string; size?: number; round?: boolean; className?: string; icon?: ReactNode }) {
  const [bad, setBad] = useState<string>();
  const [plain, setPlain] = useState<string>();
  const px = size ? (size <= 64 ? 150 : size <= 200 ? 400 : 800) : className.includes('np-cover') ? 800 : 400;
  const url = src && plain !== src ? coverAt(src, px) : src;
  return (
    <div className={`cover ${round ? 'round' : ''} ${className}`} style={size ? { width: size, height: size } : undefined}>
      {src && bad !== src ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => (url !== src ? setPlain(src) : setBad(src))} /> : (icon ?? <Music size={size ? Math.max(14, size * 0.4) : 28} />)}
    </div>
  );
}

export const Spinner = ({ size = 18 }: { size?: number }) => <Loader2 size={size} className="spin" />;

export function Loading({ rows = 6 }: { rows?: number }) {
  return <div className="skeleton-list">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton-row"><i /><span /></div>)}</div>;
}

export function Empty({ title, text, icon, children }: { title: string; text?: string; icon?: ReactNode; children?: ReactNode }) {
  return <div className="empty">{icon}<h3>{title}</h3>{text && <p>{text}</p>}{children && <div className="row">{children}</div>}</div>;
}

export function LoadState({ id, state, children }: { id: string; state: { data?: any; error?: string; loading: boolean; reload: () => void }; children: ReactNode }) {
  if (state.data === undefined) {
    if (state.error) return <Empty title="加载失败" text={state.error}><Btn id={`${id}_retry_btn`} kind="soft" icon={<RefreshCw size={15} />} onClick={state.reload}>重试</Btn></Empty>;
    return state.loading ? <Loading /> : null;
  }
  return <>{children}</>;
}

export function Dialog({ id, title, children, onClose, wide, footer }: { id: string; title: string; children: ReactNode; onClose?: () => void; wide?: boolean; footer?: ReactNode }) {
  const close = onClose ?? (() => modal(null));
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });
  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <header><h2>{title}</h2><IconBtn id={`${id}_close_btn`} label="关闭" onClick={close}><X size={18} /></IconBtn></header>
        <div className="dialog-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

export function Tabs<V extends string | number>({ id, value, items, onChange }: { id: string; value: V; items: { value: V; label: string }[]; onChange: (v: V) => void }) {
  return (
    <div className="tabs" role="tablist">
      {items.map((t, i) => <button key={String(t.value)} role="tab" aria-selected={t.value === value} data-testid={`${id}_${tid(String(t.value)) === 'x' ? i : tid(String(t.value))}_tab`} className={t.value === value ? 'on' : ''} onClick={() => onChange(t.value)}>{t.label}</button>)}
    </div>
  );
}

export function Switch({ id, checked, onChange, label }: { id: string; checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} data-testid={id} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}><i /></button>;
}

export function Select<V extends string | number>({ id, value, options, onChange }: { id: string; value: V; options: { value: V; label: string }[]; onChange: (v: V) => void }) {
  return (
    <select data-testid={id} className="select" value={String(value)} onChange={(e) => { const o = options.find((x) => String(x.value) === e.target.value); if (o) onChange(o.value); }}>
      {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
    </select>
  );
}

export function Section({ title, id, more, children, action }: { title: string; id: string; more?: () => void; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        {more ? <button className="section-title link" data-testid={`${id}_more_btn`} onClick={more}>{title}<span>›</span></button> : <h2 className="section-title">{title}</h2>}
        {action}
      </div>
      {children}
    </section>
  );
}

export function Shelf({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className={`shelf ${className}`} onWheel={(e) => {
      if (e.shiftKey && ref.current) ref.current.scrollLeft += e.deltaY;
    }}>{children}</div>
  );
}

export function songMenu(song: Song, extra: MenuItem[] = []): MenuItem[] {
  const liked = app.get().liked.has(songKey(song));
  const items: MenuItem[] = [
    { id: 'play_next', label: '下一首播放', icon: ListEnd, run: () => playNext(song) },
    { id: 'like', label: liked ? '取消喜欢' : '喜欢', icon: Heart, run: () => void toggleLike(song) },
  ];
  if (can(song.source, 'mutations@1', 'updatePlaylistTracks')) items.push({ id: 'add_to', label: '添加到歌单', icon: ListPlus, run: () => modal({ kind: 'addTo', songs: [song] }) });
  items.push({ id: 'download', label: '下载', icon: Download, run: () => void download([song]) });
  if (can(song.source, 'coda.comments@1', 'getComments')) items.push({ id: 'comments', label: '查看评论', icon: MessageSquare, run: () => modal({ kind: 'comments', song }) });
  if (can(song.source, 'catalog@1', 'getSimilarSongs')) items.push({ id: 'similar', label: '相似歌曲', icon: ListMusic, run: () => void attempt(async () => { const songs = await api.catalog.similarSongs(song); go({ page: 'songs', title: `与「${song.title}」相似`, songs, cover: song.coverUrl }); }) });
  const artist = song.artists.find((a) => a.id);
  if (artist && can(song.source, 'catalog@1', 'getArtistDetail')) items.push({ id: 'artist', label: `歌手：${artist.name}`, icon: User, run: () => go({ page: 'artist', artist: { source: song.source, id: artist.id!, name: artist.name } }) });
  if (song.albumId && can(song.source, 'catalog@1', 'getAlbumDetail')) items.push({ id: 'album', label: `专辑：${song.album}`, icon: AlbumIcon, run: () => go({ page: 'album', album: { source: song.source, id: song.albumId!, title: song.album, artist: artistNames(song), coverUrl: song.coverUrl } }) });
  return [...items, ...extra];
}

export function ArtistLinks({ song, id }: { song: Song; id: string }) {
  const linkable = can(song.source, 'catalog@1', 'getArtistDetail');
  return (
    <span className="artists">
      {song.artists.map((a, i) => (
        <span key={i}>
          {i > 0 && ' / '}
          {linkable && a.id ? <button className="text-link" data-testid={`${id}_artist_${i}_link`} onClick={(e) => { e.stopPropagation(); go({ page: 'artist', artist: { source: song.source, id: a.id!, name: a.name } }); }}>{a.name}</button> : a.name}
        </span>
      ))}
    </span>
  );
}

interface RowProps { song: Song; i: number; id: string; onPlay: (i: number) => void; extra?: (s: Song) => MenuItem[]; showAlbum?: boolean; badge?: string; tag?: ReactNode }

const SongRow = memo(function SongRow({ song, i, id, onPlay, extra, showAlbum = true, badge, tag }: RowProps) {
  const k = songKey(song);
  const current = usePlayer((s) => { const c = currentSong(s); return !!c && songKey(c) === k; });
  const playing = usePlayer((s) => current && s.playing);
  const liked = useApp((s) => s.liked.has(k));
  const rid = `${id}_song_${i}`;
  const menu = (e: React.MouseEvent) => openMenu(e, songMenu(song, extra?.(song)));
  return (
    <div className={`song-row ${current ? 'current' : ''}`} data-testid={`${rid}_row`} role="button" tabIndex={0}
      onDoubleClick={() => onPlay(i)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onPlay(i); }} onContextMenu={menu}>
      <button className="song-index" data-testid={`${rid}_play_btn`} aria-label="播放" onClick={() => (current ? toggle() : onPlay(i))}>
        <span className="num">{current ? <span className={`eq ${playing ? 'live' : ''}`}><i /><i /><i /></span> : i + 1}</span>
        <span className="hover-play">{playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}</span>
      </button>
      <Cover src={song.coverUrl} size={40} />
      <div className="song-main">
        <div className="song-title">{song.title}{song.fee === 1 && <em className="vip">VIP</em>}</div>
        <div className="song-sub"><ArtistLinks song={song} id={rid} /></div>
      </div>
      {showAlbum && <div className="song-album">
        {song.albumId && can(song.source, 'catalog@1', 'getAlbumDetail')
          ? <button className="text-link" data-testid={`${rid}_album_link`} onClick={() => go({ page: 'album', album: { source: song.source, id: song.albumId!, title: song.album, artist: artistNames(song), coverUrl: song.coverUrl } })}>{song.album}</button>
          : song.album}
      </div>}
      {badge && <span className="song-badge">{badge}</span>}
      {tag}
      <IconBtn id={`${rid}_like_btn`} label={liked ? '取消喜欢' : '喜欢'} active={liked} className={`row-like ${liked ? 'shown' : ''}`} onClick={() => void toggleLike(song)}><Heart size={16} fill={liked ? 'currentColor' : 'none'} /></IconBtn>
      <span className="song-time">{song.durationMs ? fmtTime(song.durationMs) : ''}</span>
      <IconBtn id={`${rid}_menu_btn`} label="更多" className="row-more" onClick={menu}><MoreHorizontal size={16} /></IconBtn>
    </div>
  );
});

export function SongList({ songs, id, context, extra, showAlbum, badge, tag, onPlay }: { songs: Song[]; id: string; context?: string; extra?: (s: Song) => MenuItem[]; showAlbum?: boolean; badge?: (i: number) => string; tag?: (i: number) => ReactNode; onPlay?: (i: number) => void }) {
  const [limit, setLimit] = useState(120);
  const sentinel = useRef<HTMLDivElement>(null);
  const latest = useRef({ songs, context, onPlay });
  latest.current = { songs, context, onPlay };
  const play = useRef((i: number) => { const l = latest.current; if (l.onPlay) l.onPlay(i); else playList(l.songs, i, l.context); }).current;
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) setLimit((n) => n + 150); }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [limit, songs.length]);
  return (
    <div className="song-list">
      {songs.slice(0, limit).map((s, i) => <SongRow key={`${songKey(s)}-${i}`} song={s} i={i} id={id} onPlay={play} extra={extra} showAlbum={showAlbum} badge={badge?.(i)} tag={tag?.(i)} />)}
      {limit < songs.length && <div ref={sentinel} style={{ height: 1 }} />}
    </div>
  );
}

export function SongGrid({ songs, id, context }: { songs: Song[]; id: string; context?: string }) {
  const cur = usePlayer((s) => { const c = currentSong(s); return c ? songKey(c) : ''; });
  return (
    <Shelf className="song-grid">
      {songs.map((s, i) => (
        <button key={`${songKey(s)}-${i}`} className={`grid-song ${cur === songKey(s) ? 'current' : ''}`} data-testid={`${id}_song_${i}_btn`}
          onClick={() => playList(songs, i, context)} onContextMenu={(e) => openMenu(e, songMenu(s))}>
          <Cover src={s.coverUrl} size={52} />
          <span className="song-main"><span className="song-title">{s.title}</span><span className="song-sub">{artistNames(s)}</span></span>
        </button>
      ))}
    </Shelf>
  );
}

export function PlaylistCard({ p, id }: { p: Playlist; id: string }) {
  return (
    <div className="card" data-testid={`${id}_card`} role="button" tabIndex={0} onClick={() => go({ page: 'playlist', playlist: p })} onKeyDown={(e) => e.key === 'Enter' && go({ page: 'playlist', playlist: p })}>
      <div className="card-art">
        <Cover src={p.coverUrl} />
        {!!p.playCount && <span className="card-count"><Play size={10} fill="currentColor" />{fmtCount(p.playCount)}</span>}
        <button className="card-play" data-testid={`${id}_play_btn`} aria-label="播放" onClick={(e) => { e.stopPropagation(); void attempt(async () => { const r = await api.catalog.playlist(p); playList(r.songs, 0, r.playlist.title); }); }}><Play size={18} fill="currentColor" /></button>
      </div>
      <div className="card-title">{p.title}</div>
      {(p.subtitle || p.creatorName) && <div className="card-sub">{p.subtitle || p.creatorName}</div>}
    </div>
  );
}

export function AlbumCard({ a, id }: { a: Album; id: string }) {
  return (
    <div className="card" data-testid={`${id}_card`} role="button" tabIndex={0} onClick={() => go({ page: 'album', album: a })} onKeyDown={(e) => e.key === 'Enter' && go({ page: 'album', album: a })}>
      <div className="card-art">
        <Cover src={a.coverUrl} />
        <button className="card-play" data-testid={`${id}_play_btn`} aria-label="播放" onClick={(e) => { e.stopPropagation(); void attempt(async () => { const r = await api.catalog.album(a); playList(r.songs, 0, r.album.title); }); }}><Play size={18} fill="currentColor" /></button>
      </div>
      <div className="card-title">{a.title}</div>
      <div className="card-sub">{a.artist}</div>
    </div>
  );
}

export function ArtistCard({ a, id }: { a: Artist; id: string }) {
  return (
    <button className="card artist-card" data-testid={`${id}_card`} onClick={() => go({ page: 'artist', artist: a })}>
      <Cover src={a.coverUrl} round icon={<User size={32} />} />
      <div className="card-title">{a.name}</div>
    </button>
  );
}

export function Cards({ kind, items, id, grid, tag }: { kind: string; items: any[]; id: string; grid?: boolean; tag?: (i: number) => ReactNode }) {
  const body = items.map((x, i) => {
    const card = kind === 'albums' ? <AlbumCard key={i} a={x} id={`${id}_${i}`} /> : kind === 'artists' ? <ArtistCard key={i} a={x} id={`${id}_${i}`} /> : <PlaylistCard key={i} p={x} id={`${id}_${i}`} />;
    return tag ? <div key={i} className={`tagged-card ${kind === 'artists' ? 'centered' : ''}`}>{card}{tag(i)}</div> : card;
  });
  return grid ? <div className="card-grid">{body}</div> : <Shelf>{body}</Shelf>;
}

export function removeItem(label: string, run: () => void): MenuItem { return { id: 'remove', label, icon: Trash2, danger: true, run }; }

export function MoreBtn({ id, loading, onClick }: { id: string; loading?: boolean; onClick: () => void }) {
  return <div className="center-row"><Btn id={`${id}_load_more_btn`} kind="soft" disabled={loading} onClick={onClick}>{loading ? <Spinner size={15} /> : '加载更多'}</Btn></div>;
}
