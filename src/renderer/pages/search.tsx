import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Check, ChevronDown, Play, RefreshCw } from 'lucide-react';
import { api } from '../api';
import { accountOf, app, browsable, currentPlatform, loadOtherLikes, openMenu, platformOf, tid, useApp, usePlatform } from '../store';
import { playList } from '../player';
import { Btn, Cards, Empty, Loading, MoreBtn, SongList, Spinner, Tabs } from '../ui';
import { NeedPlatform, PageHead } from './browse';
import { SEARCH_MEMBERS, SearchFeed, type SearchKind, type SearchResult } from '../../shared/aggregate';
import type { PlatformInfo, Song } from '../../shared/types';

const KINDS: { value: SearchKind; label: string }[] = [
  { value: 'songs', label: '单曲' }, { value: 'albums', label: '专辑' }, { value: 'artists', label: '歌手' }, { value: 'playlists', label: '歌单' },
];
const supports = (p: PlatformInfo, k: SearchKind) => !!p.caps['search@1']?.members.includes(SEARCH_MEMBERS[k]);
const nameOf = (id: string) => { const p = platformOf(id); return p ? p.shortName || p.name : id; };

export function searchable(s = app.get()) {
  const cur = currentPlatform(s);
  const list = browsable(s).filter((p) => KINDS.some((k) => supports(p, k.value)));
  return list.sort((a, b) => Number(b.id === cur?.id) - Number(a.id === cur?.id));
}

// Kept across navigation so returning from a detail page restores the same view.
let view = { q: '', kind: 'songs' as SearchKind, scope: '' };
const feeds = new Map<string, SearchFeed>();

function feedFor(q: string, kind: SearchKind, sources: string[], key: string) {
  let feed = feeds.get(key);
  if (feed) return feed;
  const prefers = (x: any) => {
    if (kind !== 'songs') return !!x.coverUrl;
    const song = x as Song;
    return song.fee !== 1 || !!accountOf(song.source)?.membership;
  };
  feed = new SearchFeed(kind, sources, (source, offset, limit) => api.catalog.search(source, kind, q, offset, limit), { prefers });
  feeds.set(key, feed);
  if (feeds.size > 24) feeds.delete(feeds.keys().next().value!);
  return feed;
}

function SourceTag({ r, id, onPick }: { r: SearchResult; id: string; onPick: (source: string) => void }) {
  const p = platformOf(r.item.source);
  const label = <><i style={{ background: p?.color ?? 'var(--muted)' }} /><span>{nameOf(r.item.source)}</span>{r.versions.length > 1 && <em>+{r.versions.length - 1}</em>}</>;
  if (r.versions.length < 2) return <span className="source-tag" title={p?.name}>{label}</span>;
  return (
    <button type="button" className="source-tag multi" data-testid={`${id}_source_btn`} title={r.versions.map((v) => nameOf(v.source)).join('、')}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => openMenu(e, r.versions.map((v) => ({ id: `source_${tid(v.source)}`, label: platformOf(v.source)?.name ?? v.source, icon: v.source === r.item.source ? Check : undefined, run: () => onPick(v.source) })))}>
      {label}<ChevronDown size={11} />
    </button>
  );
}

function Results({ feed, kind, q, merged }: { feed: SearchFeed; kind: SearchKind; q: string; merged: boolean }) {
  const st = useSyncExternalStore(feed.subscribe, feed.snapshot);
  useEffect(() => { feed.start(); }, [feed]);
  const items = useMemo(() => st.results.map((r) => r.item), [st.results]);
  const tag = merged ? (i: number) => {
    const el = <SourceTag r={st.results[i]} id={`search_results_${kind === 'songs' ? 'song_' : ''}${i}`} onPick={(s) => feed.pick(i, s)} />;
    return kind === 'songs' ? <span className="source-slot">{el}</span> : el;
  } : undefined;
  if (!items.length && (st.loading || st.pending.length)) return <Loading />;
  if (!items.length && st.failed.length && !st.hasMore) {
    return <Empty title="加载失败" text={st.failed[0].error}><Btn id="search_retry_btn" kind="soft" icon={<RefreshCw size={15} />} onClick={() => void feed.retry()}>重试</Btn></Empty>;
  }
  return (
    <>
      {st.failed.length > 0 && (
        <div className="search-note">
          <span>{st.failed.map((f) => nameOf(f.source)).join('、')} 搜索失败</span>
          <button className="text-link" data-testid="search_failed_retry_btn" disabled={st.loading} onClick={() => void feed.retry()}>重试</button>
        </div>
      )}
      {items.length ? (kind === 'songs'
        ? <SongList songs={items} id="search_results" context={`搜索：${q}`} tag={tag} />
        : <Cards grid kind={kind} items={items} id="search_results" tag={tag} />)
        : <Empty title="没有找到相关结果" text="换个关键词试试" />}
      {st.pending.length > 0 && !st.loading && <div className="search-note center"><Spinner size={13} /><span>正在搜索 {st.pending.map(nameOf).join('、')}…</span></div>}
      {(st.hasMore || (st.loading && items.length > 0)) && <MoreBtn id="search_results" loading={st.loading} onClick={() => void feed.next()} />}
    </>
  );
}

const idle = () => () => {};
const none = () => null;

export function SearchPage({ q }: { q: string }) {
  const p = usePlatform();
  const platforms = useApp((s) => s.platforms);
  const accounts = useApp((s) => s.accounts);
  const all = useMemo(() => searchable(), [platforms, p]);
  const [kind, setKind] = useState<SearchKind>(view.q === q ? view.kind : 'songs');
  const [scope, setScope] = useState(view.q === q ? view.scope : '');
  useEffect(() => { view = { q, kind, scope }; }, [q, kind, scope]);

  const chosen = all.find((x) => x.id === scope);
  const pool = chosen ? [chosen] : all;
  const kinds = KINDS.filter((k) => pool.some((x) => supports(x, k.value)));
  const k: SearchKind | undefined = kinds.some((x) => x.value === kind) ? kind : kinds[0]?.value;
  const sources = k ? pool.filter((x) => supports(x, k)).map((x) => x.id) : [];
  const key = `${q}\n${k}\n${sources.map((s) => `${s}@${accountOf(s)?.id ?? ''}`).join(',')}`;
  const feed = useMemo(() => (k ? feedFor(q, k, sources, key) : null), [key]);
  const st = useSyncExternalStore(feed?.subscribe ?? idle, feed?.snapshot ?? none);
  useEffect(() => { if (k === 'songs') loadOtherLikes(sources); }, [key, accounts]);

  if (!p) return <NeedPlatform />;
  if (!k || !feed || !st) return <Empty title="这个平台不支持搜索" />;
  const merged = sources.length > 1;
  const sub = merged ? `来自 ${sources.length} 个平台${st.total ? ` · 共 ${st.total} 个结果` : ''}` : st.total ? `共 ${st.total} 个结果` : '搜索结果';
  return (
    <div className="page">
      <PageHead title={`“${q}”`} sub={sub}>
        {k === 'songs' && st.results.length > 0 && <Btn id="search_header_play_all_btn" kind="primary" icon={<Play size={15} fill="currentColor" />} onClick={() => playList(st.results.map((r) => r.item), 0, `搜索：${q}`)}>播放全部</Btn>}
      </PageHead>
      <div className="search-filters">
        <Tabs id="search_kind" value={k} items={kinds} onChange={setKind} />
        {all.length > 1 && (
          <div className="chips wrap search-scopes">
            <button className={`chip ${!chosen ? 'on' : ''}`} data-testid="search_scope_all_btn" onClick={() => setScope('')}>全部平台</button>
            {all.map((x) => <button key={x.id} className={`chip ${chosen?.id === x.id ? 'on' : ''}`} data-testid={`search_scope_${tid(x.id)}_btn`} onClick={() => setScope(x.id)}><i style={{ background: x.color }} />{x.shortName || x.name}</button>)}
          </div>
        )}
      </div>
      <Results key={key} feed={feed} kind={k} q={q} merged={merged} />
    </div>
  );
}
