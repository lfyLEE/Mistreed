import { CONTROL, decodeUtf8, lenientBase64, trimChars } from './bytes';

const invalidKey = () => new Error('加密文件的密钥无效');

const FIRST_SEGMENT = 128;
const SEGMENT = 5120;

const V2_PREFIX = Buffer.from('QQMusic EncV2,Key:');
const MIX_KEY_1 = Buffer.from('386ZJY!@#*$%^&)(');
const MIX_KEY_2 = Buffer.from('**#!(#$%&^a1cZ,T');

/** `|tan(106 + i/10)| × 100`, as bytes. */
export function simpleKey(): Buffer {
  return Buffer.from(Array.from({ length: 8 }, (_, i) => Math.trunc(Math.abs(Math.tan(106 + i * 0.1)) * 100) & 0xff));
}

function teaBlock(input: Uint8Array, k: number[]): Uint8Array {
  const view = Buffer.from(input.buffer, input.byteOffset, 8);
  let v0 = view.readUInt32BE(0);
  let v1 = view.readUInt32BE(4);
  const delta = 0x9e3779b9;
  let sum = Math.imul(delta, 16) >>> 0;
  for (let i = 0; i < 16; i++) {
    v1 = (v1 - ((((v0 << 4) + k[2]) >>> 0) ^ ((v0 + sum) >>> 0) ^ (((v0 >>> 5) + k[3]) >>> 0))) >>> 0;
    v0 = (v0 - ((((v1 << 4) + k[0]) >>> 0) ^ ((v1 + sum) >>> 0) ^ (((v1 >>> 5) + k[1]) >>> 0))) >>> 0;
    sum = (sum - delta) >>> 0;
  }
  const out = Buffer.alloc(8);
  out.writeUInt32BE(v0, 0);
  out.writeUInt32BE(v1, 4);
  return out;
}

/**
 * Tencent's TEA mode (16 rounds, a two-byte salt and seven zero bytes
 * around the payload, each block chained with the one before).
 */
export function teaDecrypt(input: Uint8Array, key: Uint8Array): Buffer {
  if (input.length % 8 !== 0 || input.length < 16 || key.length !== 16) throw invalidKey();
  const keyView = Buffer.from(key.buffer, key.byteOffset, 16);
  const k = [0, 4, 8, 12].map((i) => keyView.readUInt32BE(i));
  let dest = teaBlock(input.subarray(0, 8), k);
  const padding = dest[0] & 0x7;
  const outputCount = input.length - 1 - padding - 2 - 7;
  if (outputCount < 0) throw invalidKey();
  const output = Buffer.alloc(outputCount);
  let previous: Uint8Array = new Uint8Array(8);
  let current = input.subarray(0, 8);
  let position = 8;
  let index = 1 + padding;
  const next = () => {
    if (position + 8 > input.length) throw invalidKey();
    previous = current;
    current = input.subarray(position, position + 8);
    for (let i = 0; i < 8; i++) dest[i] ^= current[i];
    dest = teaBlock(dest, k);
    position += 8;
    index = 0;
  };
  let salt = 1;
  while (salt <= 2) {
    if (index < 8) {
      index++;
      salt++;
    } else next();
  }
  let written = 0;
  while (written < outputCount) {
    if (index < 8) {
      output[written++] = dest[index] ^ previous[index];
      index++;
    } else next();
  }
  return output;
}

export function deriveKey(ekey: string): Buffer {
  const trimmed = trimChars(ekey, `[\\s\\p{Cc}\\p{Cf}]`);
  let raw = lenientBase64(trimmed);
  if (!raw) throw invalidKey();
  if (raw.subarray(0, V2_PREFIX.length).equals(V2_PREFIX)) {
    let inner = teaDecrypt(raw.subarray(V2_PREFIX.length), MIX_KEY_1);
    inner = teaDecrypt(inner, MIX_KEY_2);
    raw = lenientBase64(inner.toString('latin1'));
    if (!raw) throw invalidKey();
  }
  if (raw.length < 16) throw invalidKey();
  const simple = simpleKey();
  const teaKey = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    teaKey[i << 1] = simple[i];
    teaKey[(i << 1) + 1] = raw[i];
  }
  return Buffer.concat([raw.subarray(0, 8), teaDecrypt(raw.subarray(8), teaKey)]);
}

function segmentKey(id: number, key: Uint8Array, hash: number): number {
  const n = key.length;
  const seed = key[id % n];
  if (seed === 0) return 0;
  const index = Math.trunc((hash / ((id + 1) * seed)) * 100);
  return index % n;
}

/**
 * Tencent Music's encrypted audio (QQ Music's mflac/mgg, Kuwo's mflac): the
 * file is the plain FLAC or Ogg XOR-ed with a keystream that depends only on
 * the byte's offset, so any range decrypts on its own.
 */
export class QmcDecryptor {
  private readonly key: Uint8Array;
  private readonly box: Uint8Array | null = null;
  private readonly hash: number = 1;

  constructor(ekey: string | Buffer) {
    const key = typeof ekey === 'string' ? deriveKey(ekey) : ekey;
    if (key.length === 0) throw invalidKey();
    this.key = key;
    if (key.length > 300) {
      const n = key.length;
      const box = new Uint8Array(n);
      for (let i = 0; i < n; i++) box[i] = i & 0xff;
      let j = 0;
      for (let i = 0; i < n; i++) {
        j = (j + box[i] + key[i % n]) % n;
        const tmp = box[i];
        box[i] = box[j];
        box[j] = tmp;
      }
      let hash = 1;
      for (const value of key) {
        if (value === 0) continue;
        const next = Math.imul(hash, value) >>> 0;
        if (next === 0 || next <= hash) break;
        hash = next;
      }
      this.box = box;
      this.hash = hash;
    }
  }

  /** Decrypts `bytes` that start at `offset` in the file, in place. */
  decrypt(bytes: Buffer, offset: number): Buffer {
    if (this.box) this.rc4Decrypt(bytes, offset, this.box);
    else this.mapDecrypt(bytes, offset);
    return bytes;
  }

  private mapDecrypt(bytes: Uint8Array, offset: number) {
    const key = this.key;
    const n = key.length;
    for (let i = 0; i < bytes.length; i++) {
      let position = offset + i;
      if (position > 0x7fff) position %= 0x7fff;
      const index = (position * position + 71214) % n;
      const value = key[index];
      const rotate = ((index & 0x7) + 4) % 8;
      bytes[i] ^= ((value << rotate) | (value >> rotate)) & 0xff;
    }
  }

  private rc4Decrypt(bytes: Uint8Array, start: number, original: Uint8Array) {
    const key = this.key;
    const n = key.length;
    let offset = start;
    let position = 0;
    let remaining = bytes.length;
    const advance = (count: number) => {
      position += count;
      offset += count;
      remaining -= count;
    };
    if (offset < FIRST_SEGMENT) {
      const count = Math.min(remaining, FIRST_SEGMENT - offset);
      for (let i = 0; i < count; i++) bytes[position + i] ^= key[segmentKey(offset + i, key, this.hash)];
      advance(count);
    }
    const box = new Uint8Array(n);
    while (remaining > 0) {
      const count = Math.min(remaining, SEGMENT - (offset % SEGMENT));
      box.set(original);
      let j = 0;
      let k = 0;
      const skip = (offset % SEGMENT) + segmentKey(Math.floor(offset / SEGMENT), key, this.hash);
      for (let i = -skip; i < count; i++) {
        j += 1;
        if (j === n) j = 0;
        k += box[j];
        if (k >= n) k %= n;
        const tmp = box[j];
        box[j] = box[k];
        box[k] = tmp;
        if (i >= 0) {
          let sum = box[j] + box[k];
          if (sum >= n) sum %= n;
          bytes[position + i] ^= box[sum];
        }
      }
      advance(count);
    }
  }
}

/**
 * The key some files carry at their end, and how many bytes of audio
 * come before it: QQ Music's `QTag` trailer, or a little-endian length
 * before the end. `STag` files carry no key.
 */
export function qmcEmbeddedKey(tail: Buffer, fileSize: number): { ekey: string; audioSize: number } | null {
  const length = tail.length;
  if (length < 8) return null;
  const last4 = tail.toString('latin1', length - 4, length);
  if (last4 === 'QTag') {
    const size = tail.readUInt32BE(length - 8);
    if (size <= 0 || size + 8 > length) return null;
    const text = decodeUtf8(tail.subarray(length - 8 - size, length - 8));
    const ekey = text?.split(',').find((part) => part.length > 0);
    if (!ekey) return null;
    return { ekey, audioSize: fileSize - 8 - size };
  }
  if (last4 === 'STag') return null;
  const size = tail.readUInt32LE(length - 4);
  if (size <= 0 || size >= 0x400 || size + 4 > length) return null;
  const decoded = decodeUtf8(tail.subarray(length - 4 - size, length - 4));
  if (decoded === null) return null;
  const ekey = trimChars(decoded, CONTROL);
  try {
    deriveKey(ekey);
  } catch {
    return null;
  }
  return { ekey, audioSize: fileSize - 4 - size };
}
