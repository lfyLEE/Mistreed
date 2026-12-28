// SPDX-License-Identifier: GPL-3.0-only
// Adapted from youshen2/MeloX, commit a41ea0e1e1fa69fb543d827b853fe3aff5420951.
// Source: MeloX/Core/Lyrics/QQMusicModifiedDES.swift
// Changes: prefixed types for Coda and Swift 5 compatibility.
// Ported to TypeScript for Mistreed.

/**
 * QQ Music QRC uses a legacy DES implementation whose S-box contains two
 * values that differ from standardized DES. They must remain unchanged for
 * compatibility with the encrypted lyric payload.
 */

const rotations = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const initialPermutation = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];
const finalPermutation = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];
const keyPermutation = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const keyCompression = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10,
  23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
  41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
  44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const expansion = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9,
  8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17,
  16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25,
  24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];
const functionPermutation = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];
const sBoxes = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,15,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,10,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
];

/** A 64-bit (or narrower, right-aligned) value split into 32-bit halves. */
type Wide = [hi: number, lo: number];

function bit(value: Wide, width: number, position: number): number {
  const shift = width - position;
  return shift >= 32 ? (value[0] >>> (shift - 32)) & 1 : (value[1] >>> shift) & 1;
}

function permute(value: Wide, inputWidth: number, table: number[]): Wide {
  let hi = 0;
  let lo = 0;
  table.forEach((position, i) => {
    if (!bit(value, inputWidth, position)) return;
    const shift = table.length - 1 - i;
    if (shift >= 32) hi |= 1 << (shift - 32);
    else lo |= 1 << shift;
  });
  return [hi >>> 0, lo >>> 0];
}

/** A bit permutation as one table per input byte. */
class ByteLookup {
  private readonly hi: Uint32Array;
  private readonly lo: Uint32Array;
  private readonly byteCount: number;

  constructor(inputWidth: number, table: number[]) {
    this.byteCount = inputWidth / 8;
    this.hi = new Uint32Array(this.byteCount * 256);
    this.lo = new Uint32Array(this.byteCount * 256);
    for (let byte = 0; byte < this.byteCount; byte++) {
      const shift = inputWidth - 8 * (byte + 1);
      for (let value = 0; value < 256; value++) {
        const input: Wide = shift >= 32 ? [(value << (shift - 32)) >>> 0, 0] : [0, (value << shift) >>> 0];
        const [hi, lo] = permute(input, inputWidth, table);
        this.hi[byte * 256 + value] = hi;
        this.lo[byte * 256 + value] = lo;
      }
    }
  }

  apply(valueHi: number, valueLo: number, out: Wide): Wide {
    let hi = 0;
    let lo = 0;
    for (let byte = 0; byte < this.byteCount; byte++) {
      const shift = 8 * (this.byteCount - 1 - byte);
      const index = byte * 256 + ((shift >= 32 ? valueHi >>> (shift - 32) : valueLo >>> shift) & 0xff);
      hi |= this.hi[index];
      lo |= this.lo[index];
    }
    out[0] = hi >>> 0;
    out[1] = lo >>> 0;
    return out;
  }
}

const rotate28 = (value: number, amount: number) => ((value << amount) | (value >>> (28 - amount))) & 0x0fffffff;

function compressedKey(left: number, right: number): Wide {
  let hi = 0;
  let lo = 0;
  keyCompression.forEach((element, offset) => {
    let value = 0;
    if (offset < 24) {
      value = (left >>> (28 - element)) & 1;
    } else {
      // The QQ client historically subtracts 27 instead of 28
      // when indexing the D half of PC-2. Preserve that quirk.
      const position = element - 27;
      if (position <= 28) value = (right >>> (28 - position)) & 1;
    }
    if (!value) return;
    const shift = 47 - offset;
    if (shift >= 32) hi |= 1 << (shift - 32);
    else lo |= 1 << shift;
  });
  return [hi >>> 0, lo >>> 0];
}

function makeRoundKeys(text: string): Wide[] {
  const bytes = Buffer.from(text, 'ascii');
  const selected = permute([bytes.readUInt32LE(0), bytes.readUInt32LE(4)], 64, keyPermutation);
  // selected is 56 bits wide: left = top 28, right = bottom 28.
  let left = ((selected[0] << 4) | (selected[1] >>> 28)) & 0x0fffffff;
  let right = selected[1] & 0x0fffffff;
  return rotations.map((rotation) => {
    left = rotate28(left, rotation);
    right = rotate28(right, rotation);
    return compressedKey(left, right);
  });
}

interface Tables {
  initial: ByteLookup;
  final: ByteLookup;
  expansion: ByteLookup;
  fn: ByteLookup;
  schedules: Wide[][];
}

let tables: Tables | undefined;

function getTables(): Tables {
  tables ??= {
    initial: new ByteLookup(64, initialPermutation),
    final: new ByteLookup(64, finalPermutation),
    expansion: new ByteLookup(32, expansion),
    fn: new ByteLookup(32, functionPermutation),
    // Decrypt, encrypt, decrypt.
    schedules: [makeRoundKeys('!@#)(NHL').reverse(), makeRoundKeys('123ZXC!@'), makeRoundKeys('!@#)(*$%').reverse()],
  };
  return tables;
}

const scratch: Wide = [0, 0];

function feistel(t: Tables, value: number, roundKey: Wide): number {
  t.expansion.apply(0, value, scratch);
  const hi = (scratch[0] ^ roundKey[0]) >>> 0;
  const lo = (scratch[1] ^ roundKey[1]) >>> 0;
  let substituted = 0;
  for (let box = 0; box < 8; box++) {
    const shift = 42 - box * 6;
    let chunk: number;
    if (shift >= 32) chunk = hi >>> (shift - 32);
    else if (shift > 26) chunk = (lo >>> shift) | (hi << (32 - shift));
    else chunk = lo >>> shift;
    chunk &= 0x3f;
    const row = ((chunk & 0x20) >> 4) | (chunk & 1);
    const column = (chunk >> 1) & 0x0f;
    substituted = (substituted << 4) | sBoxes[box][row * 16 + column];
  }
  return t.fn.apply(0, substituted >>> 0, scratch)[1];
}

function crypt(t: Tables, value: Wide, roundKeys: Wide[]) {
  t.initial.apply(value[0], value[1], value);
  let left = value[0];
  let right = value[1];
  for (const roundKey of roundKeys) {
    const previousRight = right;
    right = (left ^ feistel(t, right, roundKey)) >>> 0;
    left = previousRight;
  }
  t.final.apply(right, left, value);
}

export function decryptModifiedDES(data: Buffer): Buffer | null {
  if (data.length % 8 !== 0) return null;
  const t = getTables();
  const result = Buffer.alloc(data.length);
  const value: Wide = [0, 0];
  for (let offset = 0; offset < data.length; offset += 8) {
    // Each 32-bit word is byte-reversed.
    value[0] = data.readUInt32LE(offset);
    value[1] = data.readUInt32LE(offset + 4);
    for (const schedule of t.schedules) crypt(t, value, schedule);
    result.writeUInt32LE(value[0], offset);
    result.writeUInt32LE(value[1], offset + 4);
  }
  return result;
}
