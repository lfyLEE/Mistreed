import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { coverAt } from '../shared/models';
import { ChevronDown, Heart, Languages, ListMusic, MessageSquare, Mic2, MoreHorizontal, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, ThumbsDown, Trash2, Volume1, Volume2, VolumeX, X } from 'lucide-react';
import { app, can, fmtTime, modal, openMenu, setSettings, toggleLike, useApp } from './store';
import { clearQueue, currentSong, dislikeCurrent, ensureLyrics, jump, livePosition, next, prev, removeFromQueue, seek, setVolume, toggle, toggleShuffle, cycleRepeat, useClock, usePlayer } from './player';
import { ArtistLinks, Cover, IconBtn, songMenu, Spinner } from './ui';
import { Comments } from './modals';
import { activeLineIndex, type LyricLine } from '../shared/lyrics';
import { artistNames, QUALITY_NAMES, songKey, type Song } from '../shared/types';

function Slider({ id, value, max, onChange, onCommit, label }: { id: string; value: number; max: number; onChange?: (v: number) => void; onCommit: (v: number) => void; label: string }) {
  const [drag, setDrag] = useState<number | null>(null);
  const v = drag ?? value;
  const pct = max ? Math.min(100, (v / max) * 100) : 0;
  return (
    <input type="range" className="slider" aria-label={label} data-testid={id} min={0} max={max || 1} step="any" value={v}
      style={{ '--pct': `${pct}%` } as any}
      onChange={(e) => { const n = +e.target.value; setDrag(n); onChange?.(n); }}
      onPointerUp={() => { if (drag !== null) { onCommit(drag); setDrag(null); } }}
      onKeyUp={() => { if (drag !== null) { onCommit(drag); setDrag(null); } }}
      onBlur={() => { if (drag !== null) { onCommit(drag); setDrag(null); } }} />
  );
}

function Progress({ id, times }: { id: string; times?: boolean }) {
  const pos = useClock((c) => c.pos);
  const dur = useClock((c) => c.dur);
  const [preview, setPreview] = useState<number | null>(null);
  return (
    <div className="progress-wrap">
      {times && <span className="time">{fmtTime(preview ?? pos)}</span>}
      <Slider id={`${id}_progress_slider`} label="播放进度" value={pos} max={dur} onChange={setPreview} onCommit={(v) => { setPreview(null); seek(v); }} />
      {times && <span className="time">{fmtTime(dur)}</span>}
    </div>
  );
}

function Controls({ id, big }: { id: string; big?: boolean }) {
  const playing = usePlayer((s) => s.playing);
  const loading = usePlayer((s) => s.loading);
  const repeat = usePlayer((s) => s.repeat);
  const shuffle = usePlayer((s) => s.shuffle);
  const feed = usePlayer((s) => s.feed);
  const n = big ? 26 : 19;
  return (
    <div className={`controls ${big ? 'big' : ''}`}>
      <IconBtn id={`${id}_shuffle_btn`} label="随机播放" active={shuffle} disabled={!!feed} onClick={toggleShuffle}><Shuffle size={big ? 19 : 16} /></IconBtn>
      <IconBtn id={`${id}_prev_btn`} label="上一首" onClick={prev}><SkipBack size={n} fill="currentColor" /></IconBtn>
      <IconBtn id={`${id}_toggle_btn`} label={playing ? '暂停' : '播放'} className="play-main" onClick={toggle}>
        {loading && playing ? <Spinner size={big ? 30 : 20} /> : playing ? <Pause size={big ? 34 : 22} fill="currentColor" /> : <Play size={big ? 34 : 22} fill="currentColor" />}
      </IconBtn>
      <IconBtn id={`${id}_next_btn`} label="下一首" onClick={() => next()}><SkipForward size={n} fill="currentColor" /></IconBtn>
      <IconBtn id={`${id}_repeat_btn`} label={{ all: '列表循环', one: '单曲循环', off: '顺序播放' }[repeat]} active={repeat !== 'off'} onClick={cycleRepeat}>{repeat === 'one' ? <Repeat1 size={big ? 19 : 16} /> : <Repeat size={big ? 19 : 16} />}</IconBtn>
    </div>
  );
}

function Volume({ id }: { id: string }) {
  const v = useApp((s) => s.settings.volume);
  const last = useRef(0.8);
  const Icon = v === 0 ? VolumeX : v < 0.5 ? Volume1 : Volume2;
  return (
    <div className="volume">
      <IconBtn id={`${id}_mute_btn`} label="静音" onClick={() => { if (v) { last.current = v; setVolume(0, true); } else setVolume(last.current || 0.8, true); }}><Icon size={17} /></IconBtn>
      <Slider id={`${id}_volume_slider`} label="音量" value={v} max={1} onChange={(x) => setVolume(x)} onCommit={(x) => setVolume(x, true)} />
    </div>
  );
}

function LikeBtn({ song, id, size = 17 }: { song: Song; id: string; size?: number }) {
  const liked = useApp((s) => s.liked.has(songKey(song)));
  return <IconBtn id={`${id}_like_btn`} label={liked ? '取消喜欢' : '喜欢'} active={liked} className="like" onClick={() => void toggleLike(song)}><Heart size={size} fill={liked ? 'currentColor' : 'none'} /></IconBtn>;
}

function QualityBadge({ id }: { id: string }) {
  const stream = usePlayer((s) => s.stream);
  const label = stream ? stream.title || (stream.quality && QUALITY_NAMES[stream.quality]) || '音源' : '音源';
  return <button className="quality" data-testid={`${id}_quality_btn`} title={stream ? `${stream.sourceName} · 点击切换音源` : '选择音源'} onClick={() => modal({ kind: 'source' })}>{label}</button>;
}

export function PlayerBar() {
  const song = usePlayer(currentSong);
  const queueOpen = useApp((s) => s.queueOpen);
  if (!song) return null;
  return (
    <div className="player-bar">
      <div className="pb-left">
        <button className="pb-cover" data-testid="player_bar_open_btn" aria-label="打开播放页" onClick={() => app.set({ nowPlaying: true })}><Cover src={song.coverUrl} size={48} /></button>
        <div className="song-main">
          <button className="song-title text-link" data-testid="player_bar_title_btn" onClick={() => app.set({ nowPlaying: true })}>{song.title}</button>
          <div className="song-sub"><ArtistLinks song={song} id="player_bar" /></div>
        </div>
        <LikeBtn song={song} id="player_bar" />
      </div>
      <div className="pb-center"><Controls id="player_bar" /><Progress id="player_bar" times /></div>
      <div className="pb-right">
        <QualityBadge id="player_bar" />
        <Volume id="player_bar" />
        <IconBtn id="player_bar_queue_btn" label="播放队列" active={queueOpen} onClick={() => app.set({ queueOpen: !queueOpen })}><ListMusic size={18} /></IconBtn>
      </div>
    </div>
  );
}

function QueueList({ id }: { id: string }) {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const context = usePlayer((s) => s.context);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector('.current')?.scrollIntoView({ block: 'center' }); }, []);
  return (
    <div className="queue">
      <div className="queue-head"><div><b>播放队列</b><small>{queue.length} 首{context ? ` · ${context}` : ''}</small></div>
        <IconBtn id={`${id}_clear_btn`} label="清空队列" onClick={clearQueue}><Trash2 size={16} /></IconBtn></div>
      <div className="queue-list" ref={ref}>
        {queue.map((s, i) => (
          <div key={`${songKey(s)}-${i}`} className={`queue-item ${i === index ? 'current' : ''}`} role="button" tabIndex={0} data-testid={`${id}_item_${i}_row`} onClick={() => jump(i)} onKeyDown={(e) => e.key === 'Enter' && jump(i)}>
            <Cover src={s.coverUrl} size={38} />
            <div className="song-main"><div className="song-title">{s.title}</div><div className="song-sub">{artistNames(s)}</div></div>
            <IconBtn id={`${id}_item_${i}_remove_btn`} label="移除" onClick={(e) => { e.stopPropagation(); removeFromQueue(i); }}><X size={14} /></IconBtn>
          </div>
        ))}
      </div>
    </div>
  );
}

export function QueueDrawer() {
  const open = useApp((s) => s.queueOpen && !s.nowPlaying);
  if (!open) return null;
  return (
    <>
      <div className="drawer-shade" onClick={() => app.set({ queueOpen: false })} />
      <aside className="drawer"><QueueList id="queue_drawer" /></aside>
    </>
  );
}

const Line = memo(function Line({ line, i, active, dist, trans, roma }: { line: LyricLine; i: number; active: boolean; dist: number; trans: boolean; roma: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active || !line.words || !ref.current) return;
    const spans = Array.from(ref.current.querySelectorAll<HTMLElement>('.w'));
    let raf = 0;
    const tick = () => {
      const t = livePosition();
      line.words!.forEach((w, k) => {
        const p = t <= w.start ? 0 : t >= w.end ? 1 : (t - w.start) / Math.max(1, w.end - w.start);
        spans[k]?.style.setProperty('--p', `${(p * 100).toFixed(1)}%`);
      });
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [active, line]);
  return (
    <div ref={ref} className={`lyric ${active ? 'active' : ''} ${line.flipped ? 'flip' : ''} ${line.words ? 'timed' : ''}`} style={{ '--d': Math.min(dist, 6) } as any}
      role="button" tabIndex={-1} data-testid={`now_playing_lyric_${i}_line`} onClick={() => seek(line.start)}>
      <div className="lyric-text">{line.words ? line.words.map((w, k) => <span key={k} className="w">{w.text}</span>) : line.text}</div>
      {line.background && <div className="lyric-bg">{line.background}</div>}
      {roma && line.romanization && <div className="lyric-sub">{line.romanization}</div>}
      {trans && line.translation && <div className="lyric-sub">{line.translation}</div>}
    </div>
  );
});

function LyricsView() {
  const lyrics = usePlayer((s) => s.lyrics);
  const loading = usePlayer((s) => s.lyricsLoading);
  const trans = useApp((s) => s.settings.showTranslation);
  const roma = useApp((s) => s.settings.showRomanization);
  const size = useApp((s) => s.settings.lyricFontSize);
  const lines = lyrics?.lines ?? [];
  const idx = useClock((c) => activeLineIndex(lines, c.pos + 150));
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState(false);
  const timer = useRef<any>(null);
  useEffect(() => { ensureLyrics(); }, []);
  useLayoutEffect(() => {
    const el = box.current, list = inner.current;
    if (!el || !list || manual) return;
    const target = list.children[Math.max(0, idx)] as HTMLElement | undefined;
    if (!target) return;
    el.scrollTo({ top: target.offsetTop - el.clientHeight * 0.32, behavior: 'smooth' });
  }, [idx, manual, lines, size, trans, roma]);
  if (loading) return <div className="lyrics-empty"><Spinner size={24} /></div>;
  if (!lines.length) return <div className="lyrics-empty">{lyrics?.instrumental ? '纯音乐，请欣赏' : '暂无歌词'}</div>;
  return (
    <div className={`lyrics ${manual ? 'manual' : ''}`} ref={box} style={{ fontSize: size }}
      onWheel={() => { setManual(true); clearTimeout(timer.current); timer.current = setTimeout(() => setManual(false), 3000); }}>
      <div ref={inner} className="lyrics-inner">
        {lines.map((l, i) => <Line key={i} line={l} i={i} active={i === idx} dist={Math.abs(i - idx)} trans={trans} roma={roma} />)}
        {lyrics?.origin && <div className="lyric-origin">歌词来自 {lyrics.origin}</div>}
      </div>
    </div>
  );
}

export function NowPlaying() {
  const open = useApp((s) => s.nowPlaying);
  const song = usePlayer(currentSong);
  const playing = usePlayer((s) => s.playing);
  const stream = usePlayer((s) => s.stream);
  const feed = usePlayer((s) => s.feed);
  const trans = useApp((s) => s.settings.showTranslation);
  const [pane, setPane] = useState<'lyrics' | 'comments' | 'queue'>('lyrics');
  useEffect(() => { if (open) setPane('lyrics'); }, [open]);
  if (!open || !song) return null;
  const hasComments = can(song.source, 'coda.comments@1', 'getComments');
  const p = pane === 'comments' && !hasComments ? 'lyrics' : pane;
  return (
    <div className="now-playing">
      <div className="np-bg">{song.coverUrl && <img src={coverAt(song.coverUrl, 150)} alt="" />}</div>
      <div className="np-top drag">
        <IconBtn id="now_playing_close_btn" label="收起" onClick={() => app.set({ nowPlaying: false })}><ChevronDown size={24} /></IconBtn>
        <div className="np-tabs">
          <IconBtn id="now_playing_lyrics_tab" label="歌词" active={p === 'lyrics'} onClick={() => setPane('lyrics')}><Mic2 size={18} /></IconBtn>
          {hasComments && <IconBtn id="now_playing_comments_tab" label="评论" active={p === 'comments'} onClick={() => setPane('comments')}><MessageSquare size={18} /></IconBtn>}
          <IconBtn id="now_playing_queue_tab" label="播放队列" active={p === 'queue'} onClick={() => setPane('queue')}><ListMusic size={18} /></IconBtn>
        </div>
      </div>
      <div className="np-body">
        <div className="np-left">
          <Cover src={song.coverUrl} className={`np-cover ${playing ? 'playing' : ''}`} />
          <div className="np-meta">
            <div className="song-main"><h2>{song.title}</h2><div className="song-sub"><ArtistLinks song={song} id="now_playing" />{song.album && ` — ${song.album}`}</div></div>
            {feed?.kind === 'fm' && can(song.source, 'recommendations@1', 'dislikeSong') && <IconBtn id="now_playing_dislike_btn" label="不喜欢" onClick={() => void dislikeCurrent()}><ThumbsDown size={18} /></IconBtn>}
            <LikeBtn song={song} id="now_playing" size={20} />
            <IconBtn id="now_playing_menu_btn" label="更多" onClick={(e) => openMenu(e, songMenu(song))}><MoreHorizontal size={20} /></IconBtn>
          </div>
          <Progress id="now_playing" times />
          <Controls id="now_playing" big />
          <div className="np-foot">
            <QualityBadge id="now_playing" />
            <span className="np-source">{stream?.sourceName}</span>
            <IconBtn id="now_playing_translation_btn" label="翻译" active={trans} onClick={() => void setSettings({ showTranslation: !trans })}><Languages size={17} /></IconBtn>
            <Volume id="now_playing" />
          </div>
        </div>
        <div className="np-right">
          {p === 'lyrics' && <LyricsView key={songKey(song)} />}
          {p === 'comments' && <div className="np-pane"><Comments key={songKey(song)} song={song} id="now_playing_comments" /></div>}
          {p === 'queue' && <div className="np-pane"><QueueList id="now_playing_queue" /></div>}
        </div>
      </div>
    </div>
  );
}
