import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Plus, RefreshCw, ThumbsUp, Trash2, User, CornerDownRight } from 'lucide-react';
import { api, errText, type LogLine } from './api';
import { accountOf, app, attempt, can, capValue, fmtCount, modal, platformOf, refreshAccounts, refreshLibrary, refreshPlugins, toast, useApp, useLoad, type Modal } from './store';
import { currentSong, switchSource, usePlayer } from './player';
import { Btn, Cover, Dialog, Empty, LoadState, MoreBtn, Spinner, Tabs } from './ui';
import { PERMISSION_NAMES } from './pages/manage';
import type { Comment, Playlist, Song, StagedInfo } from '../shared/types';

function LoginDialog({ source }: { source: string }) {
  const p = platformOf(source);
  const channels: any[] = capValue(source, 'auth@1', 'qrChannels') ?? [];
  const methods = [
    can(source, 'auth@1', 'createQr') && { value: 'qr', label: '扫码' },
    can(source, 'auth@1', 'sendSmsCode') && can(source, 'auth@1', 'smsLogin') && { value: 'sms', label: '手机号' },
    can(source, 'auth@1', 'webLogin') && { value: 'web', label: '网页' },
  ].filter(Boolean) as { value: string; label: string }[];
  const [method, setMethod] = useState(methods[0]?.value ?? '');
  const [channel, setChannel] = useState<string | undefined>(channels[0]?.id);
  const [qr, setQr] = useState<{ key: string; image: string; prompt: string } | null>(null);
  const [status, setStatus] = useState('');
  const [round, setRound] = useState(0);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef<string | undefined>(undefined);
  const done = async () => { await refreshAccounts(); toast('登录成功'); modal(null); };

  useEffect(() => { void api.accounts.begin(source); return () => { void api.accounts.end(source, keyRef.current); }; }, [source]);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);
  useEffect(() => {
    if (method !== 'qr') return;
    let stop = false;
    let timer: any;
    setQr(null); setStatus('');
    (async () => {
      try {
        const r = await api.accounts.createQr(source, channel);
        if (stop) return;
        keyRef.current = r.key;
        setQr(r); setStatus('waiting');
        const poll = async () => {
          if (stop) return;
          try {
            const c = await api.accounts.checkQr(source, r.key);
            if (stop) return;
            setStatus(c.status === 'error' ? c.message || 'error' : c.status);
            if (c.status === 'confirmed') { keyRef.current = undefined; return void done(); }
            if (c.status === 'expired' || c.status === 'error') return;
          } catch (e) { if (!stop) setStatus(errText(e)); return; }
          timer = setTimeout(poll, 1800);
        };
        timer = setTimeout(poll, 1500);
      } catch (e) { if (!stop) setStatus(errText(e)); }
    })();
    return () => { stop = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, channel, round, source]);

  const run = async (fn: () => Promise<any>) => { setBusy(true); await attempt(fn); setBusy(false); };
  const ch = channels.find((c) => c.id === channel);
  const bad = status && !['waiting', 'scanned', 'confirmed'].includes(status);
  return (
    <Dialog id="login" title={`登录${p?.name ?? ''}`}>
      {methods.length > 1 && <Tabs id="login_method" value={method} items={methods} onChange={setMethod} />}
      {!methods.length && <Empty title="该平台没有提供登录方式" />}
      {method === 'qr' && (
        <div className="qr-box">
          {channels.length > 1 && <Tabs id="login_channel" value={channel!} items={channels.map((c) => ({ value: c.id, label: c.name }))} onChange={setChannel} />}
          <div className={`qr ${status === 'scanned' || bad ? 'dim' : ''}`}>
            {qr ? <img src={qr.image} alt="登录二维码" /> : !bad && <Spinner size={26} />}
            {status === 'scanned' && <div className="qr-over"><Check size={28} />已扫码</div>}
            {bad && <button className="qr-over" data-testid="login_qr_refresh_btn" onClick={() => setRound(round + 1)}><RefreshCw size={24} />{status === 'expired' ? '二维码已过期' : status}<small>点击刷新</small></button>}
          </div>
          <p>{status === 'scanned' ? '请在手机上确认登录' : qr?.prompt || ch?.prompt || '使用手机 App 扫码登录'}</p>
          {ch?.singleDeviceHint && <small className="muted">{ch.singleDeviceHint}</small>}
        </div>
      )}
      {method === 'sms' && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.accounts.smsLogin(source, phone, code); await done(); }); }}>
          <input className="input" data-testid="login_sms_phone_input" placeholder="手机号" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} />
          <div className="row">
            <input className="input grow" data-testid="login_sms_code_input" placeholder="验证码" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            <Btn id="login_sms_send_btn" kind="soft" disabled={!phone || wait > 0 || busy} onClick={() => void run(async () => { setWait(await api.accounts.sendSms(source, phone)); toast('验证码已发送'); })}>{wait > 0 ? `${wait}s` : '获取验证码'}</Btn>
          </div>
          <button type="submit" className="btn btn-primary" data-testid="login_sms_submit_btn" disabled={!phone || !code || busy}>{busy ? <Spinner size={15} /> : '登录'}</button>
        </form>
      )}
      {method === 'web' && (
        <div className="form center">
          <p className="muted">将打开{p?.name}的登录页面</p>
          <Btn id="login_web_open_btn" kind="primary" disabled={busy} onClick={() => void run(async () => { await api.accounts.webLogin(source); await done(); })}>{busy ? <Spinner size={15} /> : '打开登录页'}</Btn>
        </div>
      )}
    </Dialog>
  );
}

function InstallDialog({ staged }: { staged: StagedInfo }) {
  const [busy, setBusy] = useState(false);
  const cancel = () => { void api.plugins.discard(staged.token); modal(null); };
  const install = async () => {
    setBusy(true);
    const id = await attempt(() => api.plugins.install(staged.token));
    await refreshPlugins();
    modal(null);
    if (id) {
      const pl = app.get().plugins.find((x) => x.id === id);
      toast(pl?.status === 'failed' ? `插件启动失败：${pl.error}` : `已安装 ${staged.name}`);
    }
  };
  return (
    <Dialog id="install" title={staged.replacing ? `更新插件（${staged.replacing} → ${staged.version}）` : '安装插件'} onClose={cancel}
      footer={<><Btn id="install_cancel_btn" kind="ghost" onClick={cancel}>取消</Btn><Btn id="install_confirm_btn" kind="primary" disabled={busy} onClick={install}>{busy ? <Spinner size={15} /> : '信任并安装'}</Btn></>}>
      <h3>{staged.name} <span className="muted">v{staged.version}</span></h3>
      <p className="muted">{[staged.author, staged.id, staged.signed ? '已签名' : '未签名'].filter(Boolean).join(' · ')}</p>
      {staged.description && <p>{staged.description}</p>}
      <div className="kv"><b>提供</b><span>{staged.sources.map((s) => s.name).join('、')}</span></div>
      <div className="kv"><b>权限</b><span>{staged.permissions.map((x) => PERMISSION_NAMES[x] ?? x).join('、') || '无'}</span></div>
      {staged.hosts.length > 0 && <div className="kv"><b>访问域名</b><span className="mono">{staged.hosts.join(', ')}</span></div>}
      {staged.sources.filter((s) => s.notice).map((s) => <p key={s.id} className="notice">{s.notice}</p>)}
      <p className="notice">插件由第三方提供，可以读取你在该平台的登录信息。请确认来源可信。</p>
    </Dialog>
  );
}

function AddToDialog({ songs }: { songs: Song[] }) {
  const src = songs[0].source;
  const acc = useApp((s) => accountOf(src, s));
  const st = useLoad(acc ? `addto:${src}:${acc.id}` : null, () => api.catalog.library(src), false);
  const [name, setName] = useState('');
  const add = (p: Playlist) => attempt(async () => { await api.catalog.updateTracks(p, songs, true); modal(null); void refreshLibrary(true); }, `已添加到「${p.title}」`);
  const create = () => name.trim() && attempt(async () => { const p = await api.catalog.createPlaylist(src, name.trim()); await add(p); });
  return (
    <Dialog id="add_to" title="添加到歌单">
      {!acc ? <Empty title="请先登录"><Btn id="add_to_login_btn" kind="primary" onClick={() => modal({ kind: 'login', source: src })}>登录</Btn></Empty> : <>
        {can(src, 'mutations@1', 'createPlaylist') && <form className="row" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <input className="input grow" data-testid="add_to_new_name_input" placeholder="新建歌单名称" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn btn-soft" data-testid="add_to_create_btn" disabled={!name.trim()}><Plus size={15} />新建</button>
        </form>}
        <LoadState id="add_to" state={st}>
          <div className="pick-list">{st.data?.filter((p) => p.isOwned && !p.isLiked).map((p, i) => (
            <button key={p.id} className="pick" data-testid={`add_to_playlist_${i}_btn`} onClick={() => void add(p)}><Cover src={p.coverUrl} size={40} /><span className="grow">{p.title}</span><small className="muted">{p.trackCount} 首</small></button>
          ))}</div>
        </LoadState>
      </>}
    </Dialog>
  );
}

const when = (t: number) => { if (!t) return ''; const d = new Date(t < 1e11 ? t * 1000 : t); return d.toLocaleDateString('zh-CN'); };

export function Comments({ song, id }: { song: Song; id: string }) {
  const [sort, setSort] = useState<'hot' | 'latest'>('hot');
  const acc = useApp((s) => accountOf(song.source, s));
  const needs = capValue(song.source, 'coda.comments@1', 'needsLogin') && !acc;
  const st = useLoad(needs ? null : `comments:${song.source}:${song.id}:${sort}:${acc?.id ?? ''}`, () => api.catalog.comments(song, sort, 0, 0));
  const [text, setText] = useState('');
  const [reply, setReply] = useState<Comment | null>(null);
  const [more, setMore] = useState(false);
  if (needs) return <Empty title="登录后查看评论"><Btn id={`${id}_login_btn`} kind="primary" onClick={() => modal({ kind: 'login', source: song.source })}>登录</Btn></Empty>;
  const d = st.data;
  const patch = (cid: string, f: (c: Comment) => Comment) => st.mutate((x) => ({ ...x, comments: x.comments.map((c) => (c.id === cid ? f(c) : c)), hot: x.hot.map((c) => (c.id === cid ? f(c) : c)) }));
  const like = (c: Comment) => attempt(async () => { await api.catalog.likeComment(song, c.id, !c.liked); patch(c.id, (x) => ({ ...x, liked: !c.liked, likedCount: x.likedCount + (c.liked ? -1 : 1) })); });
  const post = () => text.trim() && attempt(async () => { await api.catalog.postComment(song, text.trim(), reply?.id ?? null); setText(''); setReply(null); st.reload(); }, '评论已发布');
  const loadMore = async () => {
    setMore(true);
    const off = d!.comments.length;
    const r = await attempt(() => api.catalog.comments(song, sort, off, off >= 5000 ? d!.comments[off - 1]?.time ?? 0 : 0));
    if (r) st.mutate((x) => { const seen = new Set(x.comments.map((c) => c.id)); const add = r.comments.filter((c) => !seen.has(c.id)); return { ...x, comments: [...x.comments, ...add], hasMore: r.hasMore && add.length > 0 }; });
    setMore(false);
  };
  const canPost = !!acc && can(song.source, 'coda.comments@1', 'postComment');
  const item = (c: Comment, k: string) => (
    <div key={k} className="comment">
      <Cover src={c.user.avatarUrl} size={34} round icon={<User size={15} />} />
      <div className="grow">
        <div className="comment-head"><b>{c.user.nickname}</b><small>{when(c.time)}</small></div>
        <p>{c.content}</p>
        {c.replyTo && <blockquote>@{c.replyTo.nickname}：{c.replyTo.content}</blockquote>}
        <div className="comment-actions">
          {can(song.source, 'coda.comments@1', 'likeComment') && acc
            ? <button className={`text-btn ${c.liked ? 'on' : ''}`} data-testid={`${id}_${k}_like_btn`} onClick={() => void like(c)}><ThumbsUp size={13} fill={c.liked ? 'currentColor' : 'none'} />{fmtCount(c.likedCount) || '赞'}</button>
            : <span className="text-btn"><ThumbsUp size={13} />{fmtCount(c.likedCount) || 0}</span>}
          {canPost && <button className="text-btn" data-testid={`${id}_${k}_reply_btn`} onClick={() => setReply(c)}><CornerDownRight size={13} />回复</button>}
          {acc && c.user.id === acc.userID && can(song.source, 'coda.comments@1', 'deleteComment') && <button className="text-btn" data-testid={`${id}_${k}_delete_btn`} onClick={() => void attempt(async () => { await api.catalog.deleteComment(song, c.id); st.reload(); }, '已删除')}><Trash2 size={13} />删除</button>}
        </div>
      </div>
    </div>
  );
  return (
    <div className="comments">
      <div className="row between"><Tabs id={`${id}_sort`} value={sort} items={[{ value: 'hot', label: '热门' }, { value: 'latest', label: '最新' }]} onChange={setSort} />{d && <small className="muted">{fmtCount(d.total)} 条评论</small>}</div>
      {canPost && <form className="row comment-form" onSubmit={(e) => { e.preventDefault(); void post(); }}>
        <input className="input grow" data-testid={`${id}_content_input`} placeholder={reply ? `回复 @${reply.user.nickname}` : '说点什么…'} value={text} onChange={(e) => setText(e.target.value)} />
        {reply && <Btn id={`${id}_cancel_reply_btn`} onClick={() => setReply(null)}>取消</Btn>}
        <button type="submit" className="btn btn-primary" data-testid={`${id}_submit_btn`} disabled={!text.trim()}>发送</button>
      </form>}
      <LoadState id={id} state={st}>
        {d && <>
          {d.hot.map((c, i) => item(c, `hot_${i}`))}
          {d.comments.map((c, i) => item(c, `c_${i}`))}
          {!d.comments.length && !d.hot.length && <Empty title="还没有评论" />}
          {d.hasMore && <MoreBtn id={id} loading={more} onClick={loadMore} />}
        </>}
      </LoadState>
    </div>
  );
}

function SourceDialog() {
  const song = usePlayer(currentSong);
  const stream = usePlayer((s) => s.stream);
  const st = useLoad(song ? `sources:${song.source}:${song.id}` : null, () => api.player.options(song!), false);
  if (!song) return null;
  return (
    <Dialog id="source" title="选择音源与音质" wide>
      {stream && <p className="muted">正在播放：{stream.sourceName}{stream.title ? ` · ${stream.title}` : ''}{stream.bitrate ? ` · ${Math.round(stream.bitrate / 1000)} kbps` : ''}</p>}
      <LoadState id="source" state={st}>
        {st.data?.map((o, i) => (
          <div key={o.sourceId} className="source-group">
            <h4>{o.sourceName}<span className="tag">{{ own: '原平台', platform: '其他平台', plugin: '音源插件', custom: '自定义' }[o.kind]}</span></h4>
            <div className="chips wrap">
              {o.options.map((q, j) => {
                const on = !!stream && (stream.sourceId === o.sourceId || stream.sourceId.startsWith(o.sourceId + ':')) && stream.quality === q.quality;
                return <button key={j} className={`chip ${on ? 'on' : ''}`} title={q.restriction} data-testid={`source_option_${i}_${j}_btn`} onClick={() => { switchSource({ sourceId: o.sourceId, quality: q.quality, pin: q.pin }); modal(null); }}>{q.title}{q.restriction && <small> {q.restriction}</small>}</button>;
              })}
            </div>
          </div>
        ))}
        {st.data && !st.data.length && <Empty title="没有可选的音源" />}
      </LoadState>
    </Dialog>
  );
}

function LogsDialog({ id }: { id: string }) {
  const [logs, setLogs] = useState<LogLine[]>([]);
  useEffect(() => { const f = () => api.plugins.logs(id).then(setLogs); void f(); const t = setInterval(f, 1500); return () => clearInterval(t); }, [id]);
  return (
    <Dialog id="logs" title="插件日志" wide>
      <pre className="logs">{logs.length ? logs.map((l) => `${new Date(l.at).toLocaleTimeString()} [${l.level}] ${l.message}`).join('\n') : '暂无日志'}</pre>
    </Dialog>
  );
}

function PromptDialog({ m }: { m: Extract<Modal, { kind: 'prompt' }> }) {
  const [v, setV] = useState(m.value ?? '');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!v.trim() || busy) return;
    setBusy(true);
    try { await m.submit(v.trim()); if (app.get().modal === m) modal(null); } catch (e) { toast(errText(e)); setBusy(false); }
  };
  return (
    <Dialog id="prompt" title={m.title} footer={<><Btn id="prompt_cancel_btn" onClick={() => modal(null)}>取消</Btn><Btn id="prompt_submit_btn" kind="primary" disabled={!v.trim() || busy} onClick={submit}>{busy ? <Spinner size={15} /> : m.ok ?? '确定'}</Btn></>}>
      <input autoFocus className="input full" data-testid="prompt_value_input" value={v} placeholder={m.placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
    </Dialog>
  );
}

function ConfirmDialog({ m }: { m: Extract<Modal, { kind: 'confirm' }> }) {
  const ok = async () => { modal(null); await attempt(() => m.submit()); };
  return (
    <Dialog id="confirm" title={m.title} footer={<><Btn id="confirm_cancel_btn" onClick={() => modal(null)}>取消</Btn><Btn id="confirm_ok_btn" kind="primary" autoFocus onClick={ok}>{m.ok ?? '确定'}</Btn></>}>
      {m.text && <p className="muted">{m.text}</p>}
    </Dialog>
  );
}

export function Modals() {
  const m = useApp((s) => s.modal);
  if (!m) return null;
  switch (m.kind) {
    case 'login': return <LoginDialog source={m.source} />;
    case 'install': return <InstallDialog staged={m.staged} />;
    case 'addTo': return <AddToDialog songs={m.songs} />;
    case 'comments': return <Dialog id="comments_dialog" title={`评论 · ${m.song.title}`} wide><Comments song={m.song} id="comments_dialog" /></Dialog>;
    case 'source': return <SourceDialog />;
    case 'logs': return <LogsDialog id={m.id} />;
    case 'prompt': return <PromptDialog m={m} />;
    case 'confirm': return <ConfirmDialog m={m} />;
  }
}

export function ContextMenu() {
  const menu = useApp((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(menu.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(menu.y, innerHeight - r.height - 8)) });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = () => app.set({ menu: null });
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('mousedown', close); window.addEventListener('blur', close); window.addEventListener('keydown', key, true); window.addEventListener('wheel', close);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key, true); window.removeEventListener('wheel', close); };
  }, [menu]);
  if (!menu) return null;
  return (
    <div ref={ref} className="menu" style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()} role="menu">
      {menu.items.map((it) => <button key={it.id} role="menuitem" data-testid={`menu_${it.id}_item`} className={it.danger ? 'danger' : ''} onClick={() => { app.set({ menu: null }); it.run(); }}>{it.icon && <it.icon size={15} />}<span>{it.label}</span></button>)}
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}</div>;
}
