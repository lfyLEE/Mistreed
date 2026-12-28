import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import * as D from '../src/main/decrypt';
import { simpleKey } from '../src/main/decrypt/qmc';
import { activeLineIndex, parseLyrics } from '../src/shared/lyrics';
import { bestMatch } from '../src/shared/match';
import { buildReport } from '../src/shared/report';
import { allowsHost, extractArchive, satisfies, validateManifest } from '../src/main/plugins/manifest';
import { cipher } from '../src/main/plugins/crypto';
import { songJSON, toSong } from '../src/shared/models';

test('qrc decrypts and parses word timing', () => {
  const enc = '0C8D67DD3E549974B64ED2680459F13881AA15D10DB4CC8324B86311D0D741BD6AF5D8724F2B7571B2B2BF976BE395E454A23CCB367E464B21D3E3D96109C4A83E6466F98A1F73E1B6B981815534BDDC730599B49A3FACF542101A9E03D39F52BC5BC91DE2D9553D76B29D2964581A063A6C4249DCE21EBC0C13186BFEF3E82B5B64C3F85E586BD054CD1A15F71393630958584CB8CA0617A11B8B6B99215619';
  const text = D.decryptLyrics('qrc', enc);
  const { lines } = parseLyrics({ main: { format: 'qrc', text }, lrc: '[00:11.20]Hello world\n[00:13.20]Again', translation: '[00:11.20]你好世界\n[00:13.20]再次见面' });
  assert.deepEqual(lines.map((l) => l.text), ['Hello world', 'Again']);
  assert.deepEqual(lines[0].words!.map((w) => w.start), [10000, 10500]);
  assert.deepEqual(lines[0].words!.map((w) => w.end - w.start), [500, 1500]);
  assert.deepEqual(lines.map((l) => l.translation), ['你好世界', '再次见面']);
});

test('krc round trip', () => {
  const lang = Buffer.from(JSON.stringify({ content: [{ type: 1, lyricContent: [['hello']] }] })).toString('base64');
  const text = `[id:$0]\n[language:${lang}]\n[1000,1000]<0,500,0>你<500,500,0>好`;
  const key = [0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69];
  const body = zlib.deflateSync(Buffer.from(text));
  for (let i = 0; i < body.length; i++) body[i] ^= key[i % 16];
  const out = D.decryptLyrics('krc', Buffer.concat([Buffer.from('krc1'), body]).toString('base64'));
  assert.equal(out, text);
  const [l] = parseLyrics({ main: { format: 'krc', text: out } }).lines;
  assert.equal(l.text, '你好');
  assert.equal(l.words![1].start, 1500);
  assert.equal(l.translation, 'hello');
  assert.throws(() => D.decryptLyrics('krc', 'bm90LWtyYw=='));
  assert.throws(() => D.decryptLyrics('qrc', 'zz'));
  assert.throws(() => D.decryptLyrics('rot13', 'x'));
});

test('lrcx, lrc, yrc and ttml', () => {
  assert.equal(D.lrcxFactors('[kuwo:013]'), 11);
  assert.deepEqual(D.lrcxWordTiming(300, 100, 11), { start: 200, duration: 100 });
  assert.equal(D.lrcxWordTiming(1, 1, 10), null);
  const x = parseLyrics({ main: { format: 'lrcx', text: '[kuwo:013]\n[00:01.00]<300,100>a\n[00:01.00]甲' } }).lines;
  assert.equal(x[0].words![0].start, 1200);
  assert.equal(x[0].translation, '甲');
  const lrc = parseLyrics({ lrc: '[ti:x]\n[00:01.00][00:05.00]a\n[00:03.50]b' }).lines;
  assert.deepEqual(lrc.map((l) => l.start), [1000, 3500, 5000]);
  assert.equal(lrc[0].end, 3500);
  assert.equal(activeLineIndex(lrc, 4000), 1);
  assert.equal(activeLineIndex(lrc, 0), -1);
  const y = parseLyrics({ main: { format: 'yrc', text: '{"t":0,"c":[{"tx":"作词: "},{"tx":"A"}]}\n[1000,800](1000,400,0)你(1400,400,0)好' } }).lines;
  
  assert.equal(y[y.length - 1].words!.length, 2);
  const t = parseLyrics({ main: { format: 'ttml', text: '<tt xmlns:ttm="x"><body><div><p begin="00:01.000" end="00:02.000"><span begin="1.0" end="1.5">Hi</span> <span begin="1.5" end="2.0">there</span><span ttm:role="x-translation" xml:lang="zh-Hans">你好</span></p></div></body></tt>' } }).lines;
  assert.equal(t[0].text, 'Hi there');
  assert.equal(t[0].translation, '你好');
  assert.equal(parseLyrics({ lrc: '[00:00.00]纯音乐，请欣赏' }).instrumental, true);
});

test('qmc', () => {
  assert.deepEqual([...simpleKey()], [0x69, 0x56, 0x46, 0x38, 0x2b, 0x20, 0x15, 0x0b]);
  assert.throws(() => new D.QmcDecryptor('c2hvcnQ='));
  for (const n of [128, 512]) {
    const d = new D.QmcDecryptor(crypto.randomBytes(n));
    const orig = Buffer.from(Array.from({ length: 20000 }, (_, i) => (i * 31) & 0xff));
    const whole = d.decrypt(Buffer.from(orig), 0);
    assert.notDeepEqual(whole, orig);
    for (const s of [1, 127, 128, 5119, 5120, 12345]) {
      assert.deepEqual(Buffer.concat([d.decrypt(Buffer.from(orig.subarray(0, s)), 0), d.decrypt(Buffer.from(orig.subarray(s)), s)]), whole);
    }
  }
  const payload = Buffer.from('ZWtleQ==,12345,2');
  const len = Buffer.alloc(4); len.writeUInt32BE(payload.length);
  assert.deepEqual(D.qmcEmbeddedKey(Buffer.concat([Buffer.alloc(20, 7), payload, len, Buffer.from('QTag')]), 1000), { ekey: 'ZWtleQ==', audioSize: 1000 - 8 - payload.length });
  assert.ok(D.looksEncrypted('https://a.example/F0M0abc.mflac?vkey=1'));
  assert.ok(!D.looksEncrypted('https://a.example/a.flac'));
});

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (t: string, ...p: Buffer[]) => { const body = Buffer.concat(p); return Buffer.concat([u32(body.length + 8), Buffer.from(t), body]); };
const ctr = (key: Buffer, iv: Buffer, d: Buffer) => { const v = Buffer.alloc(16); iv.copy(v); return crypto.createCipheriv('aes-128-ctr', key, v).update(d); };

test('qishui whole and streaming', () => {
  const key = crypto.randomBytes(16);
  for (const sub of [false, true]) {
    const samples = [73, 19, 517].map((n) => crypto.randomBytes(n));
    const tenc = Buffer.alloc(8); tenc[7] = 8;
    const enca = box('enca', Buffer.alloc(28), box('sinf', box('frma', Buffer.from('fLaC')), box('schi', box('tenc', tenc))));
    const senc: Buffer[] = [u32(sub ? 2 : 0), u32(samples.length)];
    const mdat: Buffer[] = [];
    for (const s of samples) {
      const iv = crypto.randomBytes(8);
      senc.push(iv);
      if (sub) {
        senc.push(u16(2), u16(3), u32(5), u16(2), u32(s.length - 10));
        const c = ctr(key, iv, Buffer.concat([s.subarray(3, 8), s.subarray(10)]));
        mdat.push(s.subarray(0, 3), c.subarray(0, 5), s.subarray(8, 10), c.subarray(5));
      } else mdat.push(ctr(key, iv, s));
    }
    const stbl = box('stbl', box('stsd', u32(0), u32(1), enca), box('stsz', u32(0), u32(0), u32(3), ...samples.map((s) => u32(s.length))), box('senc', ...senc));
    const head = Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', box('trak', box('mdia', box('minf', stbl))))]);
    const file = Buffer.concat([head, box('mdat', ...mdat)]);
    const out = D.decryptQishui(file, key);
    assert.deepEqual(out.subarray(head.length + 8), Buffer.concat(samples));
    assert.ok(out.includes('fLaC') && !out.includes('enca'));
    assert.equal(typeof D.qishuiStream(file.subarray(0, 40), key), 'number');
    const dec = D.qishuiStream(file.subarray(0, head.length + 8), key) as D.QishuiDecryptor;
    const parts: Buffer[] = [];
    for (let o = 0; o < file.length; o += 13) parts.push(dec.decrypt(Buffer.from(file.subarray(o, o + 13)), o));
    assert.deepEqual(Buffer.concat(parts), out);
  }
  const plain = Buffer.from('1' + key.toString('hex') + 'x');
  const enc = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i++) {
    let bits = 0; for (let x = i; x; x >>= 1) bits += x & 1;
    const prev = i < 2 ? [0xfa, 0x55][i] : enc[i - 2];
    enc[i] = ((plain[i] + bits + 21) % 255) ^ prev;
  }
  const auth = Buffer.concat([Buffer.from([enc[0] ^ enc[1] ^ 48]), enc]).toString('base64');
  assert.deepEqual(D.qishuiKey(auth), key);
});

test('sniff', () => {
  assert.equal(D.sniffAudio(Buffer.from('fLaC....')), 'flac');
  assert.equal(D.sniffAudio(Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 2, 0, 0]), Buffer.from('fLaC')])), 'flac');
  assert.equal(D.sniffAudio(Buffer.from([0xff, 0xfb, 0x90])), 'mp3');
  assert.equal(D.sniffAudio(Buffer.from('<html>')), null);
});

test('matching and models', () => {
  const t = { title: '晴天', artists: ['周杰伦'], durationMs: 269000 };
  const list = [{ title: '晴天 (Live)', artists: ['周杰伦'], durationMs: 269000 }, { title: '晴天', artists: ['周杰伦'], durationMs: 270000 }, { title: '晴天', artists: ['别人'], durationMs: 269000 }];
  assert.equal(bestMatch(t, list, (x) => x), list[1]);
  const s = toSong({ id: '1', title: 'a', artists: [{ id: '9', name: 'b' }], album: { id: '3', name: 'c' }, durationMs: 1000, data: { k: 1 } }, 'src')!;
  assert.equal(s.albumId, '3');
  const j: any = songJSON(s);
  assert.equal(j.id, '1');
  assert.equal(j.data.k, 1);
  const r = buildReport([{ key: 'src:1', at: Date.now(), ms: 60000 }], { 'src:1': s }, 7);
  assert.equal(r.plays, 1);
  assert.equal(r.days.length, 7);
});

test('manifest and archive', () => {
  const m = JSON.parse(fs.readFileSync('tests/fixtures/sample/plugin.json', 'utf8'));
  validateManifest(m);
  assert.ok(allowsHost(m, 'itunes.apple.com'));
  assert.ok(!allowsHost(m, 'evil.com'));
  assert.ok(satisfies('0.1.7', '>=0.1.0'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coda-t-'));
  extractArchive(Buffer.from(zipSync({ 'p/plugin.json': strToU8('{}'), 'p/index.js': strToU8('1') })), dir);
  assert.ok(fs.existsSync(path.join(dir, 'index.js')));
  assert.throws(() => extractArchive(Buffer.from(zipSync({ 'plugin.json': strToU8('{}'), '../x': strToU8('1') })), dir));
  fs.rmSync(dir, { recursive: true });
});

test('ciphers', () => {
  const base = { iv: Buffer.alloc(0), padding: true, aad: Buffer.alloc(0), tag: Buffer.alloc(0) };
  for (const [algorithm, mode, k, iv] of [['aes', 'cbc', 16, 16], ['aes', 'ecb', 32, 0], ['aes', 'gcm', 16, 12], ['des', 'ecb', 8, 0], ['3des', 'cbc', 24, 8]] as const) {
    const o = { ...base, algorithm, mode, key: Buffer.alloc(k, 1), iv: Buffer.alloc(iv, 2) };
    const e = cipher(Buffer.from('hello world'), { ...o, encrypt: true });
    assert.equal(cipher(e, { ...o, encrypt: false }).toString(), 'hello world');
  }
});
