import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import * as D from './decrypt';
import { dataPath, ensureDir } from './store';
import type { Quality } from '../shared/types';

export const AUDIO_UA = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.100 Safari/537.36';

/** Plugins probe plain streams with the agent the original macOS host sends. */
export const NATIVE_AUDIO_UA = 'Coda/1 CFNetwork/1568.100.1 Darwin/24.0.0';

export interface StreamSpec {
  /** Plain plugin stream: fetched the way the original host's player does. */
  native?: boolean;
  url: string;
  encryption?: { scheme: 'qmc' | 'qishui'; key: string };
  wholeFile?: boolean;
  format?: string;
  file?: string;
  cacheKey?: { key: string; quality?: Quality; sourceId: string; sourceName: string };
}

export function splitFragment(address: string): { url: string; encryption?: StreamSpec['encryption'] } {
  const i = address.indexOf('#');
  if (i < 0) return { url: address };
  const frag = address.slice(i + 1);
  const url = address.slice(0, i);
  const m = /^(coda-ekey|coda-spade)=(.*)$/.exec(frag);
  if (!m) return { url };
  return { url, encryption: { scheme: m[1] === 'coda-ekey' ? 'qmc' : 'qishui', key: decodeURIComponent(m[2]) } };
}

export async function withKey(spec: StreamSpec): Promise<StreamSpec> {
  if (spec.encryption?.key) {
    if (spec.encryption.scheme === 'qishui') D.qishuiKey(spec.encryption.key);
    else new D.QmcDecryptor(spec.encryption.key);
    return spec;
  }
  if (spec.encryption?.scheme === 'qmc' || D.looksEncrypted(spec.url)) {
    const key = await D.findQmcKey(spec.url);
    if (!key) throw new Error('找不到加密音频的密钥');
    return { ...spec, encryption: { scheme: 'qmc', key } };
  }
  return { ...spec, encryption: undefined };
}

export function headersFor(spec: StreamSpec): Record<string, string> {
  if (spec.native && !spec.encryption) return { 'user-agent': NATIVE_AUDIO_UA, accept: '*/*' };
  return { 'user-agent': AUDIO_UA, ...D.audioHeaders(spec.url) };
}

/** Opens a stream, retrying once with the other agent when a CDN refuses the first. */
async function openSpec(spec: StreamSpec, extra: Record<string, string> = {}, signal?: AbortSignal) {
  const headers = { ...headersFor(spec), ...extra };
  const res = await openStream(spec.url, headers, signal);
  if (res.statusCode !== 403) return res;
  res.resume();
  const other = headersFor({ ...spec, native: !spec.native, encryption: undefined });
  return openStream(spec.url, { ...other, ...extra }, signal);
}

export function inlineAudio(address: string): { data: Buffer; ext: string } | null {
  const m = /^data:audio\/([\w.+-]+);base64,/i.exec(address);
  if (!m) return null;
  const data = Buffer.from(address.slice(m[0].length), 'base64');
  if (!data.length) return null;
  const ext = D.sniffAudio(data.subarray(0, 64 * 1024)) || ({ mpeg: 'mp3', mp4: 'm4a' } as Record<string, string>)[m[1].toLowerCase()] || m[1].toLowerCase();
  return { data, ext };
}

const MIME: Record<string, string> = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', mp4: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', aac: 'audio/aac' };

export function openStream(address: string, headers: Record<string, string>, signal?: AbortSignal, hops = 0): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, { headers: { ...headers, 'accept-encoding': 'identity' }, signal }, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && hops < 8) {
        res.resume();
        resolve(openStream(new URL(res.headers.location, url).toString(), headers, signal, hops + 1));
        return;
      }
      resolve(res);
    });
    req.setTimeout(15000, () => req.destroy(new Error('音频连接超时')));
    req.on('error', reject);
  });
}

function totalSize(res: http.IncomingMessage): number {
  const cr = res.headers['content-range'];
  if (cr) { const t = Number(cr.split('/')[1]); if (t > 0) return t; }
  return Number(res.headers['content-length']) || 0;
}

export async function readHead(spec: StreamSpec, length = 4096): Promise<{ head: Buffer; size: number }> {
  const res = await openSpec(spec, { range: `bytes=0-${length - 1}` });
  const status = res.statusCode ?? 0;
  if (status >= 400) { res.resume(); throw new Error(`HTTP ${status}`); }
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of res) {
    chunks.push(c);
    n += c.length;
    if (n >= length) break;
  }
  res.destroy();
  const head = Buffer.concat(chunks).subarray(0, length);
  if (spec.encryption?.scheme === 'qmc') new D.QmcDecryptor(spec.encryption.key).decrypt(head, 0);
  return { head, size: totalSize(res) };
}

export function flacInfo(head: Buffer): { rate: number; bits: number; channels: number } | null {
  let o = 0;
  if (head.subarray(0, 3).toString() === 'ID3' && head.length > 10) o = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]);
  if (head.length < o + 22 || head.subarray(o, o + 4).toString() !== 'fLaC') return null;
  const b = o + 18;
  const rate = (head[b] << 12) | (head[b + 1] << 4) | (head[b + 2] >> 4);
  const channels = ((head[b + 2] >> 1) & 7) + 1;
  const bits = (((head[b + 2] & 1) << 4) | (head[b + 3] >> 4)) + 1;
  return { rate, bits, channels };
}

export function tierOf(head: Buffer, size: number, durationMs: number): { tier?: Quality; bitrate?: number; format: string | null } {
  const format = D.sniffAudio(head);
  const bitrate = size > 0 && durationMs > 0 ? Math.round((size * 8) / (durationMs / 1000)) : undefined;
  const f = flacInfo(head);
  if (f) return { format, bitrate, tier: f.bits > 16 || f.rate > 48000 ? 'hires' : 'lossless' };
  if (!bitrate) return { format };
  const kbps = (bitrate / 1000) * 0.95;
  const tier: Quality = kbps >= 700 ? 'lossless' : kbps >= 240 ? 'exhigh' : kbps >= 160 ? 'higher' : 'standard';
  return { format, bitrate, tier };
}

/** Downloads a whole stream and returns playable bytes. */
export async function fetchWhole(spec: StreamSpec, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<{ data: Buffer; ext: string }> {
  const inline = inlineAudio(spec.url);
  if (inline) { onProgress?.(inline.data.length, inline.data.length); return inline; }
  const s = await withKey(spec);
  const res = await openSpec(s, {}, signal);
  const status = res.statusCode ?? 0;
  if (status !== 200 && status !== 206) { res.resume(); throw new Error(`HTTP ${status}`); }
  const total = totalSize(res);
  const chunks: Buffer[] = [];
  let done = 0;
  for await (const c of res) {
    chunks.push(c);
    done += c.length;
    if (done > 1024 * 1024 * 1024) { res.destroy(); throw new Error('文件过大'); }
    onProgress?.(done, total);
  }
  if (total && done < total) throw new Error('下载中断');
  const raw = Buffer.concat(chunks);
  if (s.encryption) return D.decryptAudioFile(raw, s.encryption.scheme, s.encryption.key);
  const ext = D.sniffAudio(raw.subarray(0, 64 * 1024));
  if (!ext) throw new Error('返回的内容不是音频');
  return { data: raw, ext };
}

interface Entry { spec: StreamSpec; whole?: Promise<{ data: Buffer; ext: string }>; qishui?: Promise<D.QishuiDecryptor | null> }

async function qishuiStreamFor(spec: StreamSpec): Promise<D.QishuiDecryptor | null> {
  try {
    const key = D.qishuiKey(spec.encryption!.key);
    let { head } = await readHead(spec, 64 * 1024);
    for (let i = 0; i < 4; i++) {
      const r = D.qishuiStream(head, key);
      if (typeof r !== 'number') return r;
      if (r <= head.length) return null;
      head = (await readHead(spec, r)).head;
    }
  } catch {}
  return null;
}

export class MediaServer {
  private entries = new Map<string, Entry>();
  onCached?: (info: NonNullable<StreamSpec['cacheKey']>, file: string, ext: string) => void;
  cacheEnabled: () => boolean = () => true;

  register() {
    protocol.handle('coda-media', (req) => this.handle(req).catch((e) => new Response(String(e?.message ?? e), { status: 502 })));
  }

  add(spec: StreamSpec): { token: string; url: string } {
    const token = crypto.randomBytes(12).toString('hex');
    this.entries.set(token, { spec });
    while (this.entries.size > 24) this.entries.delete(this.entries.keys().next().value!);
    const ext = spec.file ? path.extname(spec.file).slice(1) : spec.format || 'mp3';
    return { token, url: `coda-media://stream/${token}.${ext}` };
  }

  private async handle(req: Request): Promise<Response> {
    const token = new URL(req.url).pathname.slice(1).split('.')[0];
    const entry = this.entries.get(token);
    if (!entry) return new Response('gone', { status: 404 });
    const range = req.headers.get('range');
    const spec = entry.spec;
    if (spec.file) return serveFile(spec.file, range);
    if (spec.encryption?.scheme === 'qishui') {
      entry.qishui ??= qishuiStreamFor(spec);
      const dec = await entry.qishui;
      if (dec) return this.proxy(entry, range, req.signal, dec);
    }
    if (spec.wholeFile || spec.encryption?.scheme === 'qishui') {
      entry.whole ??= fetchWhole(spec).then((r) => {
        if (spec.cacheKey && this.cacheEnabled()) {
          const tmp = path.join(ensureDir(dataPath('AudioCache', 'tmp')), `${token}.part`);
          fs.writeFileSync(tmp, r.data);
          this.onCached?.(spec.cacheKey, tmp, r.ext);
        }
        return r;
      });
      const { data, ext } = await entry.whole;
      return serveBuffer(data, ext, range);
    }
    return this.proxy(entry, range, req.signal);
  }

  private async proxy(entry: Entry, range: string | null, signal: AbortSignal, dec?: { decrypt(b: Buffer, o: number): Buffer }) {
    const spec = entry.spec;
    const res = await openSpec(spec, range ? { range } : {}, signal);
    const status = res.statusCode ?? 0;
    if (status >= 400) { res.resume(); return new Response(`HTTP ${status}`, { status }); }
    const cr = res.headers['content-range'];
    let offset = cr ? Number(/bytes (\d+)/.exec(cr)?.[1] ?? 0) : 0;
    const total = totalSize(res);
    const qmc = dec ?? (spec.encryption?.scheme === 'qmc' ? new D.QmcDecryptor(spec.encryption.key) : null);
    const out = new Headers({ 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' });
    if (cr) out.set('content-range', cr);
    if (res.headers['content-length']) out.set('content-length', String(res.headers['content-length']));

    // Cache only a response that covers the whole file from the start.
    let cacheFile: string | null = null;
    let cacheOut: fs.WriteStream | null = null;
    let written = 0;
    if (offset === 0 && total > 0 && spec.cacheKey && this.cacheEnabled()) {
      cacheFile = path.join(ensureDir(dataPath('AudioCache', 'tmp')), `${crypto.randomBytes(8).toString('hex')}.part`);
      cacheOut = fs.createWriteStream(cacheFile);
    }
    const iterator = res[Symbol.asyncIterator]();
    const first = await iterator.next();
    let pending: Buffer | null = first.done ? null : Buffer.from(first.value);
    if (pending && qmc) qmc.decrypt(pending, offset);
    const sniffed = pending && offset === 0 ? D.sniffAudio(pending) : null;
    const type = (sniffed && MIME[sniffed]) || (spec.format && MIME[spec.format]) || String(res.headers['content-type'] || 'audio/mpeg');
    out.set('content-type', type);
    const ext = sniffed || spec.format || 'mp3';

    const consume = (chunk: Buffer) => {
      offset += chunk.length;
      if (cacheOut) { cacheOut.write(chunk); written += chunk.length; }
      return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length);
    };
    const finishCache = (complete: boolean) => {
      if (!cacheOut || !cacheFile) return;
      const file = cacheFile;
      const stream = cacheOut;
      cacheOut = null;
      stream.end(() => {
        if (complete && written === total && spec.cacheKey) this.onCached?.(spec.cacheKey, file, ext);
        else fs.rm(file, { force: true }, () => {});
      });
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (pending) { const c = pending; pending = null; controller.enqueue(consume(c)); return; }
          const next = await iterator.next();
          if (next.done) { finishCache(true); controller.close(); return; }
          const c = qmc ? qmc.decrypt(Buffer.from(next.value), offset) : (next.value as Buffer);
          controller.enqueue(consume(c));
        } catch (e) { finishCache(false); controller.error(e); }
      },
      cancel() { finishCache(false); res.destroy(); },
    });
    return new Response(body, { status, headers: out });
  }
}

function parseRange(range: string | null, size: number) {
  const m = range && /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return null;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size) start = size - 1;
  if (end < start) end = start;
  return { start, end };
}

function serveBuffer(data: Buffer, ext: string, range: string | null) {
  const r = parseRange(range, data.length);
  const type = MIME[ext] ?? 'audio/mpeg';
  if (!r) return new Response(new Uint8Array(data), { headers: { 'content-type': type, 'content-length': String(data.length), 'accept-ranges': 'bytes' } });
  const part = data.subarray(r.start, r.end + 1);
  return new Response(new Uint8Array(part), { status: 206, headers: { 'content-type': type, 'content-length': String(part.length), 'content-range': `bytes ${r.start}-${r.end}/${data.length}`, 'accept-ranges': 'bytes' } });
}

function serveFile(file: string, range: string | null) {
  const size = fs.statSync(file).size;
  const type = MIME[path.extname(file).slice(1).toLowerCase()] ?? 'audio/mpeg';
  const r = parseRange(range, size) ?? { start: 0, end: size - 1 };
  const stream = Readable.toWeb(fs.createReadStream(file, r)) as ReadableStream;
  const headers: Record<string, string> = { 'content-type': type, 'content-length': String(r.end - r.start + 1), 'accept-ranges': 'bytes' };
  if (range) headers['content-range'] = `bytes ${r.start}-${r.end}/${size}`;
  return new Response(stream, { status: range ? 206 : 200, headers });
}
