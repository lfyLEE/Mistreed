import { useEffect, useState, type ReactNode } from 'react';
import { Download, FileCode, FolderOpen, Link, MoreHorizontal, Plus, Puzzle, RefreshCw, RotateCcw, ScrollText, ShieldCheck, Trash2, Upload, User, Eraser } from 'lucide-react';
import { api } from '../api';
import { attempt, can, confirmBox, fmtBytes, fmtCount, modal, openMenu, promptBox, refreshAccounts, refreshCustom, refreshPlugins, setSettings, stagePlugin, toast, useApp, useLoad } from '../store';
import { Btn, Cover, Empty, IconBtn, Select, Spinner, Switch } from '../ui';
import { PageHead } from './browse';
import { QUALITIES, QUALITY_NAMES, type PlatformInfo, type PluginIndex, type PluginInfo, type Settings, type SourceState } from '../../shared/types';

export const PERMISSION_NAMES: Record<string, string> = {
  net: '访问网络', storage: '保存本地数据', secrets: '保存密钥与凭证', 'ui.web': '打开网页窗口', 'files.pick': '选择本地文件',
};

export function PlatformMark({ p, size = 32 }: { p: Pick<PlatformInfo, 'color' | 'shortName' | 'name'>; size?: number }) {
  return <span className="mark" style={{ background: p.color, width: size, height: size, fontSize: size * 0.42 }}>{(p.shortName || p.name).slice(0, 1)}</span>;
}

function AccountCard({ p, i }: { p: PlatformInfo; i: number }) {
  const accounts = useApp((s) => s.accounts).filter((a) => a.provider === p.id);
  const active = accounts.find((a) => a.active);
  const stats = useLoad(active && can(p.id, 'coda.stats@1', 'getProfileStatistics') ? `stats:${active.id}` : null, () => api.catalog.profileStats(p.id));
  const s: any = stats.data ?? {};
  const line = [s.level ? `Lv.${s.level}` : '', s.listenSongs ? `听歌 ${fmtCount(s.listenSongs)}` : '', s.follows ? `关注 ${s.follows}` : '', s.followeds ? `粉丝 ${fmtCount(s.followeds)}` : ''].filter(Boolean).join(' · ');
  return (
    <div className="panel account-card">
      <div className="account-head">
        <PlatformMark p={p} />
        <div className="grow"><h3>{p.name}</h3><small className="muted">{active ? `当前：${active.nickname}` : '未登录'}</small></div>
        {active && <Btn id={`accounts_platform_${i}_signout_btn`} kind="ghost" onClick={() => void attempt(() => api.accounts.signOut(p.id), '已退出登录')}>退出</Btn>}
        <Btn id={`accounts_platform_${i}_login_btn`} kind={active ? 'soft' : 'primary'} onClick={() => modal({ kind: 'login', source: p.id })}>{active ? '添加账号' : '登录'}</Btn>
      </div>
      {line && <p className="muted account-stats">{line}</p>}
      {accounts.map((a, j) => (
        <div key={a.id} className={`account-row ${a.active ? 'on' : ''}`}>
          <Cover src={a.avatarURL} size={36} round icon={<User size={16} />} />
          <div className="grow"><div>{a.nickname}{a.membership && <em className="vip">{a.membership}</em>}</div><small className="muted">ID {a.userID}</small></div>
          {a.active ? <span className="tag ok">使用中</span> : <Btn id={`accounts_platform_${i}_account_${j}_use_btn`} kind="soft" onClick={() => void attempt(() => api.accounts.use(a.id), `已切换到 ${a.nickname}`)}>切换</Btn>}
          <IconBtn id={`accounts_platform_${i}_account_${j}_remove_btn`} label="移除账号" onClick={() => confirmBox(`移除账号「${a.nickname}」？`, () => api.accounts.remove(a.id), undefined, '移除')}><Trash2 size={15} /></IconBtn>
        </div>
      ))}
    </div>
  );
}

export function AccountsPage() {
  const platforms = useApp((s) => s.platforms).filter((p) => p.caps['auth@1']);
  const count = useApp((s) => s.accounts.length);
  return (
    <div className="page narrow">
      <PageHead title="账户" sub="登录信息加密保存在本机">
        <Btn id="accounts_header_import_btn" kind="soft" icon={<Upload size={15} />} onClick={() => void attempt(async () => { const n = await api.accounts.import(); if (n !== null) { await refreshAccounts(); toast(`已导入 ${n} 个账号`); } })}>导入</Btn>
        <Btn id="accounts_header_export_btn" kind="soft" icon={<Download size={15} />} disabled={!count} onClick={() => confirmBox('导出登录数据？', async () => { if (await api.accounts.export()) toast('已导出'); }, '导出的文件包含明文登录凭证，请妥善保管，不要发给他人。', '导出')}>导出</Btn>
      </PageHead>
      {platforms.map((p, i) => <AccountCard key={p.id} p={p} i={i} />)}
      {!platforms.length && <Empty title="没有可登录的平台" text="安装支持登录的音乐插件后，可以在这里管理账号" icon={<User size={30} />} />}
    </div>
  );
}

const STATUS: Record<string, string> = { stopped: '已停用', starting: '启动中', running: '运行中', failed: '出错', ready: '可用' };

function PluginCard({ pl, i }: { pl: PluginInfo; i: number }) {
  const id = `plugins_item_${i}`;
  const menu = (e: React.MouseEvent) => openMenu(e, [
    { id: 'restart', label: '重新启动', icon: RotateCcw, run: () => void attempt(() => api.plugins.restart(pl.id)) },
    { id: 'logs', label: '查看日志', icon: ScrollText, run: () => modal({ kind: 'logs', id: pl.id }) },
    { id: 'clear', label: '清除插件数据', icon: Eraser, run: () => confirmBox('清除这个插件保存的数据？', () => api.plugins.clearData(pl.id), undefined, '清除') },
    { id: 'uninstall', label: '卸载', icon: Trash2, danger: true, run: () => confirmBox(`卸载「${pl.name}」？`, async () => { await api.plugins.uninstall(pl.id); await refreshPlugins(); }, '插件及其保存的数据会被删除', '卸载') },
  ]);
  return (
    <div className="panel plugin-card">
      <div className="account-head">
        <span className="mark neutral"><Puzzle size={18} /></span>
        <div className="grow">
          <h3>{pl.name} <span className="muted">v{pl.version}</span> {pl.signed && <ShieldCheck size={14} className="ok-text" />}</h3>
          <small className="muted">{[pl.author, pl.origin].filter(Boolean).join(' · ')}</small>
        </div>
        <span className={`tag ${pl.status === 'running' ? 'ok' : pl.status === 'failed' ? 'bad' : ''}`}>{pl.status === 'starting' && <Spinner size={11} />}{STATUS[pl.status]}</span>
        {pl.update && <Btn id={`${id}_update_btn`} kind="primary" onClick={() => void stagePlugin(api.plugins.stageUrl(pl.update!.url, pl.update!.sha256))}>更新到 {pl.update.version}</Btn>}
        <IconBtn id={`${id}_menu_btn`} label="更多" onClick={menu}><MoreHorizontal size={17} /></IconBtn>
      </div>
      {pl.description && <p className="muted">{pl.description}</p>}
      {pl.error && <p className="error">{pl.error}</p>}
      {pl.sources.map((s, j) => (
        <div key={s.id} className="setting-row">
          <div><div>{s.name}</div>{s.notice && <small className="muted">{s.notice}</small>}</div>
          <Select<SourceState> id={`${id}_source_${j}_select`} value={s.state} onChange={(v) => void attempt(() => api.plugins.setState(s.id, v))}
            options={[{ value: 'enabled', label: '启用' }, { value: 'matchOnly', label: '仅作音源' }, { value: 'disabled', label: '停用' }]} />
        </div>
      ))}
    </div>
  );
}

export function PluginsPage() {
  const plugins = useApp((s) => s.plugins);
  const custom = useApp((s) => s.custom);
  const [indexes, setIndexes] = useState<PluginIndex[]>([]);
  const [checking, setChecking] = useState(false);
  const [loading, setLoading] = useState('');
  const loadIdx = () => api.plugins.indexes().then(setIndexes);
  useEffect(() => { void loadIdx(); }, []);
  const check = async () => {
    setChecking(true);
    const n = await attempt(() => api.plugins.checkUpdates());
    if (n !== undefined) toast(n ? `发现 ${n} 个更新` : '已是最新');
    await loadIdx();
    setChecking(false);
  };
  const addIndex = () => promptBox('添加插件源', async (v) => { await api.plugins.addIndex(v); await loadIdx(); }, '', 'https://…/index.json');
  const fetchEntry = async (url: string, sha: string | undefined, name: string) => {
    if (loading) return;
    setLoading(url);
    await stagePlugin(api.plugins.stageUrl(url, sha, name));
    setLoading('');
    await loadIdx();
  };
  return (
    <div className="page narrow">
      <PageHead title="插件与音源" sub="插件和音源脚本来自第三方，请只安装可信来源">
        <Btn id="plugins_header_check_btn" kind="ghost" icon={checking ? <Spinner size={15} /> : <RefreshCw size={15} />} onClick={check} disabled={checking}>检查更新</Btn>
        <Btn id="plugins_header_install_btn" kind="primary" icon={<Plus size={16} />} onClick={(e) => openMenu(e, [
          { id: 'file', label: '从文件安装', icon: FileCode, run: () => void stagePlugin(api.plugins.choose()) },
          { id: 'dir', label: '从文件夹安装', icon: FolderOpen, run: () => void stagePlugin(api.plugins.choose(true)) },
          { id: 'url', label: '从网址安装', icon: Link, run: () => promptBox('插件或插件源网址', async (v) => {
            const staged = await api.plugins.stageLink(v);
            if (staged) modal({ kind: 'install', staged });
            else { await loadIdx(); toast('已添加插件源，请在下方选择要安装的插件'); }
          }, '', 'https://…/xxx.codaplugin 或 index.json') },
          { id: 'index', label: '添加插件源', icon: Plus, run: addIndex },
        ])}>安装插件</Btn>
      </PageHead>
      {plugins.map((pl, i) => <PluginCard key={pl.id} pl={pl} i={i} />)}
      {!plugins.length && <Empty title="还没有安装插件" text="支持 .codaplugin 文件或插件文件夹" icon={<Puzzle size={30} />} />}

      <div className="group-head"><h2>插件源</h2><Btn id="plugins_index_add_btn" kind="soft" icon={<Plus size={15} />} onClick={addIndex}>添加</Btn></div>
      {!indexes.length && <p className="muted">添加插件源后，可以浏览其中的插件并接收更新。</p>}
      {indexes.map((ix, i) => (
        <div key={ix.url} className="panel">
          <div className="account-head"><div className="grow"><h3>{ix.name}</h3><small className="muted">{ix.url}</small></div>
            <IconBtn id={`plugins_index_${i}_remove_btn`} label="移除插件源" onClick={() => void attempt(async () => { await api.plugins.removeIndex(ix.url); await loadIdx(); })}><Trash2 size={15} /></IconBtn></div>
          {ix.entries.map((e, j) => {
            const inst = plugins.find((p) => p.id === e.id);
            return (
              <div key={e.id} className="setting-row">
                <div><div>{e.name} <span className="muted">v{e.version}</span></div><small className="muted clamp-2" title={e.description}>{e.description}</small></div>
                <Btn id={`plugins_index_${i}_entry_${j}_install_btn`} kind="soft" disabled={inst?.version === e.version || !!loading} icon={loading === e.url ? <Spinner size={14} /> : undefined} onClick={() => void fetchEntry(e.url, e.sha256, ix.name)}>{loading === e.url ? '下载中' : inst ? (inst.version === e.version ? '已安装' : '更新') : '安装'}</Btn>
              </div>
            );
          })}
        </div>
      ))}

      <div className="group-head"><h2>自定义音源</h2>
        <div className="row">
          <Btn id="plugins_custom_url_btn" kind="ghost" icon={<Link size={15} />} onClick={() => promptBox('从网址导入音源脚本', async (v) => { await api.custom.importUrl(v); await refreshCustom(); }, '', 'https://…/source.js')}>网址导入</Btn>
          <Btn id="plugins_custom_file_btn" kind="soft" icon={<Plus size={15} />} onClick={() => void attempt(async () => { await api.custom.importFile(); await refreshCustom(); })}>导入脚本</Btn>
        </div>
      </div>
      {!custom.length && <p className="muted">支持 LX Music 格式的 .js 音源脚本，用于补充播放来源。</p>}
      {custom.map((c, i) => (
        <div key={c.id} className="panel">
          <div className="account-head">
            <span className="mark neutral"><FileCode size={18} /></span>
            <div className="grow"><h3>{c.name} {c.version && <span className="muted">{c.version}</span>}</h3>
              <small className="muted">{[c.author, Object.keys(c.platforms).join(' / ')].filter(Boolean).join(' · ') || c.description}</small></div>
            <span className={`tag ${c.status === 'ready' ? 'ok' : c.status === 'failed' ? 'bad' : ''}`}>{STATUS[c.status]}</span>
            <Switch id={`plugins_custom_${i}_enabled_switch`} label="启用音源" checked={c.enabled} onChange={(v) => void attempt(() => api.custom.setEnabled(c.id, v))} />
            <IconBtn id={`plugins_custom_${i}_reload_btn`} label="重新加载" disabled={!c.enabled} onClick={() => void attempt(() => api.custom.reload(c.id))}><RotateCcw size={15} /></IconBtn>
            <IconBtn id={`plugins_custom_${i}_remove_btn`} label="删除" onClick={() => confirmBox(`删除音源「${c.name}」？`, () => api.custom.remove(c.id), undefined, '删除')}><Trash2 size={15} /></IconBtn>
          </div>
          {c.error && <p className="error">{c.error}</p>}
        </div>
      ))}
    </div>
  );
}

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return <div className="setting-row"><div><div>{title}</div>{hint && <small className="muted">{hint}</small>}</div><div className="row">{children}</div></div>;
}

export function SettingsPage() {
  const s = useApp((x) => x.settings);
  const version = useApp((x) => x.version);
  const cache = useLoad('cache-size', () => api.downloads.cacheSize(), false);
  const set = (p: Partial<Settings>) => void setSettings(p);
  const sw = (k: 'preferSpatial' | 'cacheEnabled' | 'showTranslation' | 'showRomanization' | 'lyricFallback' | 'closeToTray', label: string) =>
    <Switch id={`settings_${k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())}_switch`} label={label} checked={s[k]} onChange={(v) => set({ [k]: v })} />;
  const q = QUALITIES.map((v) => ({ value: v, label: QUALITY_NAMES[v] }));
  return (
    <div className="page narrow">
      <PageHead title="设置" />
      <h2 className="group-title">播放</h2>
      <div className="panel">
        <Row title="首选音质" hint="会在可用音源中尽量选择这个音质"><Select id="settings_quality_select" value={s.quality} options={q} onChange={(quality) => set({ quality })} /></Row>
        <Row title="音源选择" hint="自动模式会同时尝试插件和自定义音源"><Select id="settings_source_mode_select" value={s.sourceMode} onChange={(sourceMode) => set({ sourceMode })} options={[{ value: 'auto', label: '自动优选' }, { value: 'official', label: '仅插件' }, { value: 'custom', label: '仅自定义音源' }]} /></Row>
        <Row title="优先全景声">{sw('preferSpatial', '优先全景声')}</Row>
        <Row title="交叉淡化" hint={s.crossfade ? `歌曲切换时重叠 ${s.crossfade} 秒` : '已关闭'}>
          <input type="range" className="range" data-testid="settings_crossfade_slider" min={0} max={12} step={1} value={s.crossfade} onChange={(e) => set({ crossfade: +e.target.value })} />
        </Row>
      </div>
      <h2 className="group-title">歌词</h2>
      <div className="panel">
        <Row title="显示翻译">{sw('showTranslation', '显示翻译')}</Row>
        <Row title="显示罗马音">{sw('showRomanization', '显示罗马音')}</Row>
        <Row title="自动补全歌词" hint="原平台没有歌词时，从其他平台和公开歌词库查找">{sw('lyricFallback', '自动补全歌词')}</Row>
        <Row title="歌词字号" hint={`${s.lyricFontSize}px`}><input type="range" className="range" data-testid="settings_lyric_size_slider" min={20} max={44} value={s.lyricFontSize} onChange={(e) => set({ lyricFontSize: +e.target.value })} /></Row>
      </div>
      <h2 className="group-title">下载与缓存</h2>
      <div className="panel">
        <Row title="下载音质"><Select id="settings_download_quality_select" value={s.downloadQuality} options={q} onChange={(downloadQuality) => set({ downloadQuality })} /></Row>
        <Row title="下载位置" hint={s.downloadDir}><Btn id="settings_download_dir_btn" kind="soft" onClick={async () => { const d = await api.settings.chooseDownloadDir(); if (d) set({ downloadDir: d }); }}>更改</Btn></Row>
        <Row title="缓存播放过的歌曲">{sw('cacheEnabled', '缓存')}</Row>
        <Row title="缓存上限"><Select id="settings_cache_limit_select" value={s.cacheLimitMB} onChange={(cacheLimitMB) => set({ cacheLimitMB })} options={[512, 1024, 2048, 4096, 8192, 16384].map((v) => ({ value: v, label: v < 1024 ? `${v} MB` : `${v / 1024} GB` }))} /></Row>
        <Row title="已用缓存" hint={cache.data !== undefined ? fmtBytes(cache.data) : '…'}><Btn id="settings_clear_cache_btn" kind="soft" onClick={() => void attempt(async () => { await api.downloads.clearCache(); cache.reload(); }, '缓存已清除')}>清除</Btn></Row>
      </div>
      <h2 className="group-title">通用</h2>
      <div className="panel">
        <Row title="外观"><Select id="settings_theme_select" value={s.theme} onChange={(theme) => set({ theme })} options={[{ value: 'system', label: '跟随系统' }, { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }]} /></Row>
        <Row title="关闭窗口时留在托盘">{sw('closeToTray', '留在托盘')}</Row>
        <Row title="数据目录"><Btn id="settings_open_data_btn" kind="soft" onClick={() => void api.app.openDataDir()}>打开</Btn></Row>
      </div>
      <p className="about muted">Mistreed {version} · 基于 Coda 与 Kumone 的 Electron 移植版 · AGPL-3.0-or-later</p>
    </div>
  );
}
