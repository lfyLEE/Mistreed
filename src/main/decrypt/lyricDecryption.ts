import { inflateSync } from 'node:zlib';
import { decodeUtf8, strictBase64 } from './bytes';

const KRC_MAGIC = Buffer.from('krc1');
const KRC_KEY = [0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69];

/** KuGou's KRC lyric container: base64 → `krc1` magic → fixed-key XOR → zlib. */
export function decryptKrc(base64: string): string | null {
  const data = strictBase64(base64);
  if (!data || !data.subarray(0, 4).equals(KRC_MAGIC)) return null;
  const compressed = Buffer.from(data.subarray(4));
  if (compressed.length === 0) return null;
  for (let i = 0; i < compressed.length; i++) compressed[i] ^= KRC_KEY[i % KRC_KEY.length];
  try {
    return decodeUtf8(inflateSync(compressed, { maxOutputLength: 4 * 1024 * 1024 }));
  } catch {
    return null;
  }
}

/** The factors of a lyric, from its `[kuwo:NN]` tag (11 when absent). */
export function lrcxFactors(content: string): number {
  const match = /\[kuwo:([0-7]+)\]/.exec(content);
  if (!match) return 11;
  const value = parseInt(match[1], 8);
  return Number.isSafeInteger(value) ? value : 11;
}

/**
 * Kuwo / Bodian `lrcx` word timing: each word's `<a,b>` pair is obfuscated
 * with factors stored as an octal `[kuwo:NN]` tag:
 * start = |a+b|/(2·s), duration = |a−b|/(2·d).
 */
export function lrcxWordTiming(a: number, b: number, factors: number): { start: number; duration: number } | null {
  const startFactor = Math.trunc(factors / 10);
  const durationFactor = factors % 10;
  if (startFactor === 0 || durationFactor === 0) return null;
  return {
    start: Math.abs(Math.trunc((a + b) / (2 * startFactor))),
    duration: Math.abs(Math.trunc((a - b) / (2 * durationFactor))),
  };
}
