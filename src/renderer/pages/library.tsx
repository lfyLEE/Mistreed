import { useState } from 'react';
import { BarChart3, Cloud, Download, FolderOpen, Heart, Pause, Play, RotateCcw, Trash2, Upload, Clock, Library } from 'lucide-react';
import { api } from '../api';
import { attempt, can, capValue, confirmBox, fmtBytes, fmtCount, fmtDuration, useApp, useLoad } from '../store';
import { playList } from '../player';
import { Btn, Cards, Cover, Empty, IconBtn, LoadState, removeItem, Section, SongList, Spinner, Tabs } from '../ui';
import { FilterableSongs, Hero, LoginHint, NeedPlatform, PageHead, useScope } from './browse';
import { artistNames, QUALITY_NAMES, songKey, type Song } from '../../shared/types';

export function LikedPage() {
  const { p, acc, key } = useScope();
  const local = useApp((s) => s.localFavs);
  const liked = useApp((s) => s.liked);
  const st = useLoad(acc ? `liked:${key}` : null, () => api.catalog.liked(p!.id), false);
  const remote = st.data ?? [];
  const seen = new Set(remote.map(songKey));
  const songs = [...remote, ...local.filter((s) => !seen.has(songKey(s)))].filter((s) => liked.has(songKey(s)) || !acc);
  return (
    <div className="page">
      <Hero id="liked_hero" cover={songs[0]?.coverUrl} icon={<Heart size={56} />} kicker="我的" title="我喜欢的音乐" meta={`${songs.length} 首`} songs={songs} />
      {acc && st.loading && !st.data ? <LoadState id="liked" state={st}>{null}</LoadState>
        : songs.length ? <FilterableSongs songs={songs} id="liked_list" context="我喜欢的音乐" />
        : p && !acc && can(p.id, 'auth@1') ? <LoginHint p={p} what="平台上的喜欢" /> : <Empty title="还没有喜欢的歌曲" text="点击歌曲旁的爱心即可收藏" />}
    </div>
  );
}

export function RecentPage() {
  const { p, acc, key } = useScope();
  const [tab, setTab] = useState<'local' | 'remote'>('local');
  const hasRemote = !!acc && can(p?.id, 'library@1', 'getRecentSongs');
  const t = hasRemote ? tab : 'local';
  const st = useLoad(t === 'local' ? 'recent:local' : `recent:${key}`, () => (t === 'local' ? api.history.recent() : api.catalog.recent(p!.id)), false);
  return (
    <div className="page">
      <PageHead title="最近播放">
        {!!st.data?.length && <Btn id="recent_header_play_btn" kind="primary" icon={<Play size={15} fill="currentColor" />} onClick={() => playList(st.data!, 0, '最近播放')}>播放全部</Btn>}
        {t === 'local' && !!st.data?.length && <Btn id="recent_header_clear_btn" kind="soft" onClick={() => confirmBox('清空本机播放记录？', async () => { await api.history.clear(); st.reload(); }, '听歌报告也会一并清空', '清空')}>清空</Btn>}
      </PageHead>
      {hasRemote && <Tabs id="recent_tab" value={t} items={[{ value: 'local', label: '本机' }, { value: 'remote', label: p!.name }]} onChange={setTab} />}
      <LoadState id="recent" state={st}>{st.data?.length ? <SongList songs={st.data} id="recent_list" context="最近播放" /> : <Empty title="还没有播放记录" icon={<Clock size={30} />} />}</LoadState>
    </div>
  );
}

export function CollectionsPage() {
  const { p, acc, key } = useScope();
  const [tab, setTab] = useState<'albums' | 'artists'>('albums');
  const st = useLoad(acc ? `collections:${key}` : null, () => api.catalog.collections(p!.id), false);
  if (!p) return <NeedPlatform />;
  if (!acc) return <LoginHint p={p} what="收藏" />;
  const items = st.data?.[tab] ?? [];
  return (
    <div className="page">
      <PageHead title="我的收藏" />
      <Tabs id="collections_tab" value={tab} items={[{ value: 'albums', label: '专辑' }, { value: 'artists', label: '歌手' }]} onChange={setTab} />
      <LoadState id="collections" state={st}>{items.length ? <Cards grid kind={tab} items={items} id="collections_list" /> : <Empty title="暂无收藏" icon={<Library size={30} />} />}</LoadState>
    </div>
  );
}

export function DownloadsPage() {
  const all = useApp((s) => s.downloads);
  const dir = useApp((s) => s.settings.downloadDir);
  const done = all.filter((d) => d.status === 'done');
  const tasks = all.filter((d) => d.status !== 'done');
  const songs = done.map((d) => d.song);
  return (
    <div className="page">
      <PageHead title="下载" sub={`${done.length} 首 · ${fmtBytes(done.reduce((n, d) => n + d.total, 0))} · ${dir}`}>
        {done.length > 0 && <Btn id="downloads_header_play_btn" kind="primary" icon={<Play size={15} fill="currentColor" />} onClick={() => playList(songs, 0, '下载')}>播放全部</Btn>}
      </PageHead>
      {tasks.length > 0 && (
        <Section title={`下载任务（${tasks.length}）`} id="downloads_tasks">
          <div className="task-list">
            {tasks.map((d, i) => (
              <div key={d.key} className="task">
                <Cover src={d.song.coverUrl} size={40} />
                <div className="task-main">
                  <div className="song-title">{d.song.title}<span className="muted"> - {artistNames(d.song)}</span></div>
                  <div className="progress"><i style={{ width: `${d.total ? (d.received / d.total) * 100 : 0}%` }} /></div>
                  <small className={d.status === 'failed' ? 'error' : 'muted'}>
                    {d.status === 'failed' ? d.error : d.status === 'paused' ? '已暂停' : d.status === 'queued' ? '等待中' : d.total ? `${fmtBytes(d.received)} / ${fmtBytes(d.total)}` : '正在获取音源…'}
                  </small>
                </div>
                {d.status === 'downloading' || d.status === 'queued'
                  ? <IconBtn id={`downloads_task_${i}_pause_btn`} label="暂停" onClick={() => void api.downloads.pause(d.key)}><Pause size={16} /></IconBtn>
                  : <IconBtn id={`downloads_task_${i}_resume_btn`} label="继续" onClick={() => void api.downloads.resume(d.key)}>{d.status === 'failed' ? <RotateCcw size={16} /> : <Play size={16} />}</IconBtn>}
                <IconBtn id={`downloads_task_${i}_remove_btn`} label="移除" onClick={() => void api.downloads.remove(d.key)}><Trash2 size={16} /></IconBtn>
              </div>
            ))}
          </div>
        </Section>
      )}
      {done.length > 0 && <SongList songs={songs} id="downloads_list" context="下载" badge={(i) => `${QUALITY_NAMES[done[i].quality] ?? ''} ${done[i].ext?.toUpperCase() ?? ''}`}
        extra={(s: Song) => {
          const d = done.find((x) => x.key === songKey(s))!;
          return [{ id: 'reveal', label: '在文件夹中显示', icon: FolderOpen, run: () => void api.app.showFile(d.file!) }, removeItem('删除下载', () => confirmBox(`删除「${s.title}」的下载文件？`, () => api.downloads.remove(d.key), undefined, '删除'))];
        }} />}
      {!all.length && <Empty title="还没有下载" text="在歌曲菜单或歌单页点击下载，离线也能听" icon={<Download size={30} />} />}
    </div>
  );
}

export function CloudPage() {
  const { p, acc, key } = useScope();
  const st = useLoad(acc ? `cloud:${key}` : null, () => api.catalog.cloud(p!.id), false);
  const [busy, setBusy] = useState(false);
  if (!p) return <NeedPlatform />;
  if (!acc) return <LoginHint p={p} what="音乐云盘" />;
  const entries = (st.data?.entries ?? []).filter((e) => e.song);
  const songs = entries.map((e) => e.song!);
  const upload = async () => {
    setBusy(true);
    const n = await attempt(() => api.cloud.upload(p.id));
    setBusy(false);
    if (n) st.reload();
  };
  return (
    <div className="page">
      <PageHead title="音乐云盘" sub={st.data?.maxSize ? `已用 ${fmtBytes(st.data.size)} / ${fmtBytes(st.data.maxSize)}` : undefined}>
        {can(p.id, 'coda.cloud@1', 'uploadCloudFile') && <Btn id="cloud_header_upload_btn" kind="soft" disabled={busy} icon={busy ? <Spinner size={15} /> : <Upload size={15} />} onClick={upload}>上传</Btn>}
      </PageHead>
      <LoadState id="cloud" state={st}>
        {songs.length ? <SongList songs={songs} id="cloud_list" context="音乐云盘" badge={(i) => (entries[i].fileSize ? fmtBytes(entries[i].fileSize) : '')}
          extra={can(p.id, 'coda.cloud@1', 'deleteCloudTrack') ? (s: Song) => [removeItem('从云盘删除', () => confirmBox(`从云盘删除「${s.title}」？`, async () => { await api.catalog.deleteCloud(s, entries.find((e) => e.song === s)?.cloudId); st.reload(); }, undefined, '删除'))] : undefined} />
          : <Empty title="云盘是空的" icon={<Cloud size={30} />} />}
      </LoadState>
    </div>
  );
}

export function ReportPage() {
  const { p, acc, key } = useScope();
  const [days, setDays] = useState(7);
  const st = useLoad(`report:${days}`, () => api.history.report(days), false);
  const hasRank = !!acc && (can(p?.id, 'coda.stats@1', 'getPlayRanking') || can(p?.id, 'coda.stats@1', 'getListeningRank'));
  const periods: { title: string; value: number }[] = (p && capValue(p.id, 'coda.stats@1', 'periods')) || [{ title: '最近一周', value: 1 }, { title: '全部时间', value: 0 }];
  const [period, setPeriod] = useState<number>();
  const pv = period ?? periods[0]?.value ?? 1;
  const rank = useLoad(hasRank ? `rank:${key}:${pv}` : null, () => api.catalog.ranking(p!.id, pv));
  const r = st.data;
  const maxDay = Math.max(1, ...(r?.days.map((d) => d.ms) ?? [1]));
  const maxHour = Math.max(1, ...(r?.hours ?? [1]));
  return (
    <div className="page">
      <PageHead title="听歌报告" sub="根据本机播放记录统计" />
      <Tabs id="report_range" value={days} items={[{ value: 7, label: '近 7 天' }, { value: 30, label: '近 30 天' }, { value: 365, label: '近一年' }, { value: 0, label: '全部' }]} onChange={setDays} />
      <LoadState id="report" state={st}>
        {r && (r.plays ? <>
          <div className="stats">
            <div><b>{fmtDuration(r.totalMs)}</b><span>收听时长</span></div>
            <div><b>{r.plays}</b><span>播放次数</span></div>
            <div><b>{r.songs}</b><span>歌曲</span></div>
            <div><b>{r.artists}</b><span>歌手</span></div>
          </div>
          <div className="report-cols">
            <div className="panel"><h3>每日收听</h3>
              <div className="bars">{r.days.slice(-31).map((d) => <div key={d.day} title={`${d.day} ${fmtDuration(d.ms)}`}><i style={{ height: `${(d.ms / maxDay) * 100}%` }} /></div>)}</div>
            </div>
            <div className="panel"><h3>收听时段</h3>
              <div className="bars">{r.hours.map((h, i) => <div key={i} title={`${i}:00 ${fmtDuration(h)}`}><i style={{ height: `${(h / maxHour) * 100}%` }} /></div>)}</div>
              <div className="axis"><span>0时</span><span>6时</span><span>12时</span><span>18时</span><span>23时</span></div>
            </div>
          </div>
          <Section title="最常听的歌曲" id="report_songs"><SongList songs={r.topSongs.map((x) => x.song)} id="report_songs" context="最常听" badge={(i) => `${r.topSongs[i].plays} 次`} /></Section>
          <div className="report-cols">
            <div className="panel"><h3>最常听的歌手</h3>{r.topArtists.map((a, i) => <div key={a.name} className="rank-row"><b>{i + 1}</b><Cover src={a.coverUrl} size={36} round /><span>{a.name}</span><small>{fmtDuration(a.ms)}</small></div>)}</div>
            <div className="panel"><h3>最常听的专辑</h3>{r.topAlbums.map((a, i) => <div key={a.name} className="rank-row"><b>{i + 1}</b><Cover src={a.coverUrl} size={36} /><span>{a.name}</span><small>{fmtDuration(a.ms)}</small></div>)}</div>
          </div>
        </> : <Empty title="这段时间还没有收听记录" icon={<BarChart3 size={30} />} />)}
      </LoadState>
      {hasRank && (
        <Section title={`${p!.name}听歌排行`} id="report_rank">
          <Tabs id="report_rank_period" value={pv} items={periods.map((x) => ({ value: x.value, label: x.title }))} onChange={setPeriod} />
          <LoadState id="report_rank" state={rank}>{rank.data && <SongList songs={rank.data.map((x) => x.song)} id="report_rank" context="听歌排行" badge={(i) => (rank.data![i].playCount ? `${fmtCount(rank.data![i].playCount)} 次` : '')} />}</LoadState>
        </Section>
      )}
    </div>
  );
}
