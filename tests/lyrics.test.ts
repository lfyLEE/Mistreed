import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeLineIndex, parseLyrics } from '../src/shared/lyrics';

const texts = (result: ReturnType<typeof parseLyrics>) => result.lines.map((l) => l.text);

test('lrc with repeated stamps, translation and romanization', () => {
  const result = parseLyrics({
    lrc: '[ti:Song]\n[00:01.50][00:10.00]Hello\n[00:04.00]World',
    translation: '[00:01.50]你好\n[00:04.10]世界',
    romanization: '[00:01.50]haro',
  });
  assert.deepEqual(result.lines, [
    { start: 1500, end: 4000, text: 'Hello', translation: '你好', romanization: 'haro' },
    { start: 4000, end: 10000, text: 'World', translation: '世界' },
    { start: 10000, end: 12000, text: 'Hello' },
  ]);
});

test('drops credit lines but keeps duet labels', () => {
  const result = parseLyrics({
    lrc: '[00:00.00]作词：甲\n[00:01.00]音乐总监：乙\n[00:02.00]Composer: C\n[00:20.00]男：第一句\n[00:30.00]未经许可不得使用',
  });
  assert.deepEqual(texts(result), ['男：第一句']);
});

test('instrumental lyrics', () => {
  assert.deepEqual(parseLyrics({ instrumental: true }), { lines: [], instrumental: true });
  assert.deepEqual(parseLyrics({ lrc: '[00:00.00]纯音乐，请欣赏' }), { lines: [], instrumental: true });
  assert.deepEqual(parseLyrics({ main: { format: 'qrc', text: '[00:00:00]此歌曲为没有填词的纯音乐，请您欣赏' } }), { lines: [], instrumental: true });
  assert.deepEqual(parseLyrics({}), { lines: [] });
});

test('yrc word timing and skipped JSON credits', () => {
  const result = parseLyrics({
    main: { format: 'yrc', text: '{"t":0,"c":[{"tx":"作词: "},{"tx":"甲"}]}\n[1000,2000](1000,500,0)你(1500,1500,0)好' },
    translation: '[00:01.00]Hi',
  });
  assert.deepEqual(result.lines, [
    {
      start: 1000,
      end: 3000,
      text: '你好',
      words: [
        { start: 1000, end: 1500, text: '你' },
        { start: 1500, end: 3000, text: '好' },
      ],
      translation: 'Hi',
    },
  ]);
});

test('qrc maps translations through the lrc timeline', () => {
  const result = parseLyrics({
    main: { format: 'qrc', text: '[ti:x]\n[10000,2000]Hello (10000,500)world(10500,1500)\n[12000,1000]Again(12000,1000)' },
    lrc: '[00:11.20]Hello world\n[00:13.20]Again',
    translation: '[00:11.20]你好世界\n[00:13.20]再次见面',
  });
  assert.deepEqual(texts(result), ['Hello world', 'Again']);
  assert.deepEqual(result.lines[0].words, [
    { start: 10000, end: 10500, text: 'Hello ' },
    { start: 10500, end: 12000, text: 'world' },
  ]);
  assert.deepEqual(result.lines.map((l) => l.translation), ['你好世界', '再次见面']);
  const plain = parseLyrics({ main: { format: 'qrc', text: '[00:01.00]A\n[00:02.00]B' }, translation: '[00:01.00]//\n[00:02.00]乙' });
  assert.deepEqual(plain.lines.map((l) => l.translation), [undefined, '乙']);
});

const languageTag = (rows: unknown[]) =>
  `[language:${Buffer.from(JSON.stringify({ content: [{ type: 0, lyricContent: [['pronunciation']] }, { type: 1, lyricContent: rows }] })).toString('base64')}]`;

test('krc converts relative word times and keeps translation slots', () => {
  const result = parseLyrics({
    main: { format: 'krc', text: `${languageTag([['你好世界'], ['再次见面']])}\n[10000,2000]<0,500,0>Hello <500,1500,0>world\n[12000,1000]<0,1000,0>See you` },
    romanization: '[00:10.00]hello',
  });
  assert.deepEqual(texts(result), ['Hello world', 'See you']);
  assert.deepEqual(result.lines[0].words?.map((w) => [w.start, w.end]), [[10000, 10500], [10500, 12000]]);
  assert.deepEqual(result.lines.map((l) => l.translation), ['你好世界', '再次见面']);
  assert.equal(result.lines[0].romanization, 'hello');

  const body = Array.from({ length: 5 }, (_, i) => `[${10000 + i * 1000},1000]<0,1000,0>Line ${i}`).join('\n');
  const slots = parseLyrics({ main: { format: 'krc', text: `${languageTag([['//'], [], [' '], null, ['第五行'], ['多余翻译']])}\n${body}` } });
  assert.deepEqual(slots.lines.map((l) => l.translation), [undefined, undefined, undefined, undefined, '第五行']);
  const broken = parseLyrics({ main: { format: 'krc', text: `[language:not-base64]\n${body}` }, translation: '[00:10.00]外部' });
  assert.equal(broken.lines[0].translation, '外部');
});

test('lrcx decodes obfuscated word timing and repeated-stamp translations', () => {
  const result = parseLyrics({
    main: { format: 'lrcx', text: '[kuwo:013]\n[00:01.00]<300,100>你<900,500>好\n[00:01.00]Hello' },
  });
  assert.deepEqual(result.lines, [
    {
      start: 1000,
      end: 1900,
      text: '你好',
      words: [
        { start: 1200, end: 1300, text: '你' },
        { start: 1700, end: 1900, text: '好' },
      ],
      translation: 'Hello',
    },
  ]);
  const mixed = parseLyrics({ main: { format: 'lrcx', text: '[00:01.00]<300,100>a\n[00:02.00]b' } });
  assert.deepEqual(texts(mixed), ['a', 'b']);
  assert.equal(mixed.lines[0].words, undefined);
});

test('ttml words and inline or head annotations', () => {
  const ttml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"><head><metadata><iTunesMetadata><translations><translation xml:lang="en"><text for="L2">Second</text></translation><translation xml:lang="zh-Hans"><text for="L2">第二行</text></translation></translations><transliterations><transliteration xml:lang="ja-Latn"><text for="L2"><span begin="4s" end="5s">dai</span> <span begin="5s" end="6s">ni</span></text></transliteration></transliterations></iTunesMetadata></metadata></head><body><div><p begin="00:01.000" end="00:03.000" itunes:key="L1"><span begin="00:01.000" end="00:01.500">Hello</span> <span begin="00:01.500" end="00:03.000">world</span><span ttm:role="x-translation" xml:lang="zh-CN">你好世界</span><span ttm:role="x-bg"><span begin="00:02.000" end="00:02.400">(oh)</span></span></p><p begin="00:04.000" end="00:06.000" itunes:key="L2"><span begin="00:04.000" end="00:05.000">第二</span><span begin="00:05.000" end="00:06.000">句</span></p><p begin="7s" end="8000ms">A &amp; B</p></div></body></tt>`;
  const result = parseLyrics({ main: { format: 'ttml', text: ttml } });
  assert.deepEqual(result.lines, [
    {
      start: 1000,
      end: 3000,
      text: 'Hello world',
      background: '(oh)',
      words: [
        { start: 1000, end: 1500, text: 'Hello ' },
        { start: 1500, end: 3000, text: 'world' },
      ],
      translation: '你好世界',
    },
    {
      start: 4000,
      end: 6000,
      text: '第二句',
      words: [
        { start: 4000, end: 5000, text: '第二' },
        { start: 5000, end: 6000, text: '句' },
      ],
      translation: '第二行',
      romanization: 'dai ni',
    },
    { start: 7000, end: 8000, text: 'A & B' },
  ]);
  assert.deepEqual(texts(parseLyrics({ main: { format: 'ttml', text: '<tt><p>' }, lrc: '[00:01.00]fallback' })), ['fallback']);
});

test('activeLineIndex', () => {
  const { lines } = parseLyrics({ lrc: '[00:01.00]a\n[00:02.00]b\n[00:03.00]c' });
  assert.equal(activeLineIndex([], 1000), -1);
  assert.equal(activeLineIndex(lines, 500), -1);
  assert.equal(activeLineIndex(lines, 1000), 0);
  assert.equal(activeLineIndex(lines, 2500), 1);
  assert.equal(activeLineIndex(lines, 60000), 2);
  const overlap = parseLyrics({ main: { format: 'yrc', text: '[0,5000](0,5000,0)a\n[1000,500](1000,500,0)b' } }).lines;
  assert.equal(activeLineIndex(overlap, 1200), 1);
  assert.equal(activeLineIndex(overlap, 2000), 0);
});
