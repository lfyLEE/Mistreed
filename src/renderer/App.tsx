import { useEffect, useRef, useState } from 'react';
import { BarChart3, ChevronLeft, ChevronsUpDown, Clock, Cloud, Compass, Download, Heart, Home, Library, Plus, Puzzle, Settings, Trophy, User, Check } from 'lucide-react';
import { api, isMac } from './api';
import { accountOf, app, attempt, back, boot, browsable, can, go, modal, openMenu, promptBox, refreshCustom, refreshLibrary, selectPlatform, stagePlugin, useApp, usePlatform, type Route } from './store';
import { initPlayer, toggle } from './player';
import { Cover, IconBtn } from './ui';
import { ContextMenu, Modals, Toasts } from './modals';
import { NowPlaying, PlayerBar, QueueDrawer } from './player-ui';
import { AlbumPage, ArtistPage, ChartsPage, ExplorePage, HomePage, PlaylistPage, SearchBox, SectionPage, SongsPage } from './pages/browse';
import { SearchPage } from './pages/search';
import { CloudPage, CollectionsPage, DownloadsPage, LikedPage, RecentPage, ReportPage } from './pages/library';
import { AccountsPage, PlatformMark, PluginsPage, SettingsPage } from './pages/manage';
import type { Playlist } from '../shared/types';
import appIcon from './assets/icon.png';

function Nav({ page, icon: Icon, label, badge }: { page: any; icon: any; label: string; badge?: number }) {
  const on = useApp((s) => s.stack[0].page === page);
  return <button className={`nav ${on ? 'on' : ''}`} data-testid={`sidebar_nav_${page}_btn`} onClick={() => go({ page })}><Icon size={17} /><span>{label}</span>{!!badge && <em>{badge}</em>}</button>;
}

function Sidebar() {
  const p = usePlatform();
  const acc = useApp((s) => accountOf(p?.id, s));
  const library = useApp((s) => s.library);
  const route = useApp((s) => s.stack[s.stack.length - 1]);
  const pending = useApp((s) => s.downloads.filter((d) => d.status === 'downloading' || d.status === 'queued').length);
  const updates = useApp((s) => s.plugins.filter((x) => x.update).length);
  const owned = library.filter((l) => l.isOwned && !l.isLiked);
  const saved = library.filter((l) => !l.isOwned && !l.isLiked);
  const switcher = (e: React.MouseEvent) => {
    const list = browsable(app.get());
    openMenu(e, [
      ...list.map((x, i) => ({ id: `platform_${i}`, label: x.name, icon: x.id === p?.id ? Check : undefined, run: () => selectPlatform(x.id) })),
      ...(p && can(p.id, 'auth@1') ? [{ id: 'account', label: acc ? '账户管理' : `登录${p.name}`, icon: User, run: () => (acc ? go({ page: 'accounts' }) : modal({ kind: 'login', source: p.id })) }] : []),
      { id: 'plugins', label: '管理插件', icon: Puzzle, run: () => go({ page: 'plugins' }) },
    ]);
  };
  const pl = (l: Playlist, k: string) => (
    <button key={l.id} className={`nav pl ${route.page === 'playlist' && route.playlist.id === l.id ? 'on' : ''}`} data-testid={`sidebar_playlist_${k}_btn`} onClick={() => go({ page: 'playlist', playlist: l })}>
      <Cover src={l.coverUrl} size={24} /><span>{l.title}</span>
    </button>
  );
  return (
    <aside className="sidebar">
      <div className={`sidebar-top drag ${isMac ? 'mac' : ''}`} />
      <button className="platform-switch" data-testid="sidebar_platform_switch_btn" onClick={switcher}>
        {acc ? <Cover src={acc.avatarURL} size={34} round icon={<User size={16} />} /> : p ? <PlatformMark p={p} size={34} /> : <img className="app-icon" src={appIcon} width={34} height={34} alt="" draggable={false} />}
        <span className="grow"><b>{acc?.nickname ?? p?.name ?? 'Mistreed'}</b><small>{acc ? p?.name : p ? (can(p.id, 'auth@1') ? '未登录' : '音乐平台') : '未安装插件'}</small></span>
        <ChevronsUpDown size={15} />
      </button>
      <nav className="sidebar-scroll">
        <Nav page="home" icon={Home} label="推荐" />
        <Nav page="explore" icon={Compass} label="探索" />
        {can(p?.id, 'coda.charts@1', 'getToplists') && <Nav page="charts" icon={Trophy} label="排行榜" />}
        <Nav page="accounts" icon={User} label="账户" />
        <div className="nav-group">我的</div>
        <Nav page="liked" icon={Heart} label="我喜欢的音乐" />
        <Nav page="downloads" icon={Download} label="下载" badge={pending} />
        <Nav page="recent" icon={Clock} label="最近播放" />
        {can(p?.id, 'library@1') && <Nav page="collections" icon={Library} label="我的收藏" />}
        {can(p?.id, 'coda.cloud@1', 'getCloudTracks') && <Nav page="cloud" icon={Cloud} label="音乐云盘" />}
        <Nav page="report" icon={BarChart3} label="听歌报告" />
        {acc && (owned.length > 0 || can(p?.id, 'mutations@1', 'createPlaylist')) && (
          <div className="nav-group">创建的歌单
            {can(p?.id, 'mutations@1', 'createPlaylist') && <IconBtn id="sidebar_create_playlist_btn" label="新建歌单" onClick={() => promptBox('新建歌单', async (v) => { await api.catalog.createPlaylist(p!.id, v); await refreshLibrary(true); }, '', '歌单名称')}><Plus size={14} /></IconBtn>}
          </div>
        )}
        {owned.map((l, i) => pl(l, `own_${i}`))}
        {saved.length > 0 && <div className="nav-group">收藏的歌单</div>}
        {saved.map((l, i) => pl(l, `saved_${i}`))}
      </nav>
      <div className="sidebar-foot">
        <Nav page="plugins" icon={Puzzle} label="插件与音源" badge={updates} />
        <Nav page="settings" icon={Settings} label="设置" />
      </div>
    </aside>
  );
}

function Page({ r }: { r: Route }) {
  switch (r.page) {
    case 'home': return <HomePage />;
    case 'explore': return <ExplorePage />;
    case 'charts': return <ChartsPage />;
    case 'liked': return <LikedPage />;
    case 'downloads': return <DownloadsPage />;
    case 'recent': return <RecentPage />;
    case 'collections': return <CollectionsPage />;
    case 'cloud': return <CloudPage />;
    case 'accounts': return <AccountsPage />;
    case 'plugins': return <PluginsPage />;
    case 'settings': return <SettingsPage />;
    case 'report': return <ReportPage />;
    case 'search': return <SearchPage q={r.q} />;
    case 'playlist': return <PlaylistPage playlist={r.playlist} />;
    case 'album': return <AlbumPage album={r.album} />;
    case 'artist': return <ArtistPage artist={r.artist} />;
    case 'songs': return <SongsPage title={r.title} songs={r.songs} cover={r.cover} />;
    case 'section': return <SectionPage title={r.title} kind={r.kind} items={r.items} />;
  }
}

function routeKey(r: Route) {
  switch (r.page) {
    case 'search': return `search:${r.q}`;
    case 'playlist': return `pl:${r.playlist.source}:${r.playlist.id}`;
    case 'album': return `al:${r.album.source}:${r.album.id}`;
    case 'artist': return `ar:${r.artist.source}:${r.artist.id}`;
    case 'songs': case 'section': return `${r.page}:${r.title}`;
    default: return r.page;
  }
}

export function App() {
  const ready = useApp((s) => s.ready);
  const stack = useApp((s) => s.stack);
  const theme = useApp((s) => s.settings.theme);
  const p = usePlatform();
  const main = useRef<HTMLElement>(null);
  const [dropping, setDropping] = useState(false);
  const r = stack[stack.length - 1];
  const key = `${p?.id ?? ''}/${routeKey(r)}`;

  useEffect(() => { void boot().then(initPlayer); }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [key]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
      if (e.key === 'Escape') {
        const s = app.get();
        if (s.queueOpen) app.set({ queueOpen: false });
        else if (s.nowPlaying) app.set({ nowPlaying: false });
        return;
      }
      if (typing || app.get().modal) return;
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      else if ((e.metaKey || e.ctrlKey) && e.key === '[') back();
    };
    const onMouse = (e: MouseEvent) => { if (e.button === 3) back(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mouseup', onMouse); };
  }, []);

  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropping(false);
    const f = e.dataTransfer.files[0];
    if (!f) return;
    const path = window.coda.pathFor(f);
    if (path.endsWith('.js')) void attempt(async () => { await api.custom.importPath(path); await refreshCustom(); go({ page: 'plugins' }); }, '已导入音源脚本');
    else void stagePlugin(api.plugins.stageFile(path));
  };

  if (!ready) return <div className="boot" />;
  return (
    <div className={`shell ${isMac ? 'is-mac' : ''}`} onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (!e.relatedTarget) setDropping(false); }} onDrop={drop}>
      <Sidebar />
      <div className="content">
        <header className="topbar drag">
          <IconBtn id="shell_topbar_back_btn" label="返回" disabled={stack.length < 2} onClick={back}><ChevronLeft size={20} /></IconBtn>
          <SearchBox />
        </header>
        <main ref={main} className="main"><div key={key} className="route"><Page r={r} /></div></main>
        <PlayerBar />
      </div>
      <QueueDrawer />
      <NowPlaying />
      <Modals />
      <ContextMenu />
      <Toasts />
      {dropping && <div className="drop-hint">松开以安装插件或导入音源脚本</div>}
    </div>
  );
}
