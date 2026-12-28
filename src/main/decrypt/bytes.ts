// Like Foundation, a leading byte order mark is dropped.
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Strict UTF-8 decoding; null when the bytes are not valid UTF-8. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/** Foundation `Data(base64Encoded:)`: padded standard base64 only. */
export function strictBase64(value: string): Buffer | null {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  return Buffer.from(value, 'base64');
}

/** Foundation `Data(base64Encoded:, options: .ignoreUnknownCharacters)`. */
export function lenientBase64(value: string): Buffer | null {
  return strictBase64(value.replace(/[^A-Za-z0-9+/=]/g, ''));
}

/** Foundation `CharacterSet.controlCharacters` (Cc and Cf). */
export const CONTROL = '[\\p{Cc}\\p{Cf}]';

export function trimChars(value: string, chars: string): string {
  return value.replace(new RegExp(`^${chars}+|${chars}+$`, 'gu'), '');
}
