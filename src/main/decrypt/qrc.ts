// SPDX-License-Identifier: GPL-3.0-only
// Adapted from youshen2/MeloX, commit a41ea0e1e1fa69fb543d827b853fe3aff5420951.
// Source: MeloX/Core/Lyrics/QQMusicLyricDecoder.swift
// Changes: prefixed types for Coda and Swift 5 compatibility.
// Ported to TypeScript for Mistreed.

import { inflateSync } from 'node:zlib';
import { decodeUtf8 } from './bytes';
import { decryptModifiedDES } from './qqModifiedDes';

function fromHex(value: string): Buffer | null {
  if (value.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(value)) return null;
  return Buffer.from(value, 'hex');
}

function decompressZlib(data: Buffer): Buffer | null {
  try {
    return inflateSync(data);
  } catch {
    return null;
  }
}

function lyricContent(source: string, type: string): string | null {
  const match = new RegExp(`<Lyric_1\\s+LyricType="${type}"\\s+LyricContent="([\\s\\S]*?)"\\s*/>`).exec(source);
  return match ? match[1] : null;
}

function decodeXMLEntities(source: string): string {
  return source
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

export function decodeQrc(encryptedHex: string): string | null {
  if (!encryptedHex) return null;
  const encrypted = fromHex(encryptedHex);
  if (!encrypted) return null;
  const decrypted = decryptModifiedDES(encrypted);
  if (!decrypted) return null;
  const inflated = decompressZlib(decrypted);
  if (!inflated) return null;
  const source = decodeUtf8(inflated);
  if (source === null) return null;
  const content = lyricContent(source, '1') ?? lyricContent(source, '0');
  if (content !== null) return decodeXMLEntities(content);
  return source.startsWith('[') ? source : null;
}
