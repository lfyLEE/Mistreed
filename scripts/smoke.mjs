import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron';

const root = path.resolve(import.meta.dirname, '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'coda-smoke-'));
const shots = process.env.CODA_SHOTS;
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ volume: 0, downloadDir: path.join(data, 'dl') }));
// The sample plugin's default storefront has no music catalogue.
fs.mkdirSync(path.join(data, 'PluginData', 'sample-previews'), { recursive: true });
fs.writeFileSync(path.join(data, 'PluginData', 'sample-previews', 'storage.json'), JSON.stringify({ country: 'us' }));
const port = 9300 + Math.floor(Math.random() * 500);
const child = spawn(electron, [root, `--remote-debugging-port=${port}`, '--use-mock-keychain'], {
  env: { ...process.env, CODA_USER_DATA: data, CODA_HIDDEN: '1' }, stdio: ['ignore', 'inherit', 'inherit'],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
const errors = [];

async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('window did not open');
}

let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => {
    const t = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, 90000);
    pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
  });
}
async function js(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const sel = (id) => `document.querySelector('[data-testid="${id}"]')`;
async function wait(expr, label, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await js(expr);
    if (v) return v;
    await sleep(200);
  }
  const body = await js('document.body.innerText.slice(0, 600)');
  throw new Error(`timeout: ${label}\n${body}`);
}
const click = async (id) => { await wait(`!!${sel(id)}`, id); await js(`${sel(id)}.click()`); await sleep(150); };
const call = (m, ...a) => js(`window.coda.invoke(${JSON.stringify(m)}, ...${JSON.stringify(a)})`);
async function shot(name) {
  if (!shots) return;
  await sleep(900);
  const { data: png } = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png, 'base64'));
}
async function checkIds(where) {
  const r = await js(`(() => {
    const ids = [...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid);
    const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    const bad = ids.filter((x) => !/^[a-z0-9_]+$/.test(x));
    const missing = [...document.querySelectorAll('button,input,select,textarea,a,[role=button]')].filter((e) => !e.dataset.testid).map((e) => e.outerHTML.slice(0, 80));
    return { dup, bad, missing };
  })()`);
  if (r.dup.length || r.bad.length || r.missing.length) throw new Error(`data-testid on ${where}: ${JSON.stringify(r)}`);
}
const step = (s) => console.log('✓', s);
async function type(id, value) {
  await wait(`!!${sel(id)}`, id);
  await js(`(() => { const i = ${sel(id)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(100);
}

function wav(seconds) {
  const rate = 22050, n = rate * seconds, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}
const audio = wav(8);
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/cover.svg')) {
    const i = Number(new URL(req.url, 'http://x').searchParams.get('i'));
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${i * 47},55%,50%)"/><circle cx="150" cy="150" r="70" fill="rgba(255,255,255,.35)"/></svg>`);
  }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  if (m) {
    const s = +m[1], e = m[2] ? Math.min(+m[2], audio.length - 1) : audio.length - 1;
    res.writeHead(206, { 'content-type': 'audio/wav', 'content-length': e - s + 1, 'content-range': `bytes ${s}-${e}/${audio.length}` });
    return res.end(audio.subarray(s, e + 1));
  }
  res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': audio.length });
  res.end(audio);
});

try {
  ws = new WebSocket(await connect());
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await wait(`!!${sel('welcome_install_plugin_btn')}`, 'welcome');
  await checkIds('welcome'); await shot('welcome');
  step('welcome screen');


  if (!process.env.CODA_MOCK_ONLY) {
    const staged = await call('plugins.stageFile', path.join(root, 'tests/fixtures/sample'));
    const id = await call('plugins.install', staged.token);
    const pl = (await call('plugins.list')).find((p) => p.id === id);
    if (pl.status !== 'running') throw new Error(`plugin failed: ${pl.error}`);
    step('sample plugin installed and running');

    await wait(`!!${sel('sidebar_nav_charts_btn')}`, 'platform nav');
    await wait(`!!document.querySelector('.chart, .card, .empty')`, 'home', 45000);
    await checkIds('home'); await shot('home');
    step('home page');

    await js(`(() => { const i = ${sel('shell_topbar_search_input')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Taylor Swift'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(100);
    await js(`${sel('shell_topbar_search_input')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await wait(`!!${sel('search_results_song_0_row')}`, 'search results', 45000);
    await checkIds('search'); await shot('search');
    step('search');

    await click('search_results_song_0_play_btn');
    await wait(`(() => { const t = document.querySelector('.player-bar .time')?.textContent; return t && t !== '0:00'; })()`, 'playback progress', 45000);
    step('playback');
    await click('player_bar_like_btn');
    await sleep(300);
    if ((await call('history.favorites')).length !== 1) throw new Error('favorite not saved');
    step('favorite');

    await click('player_bar_open_btn');
    await wait(`!!${sel('now_playing_close_btn')}`, 'now playing');
    await checkIds('now playing'); await shot('player');
    await click('now_playing_queue_tab');
    await checkIds('queue');
    await click('now_playing_quality_btn');
    await wait(`!!${sel('source_option_0_0_btn')}`, 'source options');
    await checkIds('source'); await shot('source');
    await click('source_close_btn');
    await click('now_playing_close_btn');
    step('now playing and source picker');

    await click('search_kind_albums_tab');
    await wait(`!!${sel('search_results_0_card')}`, 'album results');
    await click('search_results_0_card');
    await wait(`!!${sel('album_list_song_0_row')}`, 'album page');
    await checkIds('album'); await shot('album');
    step('album');

    await click('sidebar_nav_charts_btn');
    await wait(`!!${sel('charts_list_0_card')}`, 'charts', 45000);
    await checkIds('charts'); await shot('charts');
    await click('charts_list_0_card');
    await wait(`!!${sel('playlist_list_song_0_row')}`, 'chart playlist', 45000);
    await checkIds('playlist'); await shot('playlist');
    step('charts and playlist');

    const [fav] = await call('history.favorites');
    await call('downloads.add', [{ ...fav, durationMs: 30000 }]);
    await wait(`window.coda.invoke('downloads.list').then((l) => l[0] && (l[0].status === 'done' || l[0].status === 'failed'))`, 'download', 60000);
    const [dl] = await call('downloads.list');
    if (dl.status !== 'done') throw new Error(`download failed: ${dl.error}`);
    step(`download (${dl.ext}, ${dl.total} bytes)`);

    await click('player_bar_next_btn');
    await sleep(1500);
    for (const page of ['explore', 'accounts', 'liked', 'downloads', 'recent', 'report', 'plugins', 'settings']) {
      await click(`sidebar_nav_${page}_btn`);
      await sleep(500);
      await checkIds(page);
      await shot(page);
    }
    step('library, plugins and settings pages');

    await call('plugins.uninstall', id);
  }

  // A local mock platform covers the signed-in features the sample plugin lacks.
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  fs.mkdirSync(path.join(data, 'PluginData', 'mock'), { recursive: true });
  fs.writeFileSync(path.join(data, 'PluginData', 'mock', 'storage.json'), JSON.stringify({ base }));
  await call('plugins.install', (await call('plugins.stageFile', path.join(root, 'tests/fixtures/mock'))).token);
  const mock = (await call('plugins.list')).find((p) => p.id === 'mock');
  if (mock.status !== 'running') throw new Error(`mock plugin failed: ${mock.error}`);
  step('host crypto, codec, secrets and isolation');

  await click('sidebar_nav_accounts_btn');
  await click('accounts_platform_0_login_btn');
  await wait(`!!document.querySelector('.qr img')`, 'qr code');
  await checkIds('login'); await shot('login');
  await wait(`!document.querySelector('.dialog') && !!${sel('sidebar_playlist_own_0_btn')}`, 'login');
  await checkIds('accounts'); await shot('accounts-in');
  step('QR login and library');

  await click('sidebar_nav_home_btn');
  await wait(`!!${sel('home_daily_card')}`, 'mock home');
  await checkIds('mock home'); await shot('home-full');
  await click('home_daily_play_btn');
  await wait(`document.querySelector('.player-bar .song-title')?.textContent === '测试歌曲 1'`, 'mock playback');
  await click('player_bar_open_btn');
  await wait(`!!document.querySelector('.lyric.active .w')`, 'word lyrics');
  await shot('lyrics');
  await wait(`document.querySelector('.now-playing .time')?.textContent >= '0:02'`, 'mock progress', 8000);
  await click('now_playing_comments_tab');
  await wait(`!!${sel('now_playing_comments_c_0_like_btn')}`, 'comments');
  await type('now_playing_comments_content_input', '新评论');
  await click('now_playing_comments_submit_btn');
  await wait(`document.querySelector('.comments')?.innerText.includes('新评论')`, 'posted comment');
  await checkIds('comments'); await shot('comments');
  await click('now_playing_menu_btn');
  await click('menu_add_to_item');
  await click('add_to_playlist_0_btn');
  await wait(`!document.querySelector('.dialog')`, 'added to playlist');
  await click('now_playing_close_btn');
  step('word lyrics, comments and add to playlist');

  await click('sidebar_nav_settings_btn');
  await type('settings_crossfade_slider', '2');
  await click('sidebar_playlist_own_0_btn');
  await click('playlist_list_song_2_play_btn');
  await wait(`document.querySelector('.player-bar .song-title')?.textContent === '测试歌曲 3'`, 'play 3');
  await wait(`document.querySelector('.player-bar .song-title')?.textContent === '测试歌曲 4'`, 'crossfade', 15000);
  await sleep(2500);
  await wait(`document.querySelector('.player-bar .time')?.textContent !== '0:00'`, 'after crossfade');
  step('crossfade');
  if (!(await call('downloads.cacheSize'))) throw new Error('audio cache is empty');
  step('audio cache');
  await click('player_bar_toggle_btn');

  const lx = path.join(data, 'lx.js');
  fs.writeFileSync(lx, `/*!
 * @name 测试音源
 * @version 1.0
 */
const { EVENT_NAMES, on, send, utils } = globalThis.lx;
on(EVENT_NAMES.request, ({ source, action, info }) => Promise.resolve('${base}/a.wav?h=' + utils.crypto.md5(info.musicInfo.name)));
send(EVENT_NAMES.inited, { sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] } } });
`);
  await call('custom.importPath', lx);
  const [cs] = await call('custom.list');
  if (cs.status !== 'ready') throw new Error(`lx failed: ${cs.error}`);
  const song = (await call('catalog.search', 'netease', 'songs', 'x')).items[0];
  const r = await call('player.resolve', song, { pick: { sourceId: `lx:${cs.id}:wy`, quality: 'exhigh', pin: '320k' } });
  if (!r.sourceId.startsWith('lx:')) throw new Error('lx resolve failed');
  step('custom LX source');

  const second = path.join(data, 'second');
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, 'plugin.json'), JSON.stringify({ coda: 1, id: 'second', name: '第二插件', version: '1.0.0', main: 'index.js', permissions: ['net'], hosts: ['127.0.0.1'],
    sources: [{ id: 'qq', name: '第二平台', requires: ['search@1', 'playback.audio@1', 'catalog@1'] }] }));
  fs.writeFileSync(path.join(second, 'index.js'), `module.exports.activate = function (coda) {
  const base = ${JSON.stringify(base)};
  const mk = (id, title) => ({ id, title, artists: [{ id: 'b1', name: '测试歌手' }], album: { id: 'bl1', name: '测试专辑' }, durationMs: 8000, coverUrl: base + '/cover.svg?i=3' });
  const songs = [mk('x1', '测试歌曲 1'), mk('x2', '第二平台独占')];
  coda.sources.register({ id: 'qq', capabilities: {
    'search@1': { async searchSongs(k) { if (k === '失败') throw new Error('down'); return { items: songs }; }, async searchAlbums() { return { items: [{ id: 'bl1', title: '测试专辑', artist: '测试歌手' }] }; } },
    'playback.audio@1': { qualities: ['standard'], async getAudioSource() { return { url: base + '/a.wav', quality: 'standard', format: 'wav' }; } },
    'catalog@1': { async getAlbumDetail(a) { return { album: a, songs }; } },
  } });
};`);
  await call('plugins.install', (await call('plugins.stageFile', second)).token);
  await wait(`${sel('shell_topbar_search_input')}.placeholder === '搜索全部平台'`, 'aggregate placeholder');
  const search = async (q) => { await type('shell_topbar_search_input', q); await js(`${sel('shell_topbar_search_input')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`); };
  const rows = `[...document.querySelectorAll('[data-testid^="search_results_song_"][data-testid$="_row"]')]`;
  await search('测试');
  await wait(`${rows}.length === 13`, 'aggregate results');
  await checkIds('aggregate search'); await shot('aggregate-search');
  await click('search_results_song_0_source_btn');
  await checkIds('aggregate source menu');
  await click('menu_source_qq_item');
  await wait(`${sel('search_results_song_0_source_btn')}.textContent.includes('第二平台')`, 'switch version');
  await click('search_scope_qq_btn');
  await wait(`${rows}.length === 2`, 'single platform scope');
  await click('search_kind_albums_tab');
  await click('search_results_0_card');
  await wait(`!!${sel('album_list_song_0_row')}`, 'album from other platform');
  await click('shell_topbar_back_btn');
  await wait(`${sel('search_scope_qq_btn')}?.classList.contains('on') && !!${sel('search_results_0_card')}`, 'search view restored');
  await search('失败');
  await wait(`!!${sel('search_failed_retry_btn')} && ${rows}.length === 12`, 'partial failure');
  await checkIds('aggregate failure');
  await call('plugins.uninstall', 'second');
  await wait(`!${sel('search_scope_all_btn')}`, 'back to one platform');
  step('aggregate search');

  for (const page of ['explore', 'liked', 'collections', 'cloud', 'report', 'plugins']) {
    await click(`sidebar_nav_${page}_btn`);
    await sleep(600);
    await checkIds(`mock ${page}`);
    await shot(`mock-${page}`);
  }
  await click('sidebar_nav_settings_btn');
  await js(`(() => { const s = ${sel('settings_theme_select')}; s.value = 'dark'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await click('sidebar_nav_home_btn');
  await shot('dark');
  step('signed-in pages');
  if (errors.length) throw new Error(`renderer errors:\n${errors.join('\n')}`);
  console.log('smoke ok');
} catch (e) {
  console.error('✗', e.message);
  if (errors.length) console.error(errors.join('\n'));
  try { await shot('failure'); } catch {}
  process.exitCode = 1;
} finally {
  ws?.close();
  server.close(); server.closeAllConnections?.();
  child.kill();
  await sleep(800);
  fs.rmSync(data, { recursive: true, force: true });
}
