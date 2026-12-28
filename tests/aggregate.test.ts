import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchFeed, type SearchPageResult } from '../src/shared/aggregate';
import type { Song } from '../src/shared/types';

const song = (source: string, id: string, title: string, extra: Partial<Song> = {}): Song => ({
  source, id, title, artists: [{ name: '周杰伦' }], album: '叶惠美', durationMs: 240000, fee: 0, data: {}, ...extra,
});
const page = (items: any[], hasMore = false): SearchPageResult => ({ items, hasMore });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('merges the same song across platforms and ranks agreed results first', async () => {
  const data: Record<string, Song[]> = {
    a: [song('a', '1', '以父之名'), song('a', '2', '晴天', { fee: 1 })],
    b: [song('b', '9', '晴天', { durationMs: 241000 }), song('b', '8', '晴天 (Live)')],
  };
  const feed = new SearchFeed('songs', ['a', 'b'], async (s) => page(data[s]), { prefers: (x) => x.fee !== 1 });
  feed.start();
  await tick(5);
  const { results, total } = feed.snapshot();
  assert.equal(total, 3);
  assert.equal(results[0].item.title, '晴天');
  assert.equal(results[0].item.source, 'b');
  assert.deepEqual(results[0].versions.map((v) => v.source), ['b', 'a']);
  feed.pick(0, 'a');
  assert.equal(feed.snapshot().results[0].item.source, 'a');
});

test('keeps songs from different albums apart', async () => {
  const feed = new SearchFeed('songs', ['a', 'b'], async (s) => page([song(s, '1', '晴天', { album: s })]));
  feed.start();
  await tick(5);
  assert.equal(feed.snapshot().results.length, 2);
});

test('shows fast platforms first and appends slow ones', async () => {
  let release!: () => void;
  const slow = new Promise<void>((r) => { release = r; });
  const feed = new SearchFeed('songs', ['a', 'b'], async (s) => {
    if (s === 'b') { await slow; return page([song('b', '1', '晴天'), song('b', '2', '七里香')]); }
    return page([song('a', '1', '晴天')]);
  }, { grace: 5 });
  feed.start();
  await tick(30);
  assert.equal(feed.snapshot().loading, false);
  assert.deepEqual(feed.snapshot().pending, ['b']);
  release();
  await tick(5);
  const { results, pending } = feed.snapshot();
  assert.equal(pending.length, 0);
  assert.deepEqual(results.map((r) => r.item.title), ['晴天', '七里香']);
  assert.equal(results[0].versions.length, 2);
});

test('reports failed platforms and retries them', async () => {
  let fail = true;
  const feed = new SearchFeed('artists', ['a', 'b'], async (s) => {
    if (s === 'b' && fail) throw new Error('down');
    return page([{ source: s, id: '1', name: s === 'a' ? '甲' : '乙' }]);
  });
  feed.start();
  await tick(5);
  assert.deepEqual(feed.snapshot().failed, [{ source: 'b', error: 'down' }]);
  fail = false;
  await feed.retry();
  assert.equal(feed.snapshot().failed.length, 0);
  assert.equal(feed.snapshot().results.length, 2);
});

test('pages each platform with its own offset', async () => {
  const calls: string[] = [];
  const feed = new SearchFeed('playlists', ['a', 'b'], async (s, offset) => {
    calls.push(`${s}:${offset}`);
    return page([{ source: s, id: String(offset), title: '同名' }], s === 'a' && offset === 0);
  });
  feed.start();
  await tick(5);
  assert.equal(feed.snapshot().hasMore, true);
  await feed.next();
  assert.deepEqual(calls, ['a:0', 'b:0', 'a:1']);
  assert.equal(feed.snapshot().results.length, 3);
  assert.equal(feed.snapshot().hasMore, false);
});
