import crypto from 'node:crypto';
import zlib from 'node:zlib';

export function toBuffer(value: unknown): Buffer | null {
  if (value == null) return null;
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (Buffer.isBuffer(value)) return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (Array.isArray(value)) return Buffer.from(value.map((n) => Number(n) & 0xff));
  if (typeof value === 'object') {
    const o = value as any;
    if (typeof o.base64 === 'string') return decodeBase64(o.base64);
    if (typeof o.hex === 'string') return decodeHex(o.hex);
  }
  return null;
}

export function bytes(value: unknown, label = 'data'): Buffer {
  if (value == null) return Buffer.alloc(0);
  const b = toBuffer(value);
  if (!b) throw new Error(`${label} must be bytes or a string`);
  return b;
}

export function decodeBase64(text: string): Buffer {
  const clean = text.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.replace(/=+$/, '').length % 4 === 1) throw new Error('invalid base64');
  return Buffer.from(clean, 'base64');
}

export function decodeHex(text: string): Buffer {
  if (text.length % 2 || !/^[0-9a-fA-F]*$/.test(text)) throw new Error('invalid hex');
  return Buffer.from(text, 'hex');
}

const HASHES = new Set(['md5', 'sha1', 'sha256', 'sha384', 'sha512']);
function hashName(a: string) {
  const n = String(a).toLowerCase();
  if (!HASHES.has(n)) throw new Error(`Invalid argument: hash ${a}`);
  return n;
}
export const digest = (a: string, d: Buffer) => crypto.createHash(hashName(a)).update(d).digest();
export const hmac = (a: string, k: Buffer, d: Buffer) => crypto.createHmac(hashName(a), k).update(d).digest();

export interface CipherOptions {
  algorithm: string; mode: string; encrypt: boolean; key: Buffer; iv: Buffer; padding: boolean; aad: Buffer; tag: Buffer;
}

export function cipher(data: Buffer, o: CipherOptions): Buffer {
  const mode = o.mode.toLowerCase();
  const alg = o.algorithm.toLowerCase();
  let key = o.key;
  let name: string;
  let block: number;
  if (alg === 'aes') {
    if (![16, 24, 32].includes(key.length)) throw new Error(`Invalid argument: key length ${key.length}`);
    name = `aes-${key.length * 8}`;
    block = 16;
  } else if (alg === 'des') {
    if (key.length !== 8) throw new Error(`Invalid argument: key length ${key.length}`);
    // Single DES is unavailable in BoringSSL; 3DES with one repeated key is identical.
    key = Buffer.concat([key, key, key]);
    name = 'des-ede3';
    block = 8;
  } else if (alg === '3des' || alg === 'des-ede3') {
    if (key.length !== 24) throw new Error(`Invalid argument: key length ${key.length}`);
    name = 'des-ede3';
    block = 8;
  } else throw new Error(`Invalid argument: cipher ${alg}`);

  if (mode === 'gcm') {
    if (alg !== 'aes') throw new Error('Invalid argument: gcm needs aes');
    if (o.iv.length < 12) throw new Error('Invalid argument: gcm iv');
    if (o.encrypt) {
      const c = crypto.createCipheriv(`${name}-gcm` as any, key, o.iv) as crypto.CipherGCM;
      if (o.aad.length) c.setAAD(o.aad);
      return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
    }
    const tag = o.tag.length ? o.tag : data.subarray(Math.max(0, data.length - 16));
    const body = o.tag.length ? data : data.subarray(0, Math.max(0, data.length - 16));
    const d = crypto.createDecipheriv(`${name}-gcm` as any, key, o.iv) as crypto.DecipherGCM;
    if (o.aad.length) d.setAAD(o.aad);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]);
  }
  if (!['ecb', 'cbc', 'ctr'].includes(mode)) throw new Error(`Invalid argument: mode ${mode}`);
  const iv = mode === 'ecb' ? null : o.iv.length ? o.iv : Buffer.alloc(block);
  if (iv && iv.length !== block) throw new Error(`Invalid argument: iv length ${iv.length}`);
  const cipherName = name === 'des-ede3' && mode === 'ecb' ? 'des-ede3' : `${name}-${mode}`;
  const c = o.encrypt ? crypto.createCipheriv(cipherName, key, iv) : crypto.createDecipheriv(cipherName, key, iv);
  if (mode !== 'ctr') c.setAutoPadding(o.padding);
  return Buffer.concat([c.update(data), c.final()]);
}

const rsaCache = new Map<string, crypto.KeyObject>();

function rsaKey(pem: string): crypto.KeyObject {
  const hit = rsaCache.get(pem);
  if (hit) return hit;
  let key: crypto.KeyObject;
  const hex = pem.trim().toLowerCase().replace(/^0x/, '');
  if (hex.length >= 32 && /^[0-9a-f]+$/.test(hex)) {
    const mod = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
    let i = 0;
    while (i < mod.length - 1 && mod[i] === 0) i++;
    key = crypto.createPublicKey({ key: { kty: 'RSA', n: mod.subarray(i).toString('base64url'), e: 'AQAB' }, format: 'jwk' });
  } else {
    const body = pem.split(/\r?\n/).filter((l) => !l.startsWith('-----')).join('').replace(/\s/g, '');
    const der = Buffer.from(body, 'base64');
    try { key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }); }
    catch { key = crypto.createPublicKey({ key: der, format: 'der', type: 'pkcs1' }); }
  }
  if (rsaCache.size > 64) rsaCache.clear();
  rsaCache.set(pem, key);
  return key;
}

export function rsa(data: Buffer, pem: string, padding: string): Buffer {
  const key = rsaKey(pem);
  switch (padding.toLowerCase()) {
    case 'none':
    case 'raw': {
      const size = Math.ceil((key.asymmetricKeyDetails?.modulusLength ?? 1024) / 8);
      const input = Buffer.alloc(size);
      const tail = data.subarray(Math.max(0, data.length - size));
      tail.copy(input, size - tail.length);
      return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, input);
    }
    case 'pkcs1': return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, data);
    case 'oaep':
    case 'oaep-sha1': return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, data);
    case 'oaep-sha256': return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, data);
    default: throw new Error(`Invalid argument: padding ${padding}`);
  }
}

const LIMIT = { maxOutputLength: 256 * 1024 * 1024, finishFlush: zlib.constants.Z_SYNC_FLUSH };
export function inflate(data: Buffer, format: string): Buffer {
  switch (format.toLowerCase()) {
    case 'gzip': return zlib.gunzipSync(data, LIMIT);
    case 'raw': case 'deflate': return zlib.inflateRawSync(data, LIMIT);
    case 'auto': return zlib.unzipSync(data, LIMIT);
    default: return zlib.inflateSync(data, LIMIT);
  }
}
export function deflate(data: Buffer, format: string): Buffer {
  switch (format.toLowerCase()) {
    case 'gzip': return zlib.gzipSync(data);
    case 'raw': case 'deflate': return zlib.deflateRawSync(data);
    default: return zlib.deflateSync(data);
  }
}

export function decodeText(data: Buffer, charset: string): string {
  const c = charset.toLowerCase().replace(/["']/g, '');
  if (c === 'latin1' || c === 'iso-8859-1' || c === 'binary') return data.toString('latin1');
  if (c === 'gbk' || c === 'gb2312' || c === 'gb18030') return new TextDecoder('gb18030').decode(data);
  if (c === 'utf-16le') return data.toString('utf16le');
  return data.toString('utf8');
}
