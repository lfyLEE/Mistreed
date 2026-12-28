// SPDX-License-Identifier: AGPL-3.0-or-later
// Swift adaptation of libresoda 5edd2ff, src/soda/crypto.rs (AGPL-3.0-or-later).
// Attribution and corresponding source are listed in ThirdPartyNotices/Qishui-API.md.
// Ported to TypeScript for Mistreed.

import { createDecipheriv } from 'node:crypto';
import { strictBase64 } from './bytes';

const failure = () => new Error('音频解密失败');

function popcount(value: number): number {
  let count = 0;
  for (let v = value; v; v &= v - 1) count++;
  return count;
}

export function qishuiKey(playAuth: string): Buffer {
  const data = strictBase64(playAuth.trim());
  if (!data || data.length < 3) throw failure();
  const padding = (data[0] ^ data[1] ^ data[2]) - 48;
  if (padding < 0 || padding > data.length - 2) throw failure();
  const encoded = data.subarray(1, data.length - padding);
  const prefix = [0xfa, 0x55];
  const decoded = Buffer.alloc(encoded.length);
  for (let index = 0; index < encoded.length; index++) {
    const previous = index < 2 ? prefix[index] : encoded[index - 2];
    const value = (encoded[index] ^ previous) - popcount(index) - 21;
    decoded[index] = value < 0 ? value + 255 : value;
  }
  const head = String.fromCharCode(decoded[0]);
  if (!/^[0-9a-zA-Z]$/.test(head)) throw failure();
  const skip = parseInt(head, 36);
  if (decoded.length - skip !== 33) throw failure();
  const hex = decoded.toString('latin1', 1, 33);
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw failure();
  return Buffer.from(hex, 'hex');
}

interface Box {
  type: string;
  start: number;
  payload: number;
  end: number;
}

const size = (box: Box) => box.end - box.payload;

function boxes(bytes: Buffer, from: number, to: number): Box[] {
  const result: Box[] = [];
  let cursor = from;
  while (cursor < to) {
    const remaining = to - cursor;
    if (remaining < 8 || result.length >= 8192) throw failure();
    let length = bytes.readUInt32BE(cursor);
    const header = length === 1 ? 16 : 8;
    if (length === 1) {
      if (remaining < header) throw failure();
      const wide = bytes.readBigUInt64BE(cursor + 8);
      if (wide > BigInt(remaining)) throw failure();
      length = Number(wide);
    } else if (length === 0) {
      length = remaining;
    }
    if (length < header || length > remaining) throw failure();
    const end = cursor + length;
    result.push({ type: bytes.toString('latin1', cursor + 4, cursor + 8), start: cursor, payload: cursor + header, end });
    cursor = end;
  }
  return result;
}

const childrenOf = (bytes: Buffer, box: Box) => boxes(bytes, box.payload, box.end);
const find = (list: Box[], type: string) => list.find((box) => box.type === type);

function sampleTable(bytes: Buffer, movie: Box): Box {
  let current = movie;
  for (const type of ['trak', 'mdia', 'minf', 'stbl']) {
    const box = find(childrenOf(bytes, current), type);
    if (!box) throw failure();
    current = box;
  }
  return current;
}

interface Sample { start: number; size: number; iv: Buffer; subs: [number, number][] }

function layout(bytes: Buffer, key: Buffer, media: { payload: number; end: number | null }) {
  const movie = find(boxes(bytes, 0, bytes.length), 'moov');
  if (!movie || key.length !== 16) throw failure();
  const table = sampleTable(bytes, movie);
  const children = childrenOf(bytes, table);
  const movieChildren = childrenOf(bytes, movie);
  const sizes = find(children, 'stsz');
  if (!sizes || size(sizes) < 12) throw failure();
  const description = find(children, 'stsd');
  if (!description || size(description) < 8) throw failure();
  const encryption = find([...children, ...movieChildren], 'senc');
  if (!encryption || size(encryption) < 8) throw failure();

  const sizeOffset = sizes.payload;
  const fixedSize = bytes.readUInt32BE(sizeOffset + 4);
  const sampleCount = bytes.readUInt32BE(sizeOffset + 8);
  let info = encryption.payload;
  const flags = bytes.readUInt32BE(info) & 0x00ffffff;
  if (
    (flags & ~2) !== 0 ||
    sampleCount <= 0 ||
    sampleCount > 4_194_304 ||
    sampleCount !== bytes.readUInt32BE(info + 4) ||
    (fixedSize === 0 && sampleCount > Math.floor((size(sizes) - 12) / 4))
  ) {
    throw failure();
  }
  info += 8;

  const entries = boxes(bytes, description.payload + 8, description.end);
  const entry = find(entries, 'enca');
  if (!entry || size(entry) < 28) throw failure();
  const entryChildren = boxes(bytes, entry.payload + 28, entry.end);
  const protection = find([...entryChildren, ...children], 'sinf');
  const protectionChildren = protection ? childrenOf(bytes, protection) : [];
  const format = [...protectionChildren, ...entryChildren].find((box) => box.type === 'frma' && size(box) >= 4);
  const original = format ? bytes.subarray(format.payload, format.payload + 4) : Buffer.from('mp4a');
  const scheme = find(protectionChildren, 'schi');
  const trackEncryption = scheme ? find(childrenOf(bytes, scheme), 'tenc') : undefined;
  const ivLength = trackEncryption && size(trackEncryption) >= 8 ? bytes[trackEncryption.payload + 7] : 8;
  if ((ivLength !== 8 && ivLength !== 16) || sampleCount > Math.floor((encryption.end - info) / ivLength)) throw failure();

  const samples: Sample[] = [];
  let position = media.payload;
  for (let sample = 0; sample < sampleCount; sample++) {
    const sampleSize = fixedSize > 0 ? fixedSize : bytes.readUInt32BE(sizeOffset + 12 + sample * 4);
    if (sampleSize <= 0 || (media.end !== null && sampleSize > media.end - position) || ivLength > encryption.end - info) throw failure();
    const iv = Buffer.alloc(16);
    bytes.copy(iv, 0, info, info + ivLength);
    info += ivLength;
    const subs: [number, number][] = [];
    if (flags & 2) {
      if (encryption.end - info < 2) throw failure();
      const count = bytes.readUInt16BE(info);
      info += 2;
      if (count > Math.floor((encryption.end - info) / 6)) throw failure();
      let covered = 0;
      for (let i = 0; i < count; i++) {
        const clear = bytes.readUInt16BE(info);
        const encrypted = bytes.readUInt32BE(info + 2);
        info += 6;
        covered += clear + encrypted;
        if (covered > sampleSize) throw failure();
        subs.push([clear, encrypted]);
      }
      if (!count) subs.push([sampleSize, 0]);
    }
    samples.push({ start: position, size: sampleSize, iv, subs });
    position += sampleSize;
  }
  if ((media.end !== null && position !== media.end) || info !== encryption.end) throw failure();
  return { samples, typeOffset: entry.start + 4, codec: Buffer.from(original), mediaStart: media.payload, mediaEnd: position };
}

/** Decrypts any range of a Qishui MP4 and restores its original sample entry type. */
export class QishuiDecryptor {
  private readonly plan: ReturnType<typeof layout>;

  constructor(header: Buffer, private readonly key: Buffer, mediaStart: number, mediaEnd: number | null) {
    this.plan = layout(header, key, { payload: mediaStart, end: mediaEnd });
  }

  private ctr(buf: Buffer, at: number, len: number, iv: Buffer, streamPos: number) {
    if (len <= 0) return;
    const counter = Buffer.from(iv);
    let carry = Math.floor(streamPos / 16);
    for (let i = 15; carry > 0 && i >= 0; i--) {
      const sum = counter[i] + (carry % 256);
      counter[i] = sum & 0xff;
      carry = Math.floor(carry / 256) + (sum >> 8);
    }
    const c = createDecipheriv('aes-128-ctr', this.key, counter);
    const skip = streamPos & 15;
    if (skip) c.update(Buffer.alloc(skip));
    c.update(buf.subarray(at, at + len)).copy(buf, at);
  }

  decrypt(buf: Buffer, offset: number): Buffer {
    const { samples, typeOffset, codec, mediaStart, mediaEnd } = this.plan;
    const end = offset + buf.length;
    for (let p = Math.max(offset, typeOffset); p < Math.min(end, typeOffset + 4); p++) buf[p - offset] = codec[p - typeOffset];
    const lo = Math.max(offset, mediaStart);
    const hi = Math.min(end, mediaEnd);
    if (lo >= hi) return buf;
    let a = 0, b = samples.length;
    while (a < b) { const m = (a + b) >> 1; if (samples[m].start + samples[m].size <= lo) a = m + 1; else b = m; }
    for (let i = a; i < samples.length && samples[i].start < hi; i++) {
      const s = samples[i];
      const sl = Math.max(lo, s.start), sh = Math.min(hi, s.start + s.size);
      if (!s.subs.length) { this.ctr(buf, sl - offset, sh - sl, s.iv, sl - s.start); continue; }
      let cur = s.start, stream = 0;
      for (const [clear, locked] of s.subs) {
        cur += clear;
        if (locked > 0) {
          const el = Math.max(sl, cur), eh = Math.min(sh, cur + locked);
          if (el < eh) this.ctr(buf, el - offset, eh - el, s.iv, stream + (el - cur));
          cur += locked; stream += locked;
        }
        if (cur >= sh) break;
      }
    }
    return buf;
  }
}

/** Decrypts a whole Qishui MP4 and restores its original sample entry type. */
export function decryptQishui(file: Buffer, key: Buffer): Buffer {
  const media = find(boxes(file, 0, file.length), 'mdat');
  if (!media) throw failure();
  return new QishuiDecryptor(file, key, media.payload, media.end).decrypt(Buffer.from(file), 0);
}

/** Builds a streaming decryptor from a fast-start prefix, or reports how many bytes are needed. */
export function qishuiStream(prefix: Buffer, key: Buffer): QishuiDecryptor | number | null {
  let c = 0, moovEnd = -1;
  while (c + 8 <= prefix.length) {
    const raw = prefix.readUInt32BE(c);
    const header = raw === 1 ? 16 : 8;
    if (c + header > prefix.length) return c + 16;
    const length = raw === 1 ? Number(prefix.readBigUInt64BE(c + 8)) : raw;
    const type = prefix.toString('latin1', c + 4, c + 8);
    if (type === 'mdat') {
      if (moovEnd < 0) return null;
      try { return new QishuiDecryptor(prefix.subarray(0, moovEnd), key, c + header, raw === 0 ? null : c + length); } catch { return null; }
    }
    if (length < header) return null;
    if (type === 'moov') moovEnd = c + length;
    c += length;
    if (c > 4 * 1024 * 1024) return null;
  }
  return c + 64;
}
