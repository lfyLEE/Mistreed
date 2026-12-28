import { sniffAudio } from './container';
import { decryptKrc, lrcxFactors, lrcxWordTiming } from './lyricDecryption';
import { decryptQishui, qishuiKey, QishuiDecryptor, qishuiStream } from './qishui';
import { QmcDecryptor, qmcEmbeddedKey } from './qmc';
import { decodeQrc } from './qrc';

export { sniffAudio, lrcxFactors, lrcxWordTiming, decryptQishui, qishuiKey, QishuiDecryptor, qishuiStream, QmcDecryptor, qmcEmbeddedKey };

/** Every scheme, by kind, for `coda.decrypt.schemes()`. */
export const schemes: { audio: string[]; lyrics: string[] } = {
  audio: ['qmc', 'qishui'],
  lyrics: ['qrc', 'krc', 'lrcx'],
};

/** The lyric text of an encrypted payload. */
export function decryptLyrics(scheme: string, payload: string): string {
  let text: string | null;
  if (scheme === 'qrc') text = decodeQrc(payload);
  else if (scheme === 'krc') text = decryptKrc(payload);
  else throw new Error(`不支持的解密方案：${scheme}`);
  if (text === null) throw new Error(`无法解密的内容（${scheme}）`);
  return text;
}

/** Extensions of Tencent Music's encrypted containers. */
const ENCRYPTED_EXTENSIONS = new Set(['mflac', 'mflac0', 'mflac1', 'mgg', 'mgg0', 'mgg1', 'mggl', 'mmp4']);
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.100 Safari/537.36';

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function lastPathComponent(url: URL): string {
  const parts = url.pathname.split('/').filter(Boolean);
  return parts.length ? decodeComponent(parts[parts.length - 1]) : '';
}

export function looksEncrypted(url: string): boolean {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  const name = lastPathComponent(parsed);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return ENCRYPTED_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export function audioHeaders(url: string): Record<string, string> {
  const host = parseUrl(url)?.hostname.toLowerCase();
  if (!host || !(host.includes('qq.com') || host.includes('qqmusic'))) return {};
  return { Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' };
}

async function embeddedKey(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      headers: { Range: 'bytes=-1024', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const totalText = response.headers.get('content-range')?.split('/').pop() ?? '';
    if (!/^\d+$/.test(totalText)) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const data = Buffer.from(await response.arrayBuffer());
    return qmcEmbeddedKey(data, Number(totalText))?.ekey ?? null;
  } catch {
    return null;
  }
}

/** QQ Music hands out the key of a file by its name (`F0M0….mflac`), without an account. */
async function qqKey(url: URL): Promise<string | null> {
  const name = lastPathComponent(url);
  const host = url.hostname;
  if (name.length <= 4 || !(host.includes('qq.com') || host.includes('qqmusic'))) return null;
  const mid = name.slice(4).split('.').find(Boolean) ?? '';
  const body = {
    comm: {
      ct: 19,
      cv: 0,
      guid: String(1_000_000_000 + Math.floor(Math.random() * 9_000_000_000)),
      tmeAppID: 'qqmusic',
    },
    ekey: { module: 'music.vkey.GetEVkey', method: 'GetEkey', param: { finfo: [{ filename: name, mid }] } },
  };
  try {
    const response = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: 'https://y.qq.com/' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await response.json()) as { ekey?: { data?: { ekeyinfo?: { ekey?: unknown }[] } } };
    const items = json?.ekey?.data?.ekeyinfo;
    const key = Array.isArray(items) ? items[0]?.ekey : undefined;
    return typeof key === 'string' && key ? key : null;
  } catch {
    return null;
  }
}

export async function findQmcKey(url: string): Promise<string | null> {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const hash = url.indexOf('#');
  const remote = hash < 0 ? url : url.slice(0, hash);
  const query = remote.indexOf('?');
  for (const pair of query < 0 ? [] : remote.slice(query + 1).split('&')) {
    const eq = pair.indexOf('=');
    const name = decodeComponent(eq < 0 ? pair : pair.slice(0, eq));
    if (name.toLowerCase() !== 'ekey') continue;
    // Keep `+` as is: base64 keys carry it.
    const value = eq < 0 ? '' : decodeComponent(pair.slice(eq + 1));
    if (value) return value;
    break;
  }
  return (await embeddedKey(remote)) ?? (await qqKey(parsed));
}

/** Decrypts a whole downloaded file; a QMC key trailer at the end is left out. */
export function decryptAudioFile(file: Buffer, scheme: 'qmc' | 'qishui', key: string): { data: Buffer; ext: string } {
  if (scheme === 'qishui') return { data: decryptQishui(file, qishuiKey(key)), ext: 'm4a' };
  if (scheme !== 'qmc') throw new Error(`不支持的解密方案：${scheme}`);
  const decryptor = new QmcDecryptor(key);
  const tail = file.subarray(Math.max(0, file.length - 1024));
  const audioSize = qmcEmbeddedKey(tail, file.length)?.audioSize ?? file.length;
  if (audioSize <= 0) throw new Error('加密文件为空');
  const data = Buffer.from(file.subarray(0, audioSize));
  decryptor.decrypt(data, 0);
  const ext = sniffAudio(data.subarray(0, 64));
  if (!ext) throw new Error('解密后仍不是音频文件，密钥可能不对');
  return { data, ext };
}
