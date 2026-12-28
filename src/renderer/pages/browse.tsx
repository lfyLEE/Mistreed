import { useEffect, useState, type ReactNode } from 'react';
import { Check, Download, Heart, MoreHorizontal, Pencil, Play, Plus, Radio, RefreshCw, Search, Shuffle, Sparkles, Trash2, User, X } from 'lucide-react';
import { api } from '../api';
import { accountOf, app, attempt, back, can, confirmBox, download, fmtCount, go, openMenu, promptBox, refreshLibrary, stagePlugin, useApp, useLoad, usePlatform, type MenuItem } from '../store';
import { playList, radioFeed, shufflePlay, startFm, startScene } from '../player';
import { Btn, Cards, Cover, Empty, IconBtn, LoadState, MoreBtn, removeItem, Section, Shelf, SongGrid, SongList, Tabs } from '../ui';
import { artistNames, songKey, type Album, type Artist, type PlatformInfo, type Playlist, type Song } from '../../shared/types';
import appIcon from '../assets/icon.png';

export function useScope() {
  const p = usePlatform();
  const acc = useApp((s) => accountOf(p?.id, s));
  return { p, acc, key: p ? `${p.id}@${acc?.id ?? ''}` : null };
}

export function NeedPlatform() {
  const starting = useApp((s) => s.plugins.some((x) => x.status === 'starting'));
  const installed = useApp((s) => s.plugins.length);
  if (starting) return <Empty title="正在启动插件…" />;
  return (
    <div className="welcome">
      <img className="app-icon welcome-mark" src={appIcon} width={84} height={84} alt="Mistreed" draggable={false} />
      <h1>{installed ? '还没有启用的音乐平台' : '先安装一个音乐插件'}</h1>
      <p>Mistreed 本身不带曲库。安装 .codaplugin 插件后，就能搜索、浏览和播放对应平台的音乐。</p>
      <div className="row">
        <Btn id="welcome_install_plugin_btn" kind="primary" icon={<Plus size={16} />} onClick={() => void stagePlugin(api.plugins.choose())}>选择插件文件</Btn>
        <Btn id="welcome_open_plugins_btn" kind="soft" onClick={() => go({ page: 'plugins' })}>管理插件</Btn>
      </div>
      <small>也可以把插件文件直接拖进窗口</small>
    </div>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return <div className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div><div className="row">{children}</div></div>;
}

export function HomePage() {
  const { p, key } = useScope();
  const st = useLoad(key && `home:${key}`, (r) => api.catalog.home(p!.id, r));
  if (!p) return <NeedPlatform />;
  const d = st.data;
  const hour = new Date().getHours();
  const greet = hour < 6 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  return (
    <div className="page">
      <PageHead title={greet} sub={p.name}>
        <IconBtn id="home_header_refresh_btn" label="刷新" onClick={st.reload} disabled={st.loading}><RefreshCw size={17} className={st.loading ? 'spin' : ''} /></IconBtn>
      </PageHead>
      <LoadState id="home" state={st}>
        {d && <>
          {(d.daily.length > 0 || d.fm || d.radar.length > 0) && (
            <Shelf className="hero-shelf">
              {d.daily.length > 0 && (
                <div className="hero" data-testid="home_daily_card" role="button" tabIndex={0} onClick={() => go({ page: 'songs', title: d.dailyTitle, songs: d.daily, cover: d.daily[0].coverUrl })}>
                  <Cover src={d.daily[0].coverUrl} className="hero-bg" />
                  <div className="hero-body"><small>{new Date().getDate()} 日 · {d.daily.length} 首</small><h3>{d.dailyTitle}</h3><p>{d.daily.slice(0, 3).map((s) => s.title).join(' · ')}</p></div>
                  <button className="hero-play" data-testid="home_daily_play_btn" aria-label="播放" onClick={(e) => { e.stopPropagation(); playList(d.daily, 0, d.dailyTitle); }}><Play size={18} fill="currentColor" /></button>
                </div>
              )}
              {d.fm && (
                <div className="hero hero-fm" data-testid="home_fm_card" role="button" tabIndex={0} onClick={() => void startFm(p.id)}>
                  <Radio size={64} className="hero-icon" />
                  <div className="hero-body"><small>无限播放</small><h3>私人漫游</h3><p>根据你的口味持续推荐</p></div>
                  <span className="hero-play"><Play size={18} fill="currentColor" /></span>
                </div>
              )}
              {d.radar.map((r, i) => (
                <div key={r.id} className="hero" data-testid={`home_radar_${i}_card`} role="button" tabIndex={0} onClick={() => go({ page: 'playlist', playlist: r })}>
                  <Cover src={r.coverUrl} className="hero-bg" />
                  <div className="hero-body"><small>私人雷达</small><h3>{r.title}</h3><p>{r.subtitle}</p></div>
                  <button className="hero-play" data-testid={`home_radar_${i}_play_btn`} aria-label="播放" onClick={(e) => { e.stopPropagation(); void attempt(async () => playList((await api.catalog.playlist(r)).songs, 0, r.title)); }}><Play size={18} fill="currentColor" /></button>
                </div>
              ))}
            </Shelf>
          )}
          {d.scenes.length > 0 && (
            <Section title="听歌模式" id="home_scenes">
              <div className="chips">{d.scenes.map((s, i) => <button key={i} className="chip" data-testid={`home_scene_${i}_btn`} onClick={() => void startScene(p.id, s)}>{s.title}</button>)}</div>
            </Section>
          )}
          {d.daily.length > 0 && !d.sections.some((s) => s.kind === 'songs') && (
            <Section title={d.dailyTitle} id="home_daily" more={() => go({ page: 'songs', title: d.dailyTitle, songs: d.daily, cover: d.daily[0].coverUrl })}>
              <SongGrid songs={d.daily.slice(0, 18)} id="home_daily" context={d.dailyTitle} />
            </Section>
          )}
          {d.sections.map((s, i) => (
            <Section key={s.id} title={s.title} id={`home_section_${i}`} more={() => s.id === 'charts' ? go({ page: 'charts' }) : s.kind === 'songs' ? go({ page: 'songs', title: s.title, songs: s.items }) : go({ page: 'section', title: s.title, kind: s.kind, items: s.items })}>
              {s.kind === 'songs' ? <SongGrid songs={s.items} id={`home_section_${i}`} context={s.title} /> : <Cards kind={s.kind} items={s.items} id={`home_section_${i}`} />}
            </Section>
          ))}
          {!d.daily.length && !d.sections.length && !d.radar.length && !d.scenes.length && !d.fm && <Empty title="这个平台没有首页内容" text="可以直接搜索你想听的歌" icon={<Search size={30} />} />}
        </>}
      </LoadState>
    </div>
  );
}

export function ExplorePage() {
  const { p, key } = useScope();
  const shelves = useLoad(key && `shelves:${key}`, async () => {
    const list = await api.catalog.shelves(p!.id);
    if (!list.length && can(p!.id, 'recommendations@1', 'getRecommendedCollections')) return [{ id: 'recommended', title: '推荐', tier: 'recommended' }];
    return list;
  });
  const [sel, setSel] = useState<string>();
  const current = shelves.data?.find((s) => s.id === sel) ?? shelves.data?.[0];
  const items = useLoad(current ? `shelf:${key}:${current.id}` : null, () => api.catalog.shelf(p!.id, current!.id, 0));
  const [more, setMore] = useState(false);
  if (!p) return <NeedPlatform />;
  const hasCharts = can(p.id, 'coda.charts@1', 'getToplists');
  const loadMore = async () => {
    setMore(true);
    const r = await attempt(() => api.catalog.shelf(p.id, current!.id, items.data!.items.length));
    if (r) items.mutate((d) => ({ items: [...d.items, ...r.items.filter((x) => !d.items.some((y) => y.id === x.id))], hasMore: r.hasMore && r.items.length > 0 }));
    setMore(false);
  };
  return (
    <div className="page">
      <PageHead title="探索">{hasCharts && <Btn id="explore_header_charts_btn" kind="soft" onClick={() => go({ page: 'charts' })}>排行榜</Btn>}</PageHead>
      <LoadState id="explore" state={shelves}>
        {shelves.data && !shelves.data.length && (hasCharts ? <ChartList /> : <Empty title="这个平台暂不支持探索" />)}
        {!!shelves.data?.length && <>
          <div className="chips wrap">{shelves.data.map((s, i) => <button key={s.id} className={`chip ${s.id === current?.id ? 'on' : ''}`} data-testid={`explore_shelf_${i}_btn`} onClick={() => setSel(s.id)}>{s.title}</button>)}</div>
          <LoadState id="explore_shelf" state={items}>
            {items.data && <><Cards grid kind="playlists" items={items.data.items} id="explore_list" />
              {!items.data.items.length && <Empty title="这里暂时没有内容" />}
              {items.data.hasMore && <MoreBtn id="explore_list" loading={more} onClick={loadMore} />}</>}
          </LoadState>
        </>}
      </LoadState>
    </div>
  );
}

function ChartList() {
  const { p, key } = useScope();
  const st = useLoad(key && `charts:${key}`, () => api.catalog.charts(p!.id));
  return (
    <LoadState id="charts" state={st}>
      <div className="chart-grid">
        {st.data?.map(({ chart, preview }, i) => (
          <button key={chart.id} className="chart" data-testid={`charts_list_${i}_card`} onClick={() => go({ page: 'playlist', playlist: chart })}>
            <Cover src={chart.coverUrl ?? preview[0]?.coverUrl} size={112} />
            <div className="chart-body">
              <h3>{chart.title}</h3>
              {preview.length ? preview.map((s, j) => <p key={j}><b>{j + 1}</b>{s.title}<span> - {artistNames(s)}</span></p>) : <p><span>{chart.subtitle || chart.description || '查看榜单'}</span></p>}
            </div>
          </button>
        ))}
      </div>
      {st.data && !st.data.length && <Empty title="暂无榜单" />}
    </LoadState>
  );
}

export function ChartsPage() {
  const p = usePlatform();
  if (!p) return <NeedPlatform />;
  return <div className="page"><PageHead title="排行榜" /><ChartList /></div>;
}

type Kind = 'songs' | 'albums' | 'artists' | 'playlists';
const KINDS: { value: Kind; label: string; member: string }[] = [
  { value: 'songs', label: '单曲', member: 'searchSongs' }, { value: 'albums', label: '专辑', member: 'searchAlbums' },
  { value: 'artists', label: '歌手', member: 'searchArtists' }, { value: 'playlists', label: '歌单', member: 'searchPlaylists' },
];

export function SearchPage({ q }: { q: string }) {
  const { p, key } = useScope();
  const [kind, setKind] = useState<Kind>('songs');
  const [more, setMore] = useState(false);
  const kinds = KINDS.filter((k) => can(p?.id, 'search@1', k.member));
  const k = kinds.some((x) => x.value === kind) ? kind : kinds[0]?.value;
  const st = useLoad(key && k ? `search:${key}:${k}:${q}` : null, () => api.catalog.search(p!.id, k!, q, 0));
  if (!p) return <NeedPlatform />;
  if (!k) return <Empty title="这个平台不支持搜索" />;
  const loadMore = async () => {
    setMore(true);
    const r = await attempt(() => api.catalog.search(p.id, k, q, st.data!.items.length));
    if (r) st.mutate((d) => ({ ...r, items: [...d.items, ...r.items] }));
    setMore(false);
  };
  return (
    <div className="page">
      <PageHead title={`“${q}”`} sub={st.data?.total ? `共 ${st.data.total} 个结果` : '搜索结果'}>
        {k === 'songs' && !!st.data?.items.length && <Btn id="search_header_play_all_btn" kind="primary" icon={<Play size={15} fill="currentColor" />} onClick={() => playList(st.data!.items, 0, `搜索：${q}`)}>播放全部</Btn>}
      </PageHead>
      <Tabs id="search_kind" value={k} items={kinds} onChange={setKind} />
      <LoadState id="search" state={st}>
        {st.data && (st.data.items.length ? <>
          {k === 'songs' ? <SongList songs={st.data.items} id="search_results" context={`搜索：${q}`} /> : <Cards grid kind={k} items={st.data.items} id="search_results" />}
          {st.data.hasMore && <MoreBtn id="search_results" loading={more} onClick={loadMore} />}
        </> : <Empty title="没有找到相关结果" text="换个关键词试试" />)}
      </LoadState>
    </div>
  );
}

export function Hero({ id, cover, round, kicker, title, meta, desc, songs, onPlay, children, icon }: { id: string; cover?: string; round?: boolean; kicker: string; title: string; meta?: ReactNode; desc?: string; songs: Song[]; onPlay?: () => void; children?: ReactNode; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="detail-hero">
      <Cover src={cover} size={196} round={round} icon={icon} className="detail-cover" />
      <div className="detail-info">
        <small>{kicker}</small>
        <h1>{title}</h1>
        {meta && <div className="detail-meta">{meta}</div>}
        {desc && <p className={`detail-desc ${open ? 'open' : ''}`} data-testid={`${id}_desc_toggle`} role="button" tabIndex={0} onClick={() => setOpen(!open)}>{desc}</p>}
        <div className="row detail-actions">
          <Btn id={`${id}_play_btn`} kind="primary" icon={<Play size={16} fill="currentColor" />} disabled={!songs.length} onClick={onPlay ?? (() => playList(songs, 0, title))}>播放</Btn>
          <Btn id={`${id}_shuffle_btn`} kind="soft" icon={<Shuffle size={16} />} disabled={!songs.length} onClick={() => shufflePlay(songs, title)}>随机</Btn>
          <IconBtn id={`${id}_download_btn`} label="下载全部" className="filled" disabled={!songs.length} onClick={() => confirmBox(`下载 ${songs.length} 首歌曲？`, () => download(songs), undefined, '下载')}><Download size={17} /></IconBtn>
          {children}
        </div>
      </div>
    </div>
  );
}

export function FilterableSongs({ songs, id, context, extra, showAlbum, onPlay }: { songs: Song[]; id: string; context?: string; extra?: any; showAlbum?: boolean; onPlay?: (i: number) => void }) {
  const [f, setF] = useState('');
  const q = f.trim().toLowerCase();
  const list = q ? songs.filter((s) => `${s.title} ${artistNames(s)} ${s.album}`.toLowerCase().includes(q)) : songs;
  return (
    <>
      {songs.length > 12 && <div className="list-filter"><Search size={14} /><input data-testid={`${id}_filter_input`} placeholder="在列表中查找" value={f} onChange={(e) => setF(e.target.value)} />{f && <IconBtn id={`${id}_filter_clear_btn`} label="清除" onClick={() => setF('')}><X size={13} /></IconBtn>}</div>}
      <SongList songs={list} id={id} context={context} extra={extra} showAlbum={showAlbum} onPlay={q ? undefined : onPlay} />
      {!list.length && <Empty title={q ? '没有匹配的歌曲' : '这里还没有歌曲'} />}
    </>
  );
}

export function PlaylistPage({ playlist }: { playlist: Playlist }) {
  const acc = useApp((s) => accountOf(playlist.source, s));
  const st = useLoad(`playlist:${playlist.source}:${playlist.id}:${acc?.id ?? ''}`, () => api.catalog.playlist(playlist));
  const d = st.data;
  const p = d?.playlist ?? playlist;
  const songs = d?.songs ?? [];
  const src = p.source;
  const feed = d?.radio ? radioFeed(src, p.title, d.radio) : null;
  const play = (i: number) => playList(songs, i, p.title, feed);
  const sub = async () => {
    const on = !p.isSubscribed;
    await attempt(async () => { await api.catalog.subscribePlaylist(p, on); st.mutate((x) => ({ ...x, playlist: { ...x.playlist, isSubscribed: on } })); void refreshLibrary(true); }, on ? '已收藏歌单' : '已取消收藏');
  };
  const menu = (e: React.MouseEvent) => {
    const items: MenuItem[] = [];
    if (can(src, 'mutations@1', 'renamePlaylist')) items.push({ id: 'rename', label: '重命名', icon: Pencil, run: () => promptBox('重命名歌单', async (v) => { const t = await api.catalog.renamePlaylist(p, v); st.mutate((x) => ({ ...x, playlist: { ...x.playlist, title: t } })); void refreshLibrary(true); }, p.title) });
    if (can(src, 'mutations@1', 'deletePlaylist')) items.push({ id: 'delete', label: '删除歌单', icon: Trash2, danger: true, run: () => confirmBox(`删除歌单「${p.title}」？`, async () => { await api.catalog.deletePlaylist(p); void refreshLibrary(true); back(); }, undefined, '删除') });
    openMenu(e, items);
  };
  const removable = p.isOwned && can(src, 'mutations@1', 'updatePlaylistTracks');
  return (
    <div className="page">
      <Hero id="playlist_hero" cover={p.coverUrl} kicker={p.type === 'chart' ? '排行榜' : '歌单'} title={p.title} desc={p.description} songs={songs} onPlay={() => play(0)}
        meta={[p.creatorName, `${songs.length || p.trackCount} 首`, p.playCount ? `${fmtCount(p.playCount)} 次播放` : ''].filter(Boolean).join(' · ')}>
        {acc && !p.isOwned && p.type !== 'chart' && can(src, 'mutations@1', 'subscribePlaylist') && <IconBtn id="playlist_hero_subscribe_btn" label={p.isSubscribed ? '取消收藏' : '收藏歌单'} className="filled" active={p.isSubscribed} onClick={sub}>{p.isSubscribed ? <Check size={17} /> : <Heart size={17} />}</IconBtn>}
        {p.isLiked && songs.length > 0 && can(src, 'recommendations@1', 'getIntelligenceList') && <IconBtn id="playlist_hero_intelligence_btn" label="心动模式" className="filled" onClick={() => void attempt(async () => playList(await api.catalog.intelligence(songs[0], p), 0, '心动模式'))}><Sparkles size={17} /></IconBtn>}
        {p.isOwned && !p.isLiked && (can(src, 'mutations@1', 'renamePlaylist') || can(src, 'mutations@1', 'deletePlaylist')) && <IconBtn id="playlist_hero_menu_btn" label="更多" className="filled" onClick={menu}><MoreHorizontal size={17} /></IconBtn>}
      </Hero>
      <LoadState id="playlist" state={st}>
        <FilterableSongs songs={songs} id="playlist_list" context={p.title} onPlay={play}
          extra={removable ? (s: Song) => [removeItem('从歌单移除', () => void attempt(async () => { await api.catalog.updateTracks(p, [s], false); st.mutate((x) => ({ ...x, songs: x.songs.filter((y) => songKey(y) !== songKey(s)) })); }, '已移除'))] : undefined} />
      </LoadState>
    </div>
  );
}

export function AlbumPage({ album }: { album: Album }) {
  const acc = useApp((s) => accountOf(album.source, s));
  const st = useLoad(`album:${album.source}:${album.id}`, () => api.catalog.album(album));
  const a = st.data?.album ?? album;
  const savable = !!acc && can(a.source, 'mutations@1', 'subscribeAlbum');
  const saved = useLoad(savable ? `albumSaved:${a.source}:${a.id}:${acc!.id}` : null, () => api.catalog.albumSaved(a));
  const artist = st.data?.artist;
  const date = a.releaseDate ? new Date(a.releaseDate < 1e11 ? a.releaseDate * 1000 : a.releaseDate).getFullYear() : '';
  return (
    <div className="page">
      <Hero id="album_hero" cover={a.coverUrl} kicker={a.releaseType || '专辑'} title={a.title} desc={a.description} songs={st.data?.songs ?? []}
        meta={<>{artist ? <button className="text-link" data-testid="album_hero_artist_link" onClick={() => go({ page: 'artist', artist })}>{a.artist || artist.name}</button> : a.artist}{date ? ` · ${date}` : ''}{st.data ? ` · ${st.data.songs.length} 首` : ''}</>}>
        {savable && <IconBtn id="album_hero_save_btn" label={saved.data ? '取消收藏' : '收藏专辑'} className="filled" active={!!saved.data} onClick={() => void attempt(async () => { const on = !saved.data; await api.catalog.subscribeAlbum(a, on); saved.mutate(() => on); }, saved.data ? '已取消收藏' : '已收藏专辑')}>{saved.data ? <Check size={17} /> : <Heart size={17} />}</IconBtn>}
      </Hero>
      <LoadState id="album" state={st}><SongList songs={st.data?.songs ?? []} id="album_list" context={a.title} showAlbum={false} /></LoadState>
    </div>
  );
}

export function ArtistPage({ artist }: { artist: Artist }) {
  const acc = useApp((s) => accountOf(artist.source, s));
  const st = useLoad(`artist:${artist.source}:${artist.id}`, () => api.catalog.artist(artist));
  const a = st.data?.artist ?? artist;
  const [tab, setTab] = useState<'songs' | 'albums'>('songs');
  const [more, setMore] = useState(false);
  const [tracksMore, setTracksMore] = useState(can(a.source, 'catalog@1', 'getArtistTracks'));
  const followable = !!acc && can(a.source, 'mutations@1', 'followArtist');
  const followed = useLoad(followable ? `followed:${a.source}:${a.id}:${acc!.id}` : null, () => api.catalog.artistFollowed(a));
  const d = st.data;
  const moreSongs = async () => {
    setMore(true);
    const r = await attempt(() => api.catalog.artistTracks(a, d!.songs.length));
    if (r) {
      const fresh = r.items.filter((s) => !d!.songs.some((x) => x.id === s.id));
      st.mutate((x) => ({ ...x, songs: [...x.songs, ...fresh] }));
      setTracksMore(r.hasMore && fresh.length > 0);
    }
    setMore(false);
  };
  const moreAlbums = async () => {
    setMore(true);
    const r = await attempt(() => api.catalog.artistAlbums(a, d!.albums.length));
    if (r) st.mutate((x) => ({ ...x, albums: [...x.albums, ...r.items], moreAlbums: r.hasMore && r.items.length > 0 }));
    setMore(false);
  };
  return (
    <div className="page">
      <Hero id="artist_hero" cover={a.coverUrl} round icon={<User size={56} />} kicker="歌手" title={a.name} desc={a.description} songs={d?.songs ?? []}
        meta={[a.songCount ? `${a.songCount} 首歌曲` : '', a.albumCount ? `${a.albumCount} 张专辑` : ''].filter(Boolean).join(' · ')}>
        {followable && <Btn id="artist_hero_follow_btn" kind="soft" onClick={() => void attempt(async () => { const on = !followed.data; await api.catalog.followArtist(a, on); followed.mutate(() => on); })}>{followed.data ? '已关注' : '关注'}</Btn>}
      </Hero>
      <LoadState id="artist" state={st}>
        {d && <>
          {d.albums.length > 0 && <Tabs id="artist_tab" value={tab} items={[{ value: 'songs', label: '热门歌曲' }, { value: 'albums', label: '专辑' }]} onChange={setTab} />}
          {tab === 'songs' ? <>
            <SongList songs={d.songs} id="artist_songs" context={a.name} />
            {tracksMore && d.songs.length > 0 && <MoreBtn id="artist_songs" loading={more} onClick={moreSongs} />}
          </> : <>
            <Cards grid kind="albums" items={d.albums} id="artist_albums" />
            {d.moreAlbums && <MoreBtn id="artist_albums" loading={more} onClick={moreAlbums} />}
          </>}
          {d.similar.length > 0 && <Section title="相似歌手" id="artist_similar"><Cards kind="artists" items={d.similar} id="artist_similar" /></Section>}
        </>}
      </LoadState>
    </div>
  );
}

export function SongsPage({ title, songs, cover }: { title: string; songs: Song[]; cover?: string }) {
  return (
    <div className="page">
      <Hero id="songs_hero" cover={cover ?? songs[0]?.coverUrl} kicker="歌曲" title={title} meta={`${songs.length} 首`} songs={songs} />
      <FilterableSongs songs={songs} id="songs_list" context={title} />
    </div>
  );
}

export function SectionPage({ title, kind, items }: { title: string; kind: string; items: any[] }) {
  return <div className="page"><PageHead title={title} /><Cards grid kind={kind} items={items} id="section_list" /></div>;
}

export function SearchBox() {
  const p = usePlatform();
  const route = useApp((s) => s.stack[s.stack.length - 1]);
  const [q, setQ] = useState('');
  const [focus, setFocus] = useState(false);
  const [sugg, setSugg] = useState<string[]>([]);
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  useEffect(() => { if (route.page === 'search') setQ(route.q); }, [route]);
  useEffect(() => {
    if (!focus || !p || !q.trim()) { setSugg([]); return; }
    const t = setTimeout(() => { api.catalog.suggestions(p.id, q.trim()).then(setSugg, () => {}); }, 220);
    return () => clearTimeout(t);
  }, [q, focus, p]);
  const submit = (v: string) => {
    v = v.trim();
    if (!v) return;
    setQ(v);
    void api.history.addSearch(v);
    (document.activeElement as HTMLElement)?.blur();
    go({ page: 'search', q: v });
  };
  const list = q.trim() ? sugg : hist;
  return (
    <div className="search-box">
      <Search size={15} />
      <input data-testid="shell_topbar_search_input" placeholder={p ? `在${p.shortName || p.name}中搜索` : '搜索'} value={q}
        onChange={(e) => { setQ(e.target.value); setHi(-1); }}
        onFocus={() => { setFocus(true); api.history.searches().then(setHist, () => {}); }}
        onBlur={() => setTimeout(() => setFocus(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(list.length - 1, h + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(-1, h - 1)); }
          else if (e.key === 'Enter') submit(hi >= 0 ? list[hi] : q);
          else if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
        }} />
      {focus && list.length > 0 && (
        <div className="search-pop">
          {!q.trim() && <div className="search-pop-head"><span>最近搜索</span><button className="text-link" data-testid="shell_search_clear_history_btn" onMouseDown={(e) => e.preventDefault()} onClick={() => { void api.history.clearSearches(); setHist([]); }}>清空</button></div>}
          {list.map((s, i) => <button key={s} className={i === hi ? 'on' : ''} data-testid={`shell_search_option_${i}_btn`} onMouseDown={(e) => e.preventDefault()} onClick={() => submit(s)}>{s}</button>)}
        </div>
      )}
    </div>
  );
}

export function LoginHint({ p, what }: { p: PlatformInfo; what: string }) {
  return <Empty title={`登录后查看${what}`} icon={<User size={30} />}>{can(p.id, 'auth@1') && <Btn id="hint_login_btn" kind="primary" onClick={() => app.set({ modal: { kind: 'login', source: p.id } })}>登录{p.name}</Btn>}</Empty>;
}
