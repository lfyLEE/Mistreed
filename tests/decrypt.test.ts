import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import * as decrypt from '../src/main/decrypt';
import {
  QmcDecryptor,
  audioHeaders,
  decryptAudioFile,
  decryptLyrics,
  decryptQishui,
  findQmcKey,
  looksEncrypted,
  lrcxFactors,
  lrcxWordTiming,
  qishuiKey,
  qmcEmbeddedKey,
  schemes,
  sniffAudio,
} from '../src/main/decrypt';
import { deriveKey, simpleKey } from '../src/main/decrypt/qmc';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// MARK: fixtures

function teaEncrypt(payload: Buffer, key: Buffer): Buffer {
  const k = [0, 4, 8, 12].map((i) => key.readUInt32BE(i));
  const padding = (8 - ((payload.length + 10) % 8)) % 8;
  const plain = Buffer.concat([Buffer.from([padding]), Buffer.alloc(padding + 2, 0x11), payload, Buffer.alloc(7)]);
  const out = Buffer.alloc(plain.length);
  let prevCipher = Buffer.alloc(8);
  let prevMix = Buffer.alloc(8);
  for (let offset = 0; offset < plain.length; offset += 8) {
    const mix = Buffer.alloc(8);
    for (let i = 0; i < 8; i++) mix[i] = plain[offset + i] ^ prevCipher[i];
    let v0 = mix.readUInt32BE(0);
    let v1 = mix.readUInt32BE(4);
    let sum = 0;
    for (let r = 0; r < 16; r++) {
      sum = (sum + 0x9e3779b9) >>> 0;
      v0 = (v0 + ((((v1 << 4) + k[0]) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k[1]) >>> 0))) >>> 0;
      v1 = (v1 + ((((v0 << 4) + k[2]) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k[3]) >>> 0))) >>> 0;
    }
    const block = Buffer.alloc(8);
    block.writeUInt32BE(v0, 0);
    block.writeUInt32BE(v1, 4);
    for (let i = 0; i < 8; i++) block[i] ^= prevMix[i];
    block.copy(out, offset);
    prevCipher = block;
    prevMix = mix;
  }
  return out;
}

function makeKey(length: number): Buffer {
  return Buffer.from(Array.from({ length }, (_, i) => ((i * 37 + 11) % 255) + 1));
}

function makeEkey(key: Buffer): string {
  const simple = simpleKey();
  const teaKey = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    teaKey[i * 2] = simple[i];
    teaKey[i * 2 + 1] = key[i];
  }
  return Buffer.concat([key.subarray(0, 8), teaEncrypt(key.subarray(8), teaKey)]).toString('base64');
}

function makeV2Ekey(ekey: string): string {
  const inner = teaEncrypt(teaEncrypt(Buffer.from(ekey), Buffer.from('**#!(#$%&^a1cZ,T')), Buffer.from('386ZJY!@#*$%^&)('));
  return Buffer.concat([Buffer.from('QQMusic EncV2,Key:'), inner]).toString('base64');
}

function qtag(ekey: string): Buffer {
  const payload = Buffer.from(`${ekey},12345,2`);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.length);
  return Buffer.concat([payload, size, Buffer.from('QTag')]);
}

function makePlayAuth(key: Buffer): string {
  const plain = Buffer.from(`1${key.toString('hex')}x`);
  const encoded = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i++) {
    const previous = i < 2 ? [0xfa, 0x55][i] : encoded[i - 2];
    const bits = i.toString(2).split('1').length - 1;
    encoded[i] = ((plain[i] + bits + 21) % 255) ^ previous;
  }
  return Buffer.concat([Buffer.from([48 ^ encoded[0] ^ encoded[1]]), encoded]).toString('base64');
}

const be32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
};
const be16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v);
  return b;
};
const box = (type: string, ...payload: Buffer[]) => {
  const body = Buffer.concat(payload);
  return Buffer.concat([be32(8 + body.length), Buffer.from(type), body]);
};
function aesCtr(key: Buffer, iv: Buffer, input: Buffer): Buffer {
  const full = Buffer.alloc(16);
  iv.copy(full);
  return createCipheriv('aes-128-ctr', key, full).update(input);
}

function buildQishui(key: Buffer, ivLength: number, samples: Buffer[], subsamples?: [number, number][][]) {
  const tenc = Buffer.alloc(8);
  tenc[7] = ivLength;
  const sinf = box('sinf', box('frma', Buffer.from('fLaC')), box('schi', box('tenc', tenc)));
  const header = Buffer.alloc(28);
  header[17] = 2;
  const senc: Buffer[] = [be32(subsamples ? 2 : 0), be32(samples.length)];
  const mdat: Buffer[] = [];
  samples.forEach((sample, i) => {
    const iv = Buffer.from(Array.from({ length: ivLength }, (_, b) => (i * 17 + b * 31 + 5) & 0xff));
    senc.push(iv);
    const subs = subsamples?.[i];
    if (!subs) {
      mdat.push(aesCtr(key, iv, sample));
      return;
    }
    senc.push(be16(subs.length));
    let cursor = 0;
    const parts: Buffer[] = [];
    for (const [clear, enc] of subs) {
      senc.push(be16(clear), be32(enc));
      cursor += clear;
      parts.push(sample.subarray(cursor, cursor + enc));
      cursor += enc;
    }
    const cipher = aesCtr(key, iv, Buffer.concat(parts));
    cursor = 0;
    let used = 0;
    for (const [clear, enc] of subs) {
      mdat.push(sample.subarray(cursor, cursor + clear));
      cursor += clear;
      mdat.push(cipher.subarray(used, used + enc));
      used += enc;
      cursor += enc;
    }
    mdat.push(sample.subarray(cursor));
  });
  const stsz = box('stsz', be32(0), be32(0), be32(samples.length), ...samples.map((s) => be32(s.length)));
  const file = (codec: string, media: Buffer) =>
    Buffer.concat([
      box('ftyp', Buffer.from('isom'), be32(0), Buffer.from('isom')),
      box('moov', box('trak', box('mdia', box('minf', box('stbl', box('stsd', be32(0), be32(1), box(codec, header, sinf)), stsz, box('senc', ...senc)))))),
      box('mdat', media),
      box('free', Buffer.from('tail-box')),
    ]);
  return { encrypted: file('enca', Buffer.concat(mdat)), expected: file('fLaC', Buffer.concat(samples)) };
}

const pattern = (n: number, m: number, a: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * m + a) & 0xff));

// MARK: entry

test('index exports exactly the public API', () => {
  assert.deepEqual(Object.keys(decrypt).sort(), [
    'QishuiDecryptor', 'QmcDecryptor', 'audioHeaders', 'decryptAudioFile', 'decryptLyrics', 'decryptQishui', 'findQmcKey',
    'looksEncrypted', 'lrcxFactors', 'lrcxWordTiming', 'qishuiKey', 'qishuiStream', 'qmcEmbeddedKey', 'schemes', 'sniffAudio',
  ]);
  assert.deepEqual(schemes, { audio: ['qmc', 'qishui'], lyrics: ['qrc', 'krc', 'lrcx'] });
});

// MARK: lyrics

test('krc round trip', () => {
  const text = '[id:$00000000]\n[0,1000]<0,500,0>你<500,500,0>好';
  const key = [0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69];
  const body = Buffer.from(deflateSync(Buffer.from(text)).map((b, i) => b ^ key[i % key.length]));
  const payload = Buffer.concat([Buffer.from('krc1'), body]).toString('base64');
  assert.equal(decryptLyrics('krc', payload), text);
});

test('qrc decodes the synthetic QQ fixture', () => {
  // From Coda Tests/CodaCoreTests/AlternativeLyricsTests.swift; no song data.
  const encrypted =
    '0C8D67DD3E549974B64ED2680459F13881AA15D10DB4CC8324B86311D0D741BD6AF5D8724F2B7571B2B2BF976BE395E454A23CCB367E464B21D3E3D96109C4A83E6466F98A1F73E1B6B981815534BDDC730599B49A3FACF542101A9E03D39F52BC5BC91DE2D9553D76B29D2964581A063A6C4249DCE21EBC0C13186BFEF3E82B5B64C3F85E586BD054CD1A15F71393630958584CB8CA0617A11B8B6B99215619';
  assert.equal(decryptLyrics('qrc', encrypted), '[10000,2000]Hello (10000,500)world(10500,1500)\n[12000,1000]Again(12000,1000)');
});

test('bad payloads and unknown schemes throw', () => {
  assert.throws(() => decryptLyrics('krc', 'bm90LWtyYw=='), /无法解密的内容（krc）/);
  assert.throws(() => decryptLyrics('qrc', 'zz'), /无法解密的内容（qrc）/);
  assert.throws(() => decryptLyrics('rot13', 'x'), /不支持的解密方案：rot13/);
});

test('lrcx timing', () => {
  assert.equal(lrcxFactors('[kuwo:013]\n[00:01.00]<10,2>a'), 11);
  assert.equal(lrcxFactors('[ti:x]'), 11);
  assert.equal(lrcxFactors('[kuwo:027]'), 23);
  assert.deepEqual(lrcxWordTiming(300, 100, 11), { start: 200, duration: 100 });
  assert.deepEqual(lrcxWordTiming(-7, 0, 11), { start: 3, duration: 3 });
  assert.equal(lrcxWordTiming(1, 1, 10), null);
});

// MARK: QMC

test('derives the simple key as QQ Music does', () => {
  assert.deepEqual([...simpleKey()], [0x69, 0x56, 0x46, 0x38, 0x2b, 0x20, 0x15, 0x0b]);
  assert.throws(() => new QmcDecryptor('c2hvcnQ='), /加密文件的密钥无效/);
  const key = makeKey(128);
  const ekey = makeEkey(key);
  assert.deepEqual(deriveKey(ekey), key);
  assert.deepEqual(deriveKey(makeV2Ekey(ekey)), key);
});

// Keystream produced by the Swift QMCDecryptor for makeKey(length).
const QMC_VECTORS: Record<number, Record<number, string>> = {
  128: { 0: 'eefb41382ecb43ba08cf', 120: '08ba43cb2e3841fbeefb', 5110: '02cf08ba43cb2e3841fb', 32760: '08ba43cb2e3841fbfb41', 39990: 'cf08ba43cb2e3841fbee' },
  512: { 0: '3147ec6cf955d1632131', 120: '7d7d876ea593428d765f', 5110: 'fe8807d1ca29c4851078', 32760: '4e9bea3a2aaab88c6466', 39990: 'e37b537fe066df56f4ac' },
};

for (const length of [128, 512]) {
  test(`qmc ${length}-byte key matches Swift and decrypts any range`, () => {
    const decryptor = new QmcDecryptor(makeEkey(makeKey(length)));
    const stream = decryptor.decrypt(Buffer.alloc(40000), 0);
    for (const [offset, hex] of Object.entries(QMC_VECTORS[length])) {
      assert.equal(stream.subarray(Number(offset), Number(offset) + 10).toString('hex'), hex);
    }
    const original = pattern(20000, 31, 0);
    const whole = Buffer.from(original);
    assert.equal(decryptor.decrypt(whole, 0), whole);
    assert.notDeepEqual(whole, original);
    for (const split of [1, 127, 128, 5119, 5120, 5121, 12345]) {
      const head = decryptor.decrypt(Buffer.from(original.subarray(0, split)), 0);
      const tail = decryptor.decrypt(Buffer.from(original.subarray(split)), split);
      assert.deepEqual(Buffer.concat([head, tail]), whole);
    }
    assert.deepEqual(decryptor.decrypt(whole, 0), original);
  });
}

test('reads a key from the end of the file', () => {
  const trailer = qtag('ZWtleQ==');
  assert.deepEqual(qmcEmbeddedKey(Buffer.concat([Buffer.alloc(20, 7), trailer]), 1000), { ekey: 'ZWtleQ==', audioSize: 1000 - trailer.length });
  assert.equal(qmcEmbeddedKey(Buffer.concat([Buffer.alloc(12), Buffer.from('STag')]), 16), null);
  const ekey = makeEkey(makeKey(128));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(ekey.length);
  assert.deepEqual(qmcEmbeddedKey(Buffer.concat([Buffer.alloc(10), Buffer.from(ekey), size]), 5000), { ekey, audioSize: 5000 - 4 - ekey.length });
  assert.equal(qmcEmbeddedKey(Buffer.alloc(64), 64), null);
});

test('decryptAudioFile decrypts qmc and drops the trailer', () => {
  const ekey = makeEkey(makeKey(512));
  const audio = Buffer.concat([Buffer.from('fLaC'), pattern(9000, 7, 3)]);
  const file = Buffer.concat([new QmcDecryptor(ekey).decrypt(Buffer.from(audio), 0), qtag(ekey)]);
  const before = Buffer.from(file);
  const result = decryptAudioFile(file, 'qmc', ekey);
  assert.equal(result.ext, 'flac');
  assert.deepEqual(result.data, audio);
  assert.deepEqual(file, before);
  assert.throws(() => decryptAudioFile(Buffer.alloc(0), 'qmc', ekey), /加密文件为空/);
  assert.throws(() => decryptAudioFile(new QmcDecryptor(ekey).decrypt(Buffer.from('not audio'), 0), 'qmc', ekey), /密钥可能不对/);
});

// MARK: Qishui

test('qishui key from play_auth', () => {
  const key = pattern(16, 23, 9);
  assert.deepEqual(qishuiKey(makePlayAuth(key)), key);
  assert.throws(() => qishuiKey('playAuthToken'), /音频解密失败/);
});

for (const ivLength of [8, 16]) {
  test(`qishui whole-file decryption with ${ivLength}-byte IVs`, () => {
    const key = pattern(16, 5, 1);
    const samples = [pattern(73, 13, 1), pattern(19, 29, 7), pattern(517, 41, 3), pattern(128, 53, 9)];
    const { encrypted, expected } = buildQishui(key, ivLength, samples);
    assert.deepEqual(decryptQishui(encrypted, key), expected);
    const result = decryptAudioFile(encrypted, 'qishui', makePlayAuth(key));
    assert.equal(result.ext, 'm4a');
    assert.deepEqual(result.data, expected);
    assert.throws(() => decryptQishui(encrypted.subarray(0, encrypted.length - 3), key), /音频解密失败/);
  });
}

test('qishui subsample encryption', () => {
  const key = pattern(16, 3, 2);
  const { encrypted, expected } = buildQishui(key, 8, [pattern(120, 19, 2), pattern(260, 37, 5)], [
    [[5, 19], [3, 37], [11, 23]],
    [[0, 17], [14, 65], [9, 48]],
  ]);
  assert.deepEqual(decryptQishui(encrypted, key), expected);
});

// MARK: containers and addresses

test('sniffs audio containers', () => {
  const tag = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, 20]), Buffer.alloc(20)]);
  const flac = Buffer.concat([Buffer.from('fLaC'), Buffer.from([0, 0, 0, 34]), Buffer.alloc(34)]);
  assert.equal(sniffAudio(Buffer.concat([tag, flac])), 'flac');
  assert.equal(sniffAudio(Buffer.concat([tag, Buffer.from([0xff, 0xfb, 0x90, 0])])), 'mp3');
  assert.equal(sniffAudio(Buffer.from('ID3')), 'mp3');
  assert.equal(sniffAudio(Buffer.from([0xff, 0xf1, 0x50])), 'aac');
  assert.equal(sniffAudio(Buffer.from([0xff, 0xfb, 0x90])), 'mp3');
  assert.equal(sniffAudio(box('ftyp', Buffer.from('isom'))), 'm4a');
  assert.equal(sniffAudio(Buffer.from('OggS')), 'ogg');
  assert.equal(sniffAudio(Buffer.from('RIFF')), 'wav');
  assert.equal(sniffAudio(Buffer.from('{"code":403}')), null);
});

test('encrypted addresses and headers', () => {
  assert.equal(looksEncrypted('https://a.example/F0M0abc.mflac?vkey=1'), true);
  assert.equal(looksEncrypted('https://a.example/x.MGG1'), true);
  assert.equal(looksEncrypted('https://a.example/a.flac'), false);
  assert.deepEqual(audioHeaders('https://dl.stream.qqmusic.qq.com/a.mflac'), { Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' });
  assert.deepEqual(audioHeaders('https://a.example/a.mflac'), {});
});

test('findQmcKey prefers the ekey query parameter', async () => {
  globalThis.fetch = (async () => assert.fail('no request expected')) as typeof fetch;
  assert.equal(await findQmcKey('https://a.example/a.mflac?vkey=1&EKey=ab+c%2Fd=='), 'ab+c/d==');
});

test('findQmcKey reads the embedded tail', async () => {
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    assert.equal((init.headers as Record<string, string>).Range, 'bytes=-1024');
    return new Response(new Uint8Array(qtag('ZWtleQ==')), { status: 206, headers: { 'Content-Range': 'bytes 0-999/1000' } });
  }) as typeof fetch;
  assert.equal(await findQmcKey('https://a.example/F0M0abc.mflac'), 'ZWtleQ==');
});

test('findQmcKey falls back to the QQ lookup', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(url);
    if (calls.length === 1) return new Response(new Uint8Array(16), { status: 206, headers: { 'Content-Range': 'bytes 0-15/16' } });
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body.ekey.param.finfo, [{ filename: 'F0M0abc.mflac', mid: 'abc' }]);
    assert.equal(body.ekey.method, 'GetEkey');
    return Response.json({ ekey: { data: { ekeyinfo: [{ ekey: 'fromQQ' }] } } });
  }) as typeof fetch;
  assert.equal(await findQmcKey('https://dl.stream.qqmusic.qq.com/F0M0abc.mflac?vkey=1'), 'fromQQ');
  assert.equal(calls[1], 'https://u.y.qq.com/cgi-bin/musicu.fcg');
  globalThis.fetch = (async () => new Response('', { status: 200 })) as typeof fetch;
  assert.equal(await findQmcKey('https://a.example/F0M0abc.mflac'), null);
});
