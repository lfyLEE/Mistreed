export type AudioContainer = 'mp3' | 'flac' | 'm4a' | 'ogg' | 'wav' | 'aac';

/** Byte length of a leading ID3v2 tag, footer included. */
function id3End(bytes: Buffer): number | null {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null;
  const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
  return 10 + size + ((bytes[5] & 0x10) !== 0 ? 10 : 0);
}

function plain(bytes: Buffer): AudioContainer | null {
  const starts = (prefix: string, offset = 0) =>
    bytes.length >= offset + prefix.length && bytes.toString('latin1', offset, offset + prefix.length) === prefix;
  if (starts('fLaC')) return 'flac';
  if (starts('ftyp', 4)) return 'm4a';
  if (starts('OggS')) return 'ogg';
  if (starts('RIFF')) return 'wav';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    // MPEG audio, or ADTS AAC (layer bits zero).
    return (bytes[1] & 0x06) === 0 ? 'aac' : 'mp3';
  }
  return null;
}

/**
 * The container the bytes announce, looking past an ID3 tag when the
 * bytes reach beyond it; null when they are not a known audio file.
 */
export function sniffAudio(head: Buffer): AudioContainer | null {
  const tagEnd = id3End(head);
  if (tagEnd !== null) {
    // Behind the tag: FLAC from QQ Music, otherwise MPEG audio.
    if (head.length >= tagEnd + 4) {
      const inner = plain(head.subarray(tagEnd));
      if (inner && inner !== 'mp3') return inner;
    }
    return 'mp3';
  }
  if (head.length >= 3 && head.toString('latin1', 0, 3) === 'ID3') return 'mp3';
  return plain(head);
}
