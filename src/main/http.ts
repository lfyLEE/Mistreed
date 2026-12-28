import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

export interface HttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | null;
  timeout?: number;
  redirect?: 'follow' | 'manual' | 'error';
  allowRedirect?: (url: URL) => boolean;
  cookieFor?: (url: URL) => string | undefined;
  onCookies?: (cookies: string[], url: URL) => void;
  signal?: AbortSignal;
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  setCookies: string[];
  body: Buffer;
  redirected: boolean;
}

export function parseHttpUrl(address: string): URL {
  let url: URL;
  try { url = new URL(String(address).trim()); } catch { throw new Error('Invalid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Invalid URL');
  return url;
}

function once(url: URL, method: string, headers: Record<string, string>, body: Buffer | null, timeout: number, signal?: AbortSignal, maxBytes = 512 * 1024 * 1024) {
  return new Promise<{ status: number; statusText: string; headers: Record<string, string>; setCookies: string[]; body: Buffer }>((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const h: Record<string, string> = { 'accept-encoding': 'gzip, deflate, br', ...headers };
    if (body && !h['content-length']) h['content-length'] = String(body.length);
    const req = lib.request(url, { method, headers: h, signal }, (res) => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      const setCookies = res.headers['set-cookie'] ?? [];
      let stream: Readable = res;
      const enc = (out['content-encoding'] || '').toLowerCase();
      if (method !== 'HEAD' && res.statusCode !== 204 && res.statusCode !== 304) {
        if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH }));
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH }));
        else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      }
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error('响应内容过大')); return; }
        chunks.push(c);
      });
      stream.on('end', () => resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', headers: out, setCookies, body: Buffer.concat(chunks) }));
      stream.on('error', reject);
      res.on('error', reject);
    });
    req.setTimeout(timeout, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (body) req.end(body); else req.end();
  });
}

export async function request(r: HttpRequest): Promise<HttpResponse> {
  let url = parseHttpUrl(r.url);
  let method = (r.method || 'GET').toUpperCase();
  let body = r.body ?? null;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) if (v != null) headers[k.toLowerCase()] = String(v);
  const explicitCookie = headers.cookie !== undefined;
  let redirected = false;
  for (let hop = 0; hop < 10; hop++) {
    const h = { ...headers };
    if (!explicitCookie && r.cookieFor) {
      const c = r.cookieFor(url);
      if (c) h.cookie = c;
    }
    const res = await once(url, method, h, method === 'GET' || method === 'HEAD' ? null : body, r.timeout || 20000, r.signal, r.maxBytes);
    if (res.setCookies.length) r.onCookies?.(res.setCookies, url);
    const loc = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
      const mode = r.redirect ?? 'follow';
      if (mode === 'error') throw new Error('Unexpected redirect');
      if (mode === 'follow') {
        const next = new URL(loc, url);
        if ((next.protocol === 'http:' || next.protocol === 'https:') && (!r.allowRedirect || r.allowRedirect(next))) {
          if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
            method = 'GET'; body = null; delete headers['content-type']; delete headers['content-length'];
          }
          if (next.host !== url.host) { delete headers.authorization; delete headers.cookie; }
          url = next;
          redirected = true;
          continue;
        }
      }
    }
    return { ...res, url: url.toString(), redirected };
  }
  throw new Error('重定向次数过多');
}

export async function getJSON<T = any>(url: string, headers: Record<string, string> = {}, timeout = 10000): Promise<T> {
  const res = await request({ url, headers: { 'user-agent': 'Mistreed/0.1.0', ...headers }, timeout });
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(res.body.toString('utf8'));
}
