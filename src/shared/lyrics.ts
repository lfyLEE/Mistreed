// SPDX-License-Identifier: GPL-3.0-only
// Adapted from youshen2/MeloX, commits a41ea0e1e1fa69fb543d827b853fe3aff5420951 and
// 8dc1142308582a4e26e11598bd0d26e6418365a9.
// Source: MeloX/Core/Lyrics/LyricParser.swift, QRCLyricNormalizer.swift,
// TTMLDocument.swift, TTMLLyricParser.swift, LyricPlaybackTimeline.swift.
// Adapted for integration with Coda. See ThirdPartyNotices/MeloX.md.
// KRC helpers adapted from WXRIW/Lyricify-Lyrics-Helper (Apache-2.0).
// Ported to TypeScript for Mistreed.

/** Milliseconds. */
export interface LyricWord {
  start: number;
  end: number;
  text: string;
}

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  words?: LyricWord[];
  translation?: string;
  romanization?: string;
  background?: string;
  flipped?: boolean;
}

export interface ParsedLyrics {
  lines: LyricLine[];
  instrumental?: boolean;
}

type Secondary = 'translation' | 'romanization';

const NEWLINES = /\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/;
const ANNOTATION_TOLERANCE = 750;
const TEXT_MATCH_WINDOW = 5000;

const splitLines = (source: string) => source.split(NEWLINES);
const charCount = (text: string) => Array.from(text).length;
const byStart = (a: LyricLine, b: LyricLine) => a.start - b.start;
const synced = (line: LyricLine) => !!line.words && line.words.length > 0;

function int(value: string): number | null {
  if (!/^[+-]?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function stamp(ms: number): string {
  const pad = (n: number, w: number) => String(n).padStart(w, '0');
  return `[${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}]`;
}

// MARK: LRC / YRC

function estimatedDuration(text: string): number {
  const visible = Array.from(text).filter((c) => !/\s/.test(c)).length;
  return Math.round(Math.min(Math.max(visible * 0.32, 2), 8) * 1000);
}

function parseLRC(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of splitLines(source)) {
    const matches = Array.from(raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g));
    if (!matches.length) continue;
    const last = matches[matches.length - 1];
    const text = raw.slice(last.index! + last[0].length).trim();
    if (!text) continue;
    for (const match of matches) {
      const minutes = int(match[1]);
      if (minutes === null) continue;
      const seconds = Number(match[2].replace(':', '.'));
      lines.push({ start: Math.round((minutes * 60 + seconds) * 1000), end: 0, text });
    }
  }
  lines.sort(byStart);
  lines.forEach((line, index) => {
    const next = lines[index + 1];
    const duration = next && next.start > line.start ? next.start - line.start : estimatedDuration(line.text);
    line.end = line.start + duration;
  });
  return lines;
}

function parseYRC(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of splitLines(source)) {
    const line = raw.trim();
    // Netease writes only credit lines as JSON inside YRC.
    if (!line.startsWith('[')) continue;
    const closing = line.indexOf(']');
    if (closing < 0) continue;
    const timing = line.slice(1, closing).split(',');
    if (timing.length < 2) continue;
    const start = int(timing[0]);
    const duration = int(timing[1]);
    if (start === null || duration === null) continue;
    const content = line.slice(closing + 1);
    const matches = Array.from(content.matchAll(/\((\d+),(\d+)(?:,[^)]*)?\)/g));
    if (!matches.length) {
      const text = content.trim();
      if (text) lines.push({ start, end: start + duration, text });
      continue;
    }
    const words: LyricWord[] = [];
    matches.forEach((match, index) => {
      const wordStart = int(match[1]);
      const wordDuration = int(match[2]);
      if (wordStart === null || wordDuration === null) return;
      const from = match.index! + match[0].length;
      const to = index + 1 < matches.length ? matches[index + 1].index! : content.length;
      const text = content.slice(from, to);
      if (text) words.push({ start: wordStart, end: wordStart + wordDuration, text });
    });
    if (!words.length) continue;
    lines.push({ start, end: start + duration, text: words.map((w) => w.text).join(''), words });
  }
  return lines.sort(byStart);
}

const lrcFromYRC = (yrc: string) =>
  parseYRC(yrc)
    .map((line) => stamp(line.start) + line.text)
    .join('\n');

// MARK: QRC

/** Converts QQ's `text(start,duration)` layout into `(start,duration,0)text`. */
function normalizeQRC(source: string): string {
  const out: string[] = [];
  for (const line of splitLines(source)) {
    const head = /^\[(\d+),(\d+)\](.*)$/.exec(line);
    if (!head) continue;
    const matches = Array.from(head[3].matchAll(/([^()]*)\((\d+),(\d+)\)/g));
    if (!matches.length) {
      out.push(line);
      continue;
    }
    const words = matches
      .filter((m) => m[1])
      .map((m) => `(${m[2]},${m[3]},0)${m[1]}`)
      .join('');
    if (words) out.push(`[${head[1]},${head[2]}]${words}`);
  }
  return out.join('\n');
}

// MARK: KRC

function base64Utf8(value: string): string | null {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
}

function krcTranslations(text: string): (string | null)[] {
  const tag = text.indexOf('[language:');
  if (tag < 0) return [];
  const from = tag + '[language:'.length;
  const end = text.indexOf(']', from);
  if (end < 0) return [];
  const decoded = base64Utf8(text.slice(from, end));
  if (decoded === null) return [];
  try {
    const content = JSON.parse(decoded)?.content;
    if (!Array.isArray(content)) return [];
    // Type 0 contains pronunciation; type 1 contains translations.
    const rows = content.find((item) => item?.type === 1)?.lyricContent;
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => (Array.isArray(row) && typeof row[0] === 'string' ? row[0].trim() : null));
  } catch {
    return [];
  }
}

function parseKRC(text: string): { lrc: string; yrc: string; translation?: string } {
  const translations = krcTranslations(text);
  const lrc: string[] = [];
  const yrc: string[] = [];
  const translated: string[] = [];
  for (const raw of splitLines(text)) {
    const line = raw.replace(/\ufeff/g, '').trim();
    const head = /^\[(\d+),(\d+)\]/.exec(line);
    if (!head) continue;
    const start = int(head[1]);
    if (start === null) continue;
    const words = Array.from(line.matchAll(/<(\d+),(\d+),\d+>(.*?)(?=<\d+,\d+,\d+>|$)/g));
    if (!words.length) continue;
    const timestamp = stamp(start);
    // KRC translations align by lyric-line index, including empty or “//” placeholders.
    const translation = translations[lrc.length];
    if (translation && translation !== '//') translated.push(timestamp + translation);
    lrc.push(timestamp + words.map((w) => w[3]).join(''));
    yrc.push(`[${start},${head[2]}]${words.map((w) => `(${start + Number(w[1])},${w[2]},0)${w[3]}`).join('')}`);
  }
  return {
    lrc: lrc.join('\n'),
    yrc: yrc.join('\n'),
    translation: translated.length ? translated.join('\n') : undefined,
  };
}

// MARK: LRCX

function lrcxFactors(content: string): number {
  const match = /\[kuwo:([0-7]+)\]/.exec(content);
  if (!match) return 11;
  const value = parseInt(match[1], 8);
  return Number.isSafeInteger(value) ? value : 11;
}

function lrcxTiming(a: number, b: number, factors: number): { start: number; duration: number } | null {
  const startFactor = Math.trunc(factors / 10);
  const durationFactor = factors % 10;
  if (startFactor === 0 || durationFactor === 0) return null;
  return {
    start: Math.abs(Math.trunc((a + b) / (2 * startFactor))),
    duration: Math.abs(Math.trunc((a - b) / (2 * durationFactor))),
  };
}

function parseLRCX(content: string): { lrc: string; yrc: string; translation?: string } {
  const factors = lrcxFactors(content);
  const lrc: string[] = [];
  const translation: string[] = [];
  const yrc: string[] = [];
  const seen = new Set<number>();
  let wordTiming = true;
  for (const raw of splitLines(content)) {
    const line = raw.trim();
    const head = /^\[(\d+):(\d+(?:\.\d+)?)\]/.exec(line);
    if (!head) continue;
    const minutes = int(head[1]);
    if (minutes === null) continue;
    const start = minutes * 60000 + Math.round(Number(head[2]) * 1000);
    const body = line.slice(head[0].length);
    const words = Array.from(body.matchAll(/<(-?\d+),(-?\d+)>([^<]*)/g));
    const plain = words.length ? words.map((w) => w[3]).join('') : body;
    // A repeated timestamp carries that line's translation.
    if (seen.has(start)) {
      if (plain.trim()) translation.push(head[0] + plain);
      continue;
    }
    seen.add(start);
    lrc.push(head[0] + plain);
    if (!wordTiming || !words.length) {
      if (!words.length && plain) wordTiming = false;
      continue;
    }
    const timed: string[] = [];
    let end = start;
    for (const word of words) {
      const a = int(word[1]);
      const b = int(word[2]);
      const timing = a === null || b === null ? null : lrcxTiming(a, b, factors);
      if (!timing) {
        wordTiming = false;
        break;
      }
      timed.push(`(${start + timing.start},${timing.duration},0)${word[3]}`);
      end = Math.max(end, start + timing.start + timing.duration);
    }
    if (wordTiming && timed.length) yrc.push(`[${start},${end - start}]${timed.join('')}`);
  }
  return {
    lrc: lrc.join('\n'),
    yrc: wordTiming ? yrc.join('\n') : '',
    translation: translation.length ? translation.join('\n') : undefined,
  };
}

// MARK: TTML

interface XmlNode {
  name: string;
  attributes: [string, string][];
  contents: (string | XmlNode)[];
}

const localName = (name: string) => name.split(':').filter(Boolean).pop() ?? name;

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
    }
    const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function parseXml(source: string): XmlNode | null {
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let i = 0;
  const addText = (text: string) => {
    const node = stack[stack.length - 1];
    if (!node) return text.trim() === '';
    if (!text) return true;
    const last = node.contents[node.contents.length - 1];
    if (typeof last === 'string') node.contents[node.contents.length - 1] = last + text;
    else node.contents.push(text);
    return true;
  };
  while (i < source.length) {
    const open = source.indexOf('<', i);
    const chunk = source.slice(i, open < 0 ? source.length : open);
    if (!addText(decodeEntities(chunk))) return null;
    if (open < 0) break;
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', open)) {
      const end = source.indexOf(']]>', open + 9);
      if (end < 0 || !stack.length) return null;
      addText(source.slice(open + 9, end));
      i = end + 3;
      continue;
    }
    if (source.startsWith('<?', open) || source.startsWith('<!', open)) {
      const end = source.indexOf(source[open + 1] === '?' ? '?>' : '>', open);
      if (end < 0) return null;
      i = end + (source[open + 1] === '?' ? 2 : 1);
      continue;
    }
    if (source[open + 1] === '/') {
      const end = source.indexOf('>', open);
      if (end < 0) return null;
      const node = stack.pop();
      if (!node || node.name !== source.slice(open + 2, end).trim()) return null;
      i = end + 1;
      continue;
    }
    const nameMatch = /^[^\s/>]+/.exec(source.slice(open + 1, open + 257));
    if (!nameMatch) return null;
    const node: XmlNode = { name: nameMatch[0], attributes: [], contents: [] };
    let cursor = open + 1 + nameMatch[0].length;
    const attribute = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/y;
    for (;;) {
      attribute.lastIndex = cursor;
      const match = attribute.exec(source);
      if (!match) break;
      node.attributes.push([match[1], decodeEntities(match[3] ?? match[4])]);
      cursor = attribute.lastIndex;
    }
    const close = /\s*(\/?)>/y;
    close.lastIndex = cursor;
    const closing = close.exec(source);
    if (!closing) return null;
    i = close.lastIndex;
    const parent = stack[stack.length - 1];
    if (parent) parent.contents.push(node);
    else if (root) return null;
    else root = node;
    if (!closing[1]) stack.push(node);
  }
  return stack.length ? null : root;
}

const children = (node: XmlNode) => node.contents.filter((c): c is XmlNode => typeof c !== 'string');

function attr(node: XmlNode, name: string): string | undefined {
  return (node.attributes.find(([k]) => k === name) ?? node.attributes.find(([k]) => localName(k) === name))?.[1];
}

const hasRole = (node: XmlNode, role: string) => node.attributes.some(([k, v]) => localName(k) === 'role' && v === role);

function descendants(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  if (localName(node.name) === name) out.push(node);
  for (const child of children(node)) descendants(child, name, out);
  return out;
}

const AUX_ROLES = ['x-translation', 'x-roman', 'x-bg'];

function nodeText(node: XmlNode, excluded: string[] = []): string {
  if (excluded.some((role) => hasRole(node, role))) return '';
  return node.contents.map((c) => (typeof c === 'string' ? c : nodeText(c, excluded))).join('');
}

function decimal(value: string): number | null {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : null;
}

function ttmlTime(value: string | undefined): number | null {
  if (value === undefined) return null;
  const text = value.trim();
  if (text.endsWith('ms')) {
    const ms = decimal(text.slice(0, -2));
    if (ms !== null) return Math.round(ms);
  }
  if (text.endsWith('s')) {
    const s = decimal(text.slice(0, -1));
    if (s !== null) return Math.round(s * 1000);
  }
  const parts = text.split(':').filter(Boolean);
  if (!parts.length) return null;
  const seconds = decimal(parts[parts.length - 1]);
  if (seconds === null) return null;
  if (parts.length === 1) return Math.round(seconds * 1000);
  const minutes = decimal(parts[parts.length - 2]);
  if (minutes === null) return null;
  const hours = parts.length >= 3 ? (decimal(parts[parts.length - 3]) ?? 0) : 0;
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

function timedSpans(parent: XmlNode): LyricWord[] {
  const result: LyricWord[] = [];
  parent.contents.forEach((span, index) => {
    if (typeof span === 'string' || localName(span.name) !== 'span' || AUX_ROLES.some((r) => hasRole(span, r))) return;
    const start = ttmlTime(attr(span, 'begin'));
    const end = ttmlTime(attr(span, 'end'));
    if (start === null || end === null || end < start) return;
    let text = nodeText(span, AUX_ROLES);
    // Spaces between word spans belong to the preceding word.
    const separator = parent.contents[index + 1];
    if (typeof separator === 'string' && !separator.includes('\n') && /^\s*$/.test(separator)) text += separator;
    if (text) result.push({ start, end, text });
  });
  return result;
}

interface AuxTrack {
  language?: string;
  text: string;
}

function languagePriority(language?: string): number {
  const value = language?.toLowerCase() ?? '';
  if (value.includes('zh-hans') || value.includes('zh_cn') || value === 'zh-cn') return 0;
  if (value === 'zh' || value.startsWith('zh-')) return 1;
  if (value.startsWith('en')) return 2;
  return 3;
}

function preferred(tracks: AuxTrack[] = []): string | undefined {
  let best: AuxTrack | undefined;
  for (const track of tracks) {
    if (!best || languagePriority(track.language) < languagePriority(best.language)) best = track;
  }
  return best?.text;
}

function auxTracks(root: XmlNode, name: string): Map<string, AuxTrack[]> {
  const result = new Map<string, AuxTrack[]>();
  for (const container of descendants(root, name)) {
    const inherited = attr(container, 'lang');
    for (const textNode of descendants(container, 'text')) {
      const key = attr(textNode, 'for');
      if (key === undefined) continue;
      const spans = timedSpans(textNode);
      const text = (spans.length ? spans.map((s) => s.text).join('') : nodeText(textNode, ['x-bg'])).trim();
      if (!text) continue;
      const list = result.get(key) ?? [];
      list.push({ language: attr(textNode, 'lang') ?? inherited, text });
      result.set(key, list);
    }
  }
  return result;
}

function roleText(node: XmlNode, role: string): string | undefined {
  return preferred(
    children(node)
      .filter((c) => localName(c.name) === 'span' && hasRole(c, role))
      .map((c) => ({ language: attr(c, 'lang'), text: nodeText(c).trim() }))
      .filter((t) => t.text),
  );
}

function parseTTML(source: string): LyricLine[] {
  const root = parseXml(source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'));
  if (!root) return [];
  const translations = auxTracks(root, 'translation');
  const transliterations = auxTracks(root, 'transliteration');
  const people = descendants(root, 'agent').filter((a) => attr(a, 'type')?.toLowerCase() !== 'group').map((a) => attr(a, 'id'));
  const lines: LyricLine[] = [];
  for (const node of descendants(root, 'p')) {
    const start = ttmlTime(attr(node, 'begin'));
    const end = ttmlTime(attr(node, 'end'));
    if (start === null || end === null || end < start) continue;
    const words = timedSpans(node);
    const text = (words.length ? words.map((w) => w.text).join('') : nodeText(node, AUX_ROLES)).trim();
    if (!text) continue;
    const key = attr(node, 'key');
    const line: LyricLine = { start, end, text };
    if (words.length) line.words = words;
    const translation = roleText(node, 'x-translation') ?? (key !== undefined ? preferred(translations.get(key)) : undefined);
    const romanization = roleText(node, 'x-roman') ?? (key !== undefined ? preferred(transliterations.get(key)) : undefined);
    if (translation) line.translation = translation;
    if (romanization) line.romanization = romanization;
    const background = children(node).filter((c) => hasRole(c, 'x-bg')).map((c) => nodeText(c, ['x-translation', 'x-roman'])).join('').trim();
    if (background) line.background = background;
    const agent = attr(node, 'agent');
    if (agent && people.indexOf(agent) > 0) line.flipped = true;
    lines.push(line);
  }
  return lines.sort(byStart);
}

// MARK: Secondary lyrics

function attachSecondaryLines(secondary: LyricLine[], lines: LyricLine[], kind: Secondary): LyricLine[] {
  if (!secondary.length || !lines.length) return lines;
  let index = 0;
  const found = new Map<number, string>();
  for (const other of secondary) {
    while (index + 1 < lines.length) {
      const current = Math.abs(lines[index].start - other.start);
      const next = Math.abs(lines[index + 1].start - other.start);
      if (!(next < current || (next === current && !synced(lines[index]) && synced(lines[index + 1])))) break;
      index++;
    }
    const line = lines[index];
    const text = other.text.trim();
    if (Math.abs(line.start - other.start) > ANNOTATION_TOLERANCE || !text || text === line.text.trim() || found.has(index)) continue;
    found.set(index, text);
  }
  return lines.map((line, i) => (found.has(i) ? { ...line, [kind]: found.get(i) } : line));
}

function normalizedText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function transferSecondary(source: LyricLine[], target: LyricLine[], kind: Secondary): LyricLine[] {
  if (!source.length || !target.length) return target;
  const normalized = target.map((line) => normalizedText(line.text));
  let minimum = 0;
  const found = new Map<number, string>();
  for (const line of source) {
    const text = line[kind];
    if (text === undefined || minimum >= target.length) continue;
    const wanted = normalizedText(line.text);
    const closest = (accept: (i: number, distance: number) => boolean) => {
      let best = -1;
      let bestDistance = Infinity;
      for (let i = minimum; i < target.length; i++) {
        const distance = Math.abs(target[i].start - line.start);
        if (distance < bestDistance && accept(i, distance)) {
          best = i;
          bestDistance = distance;
        }
      }
      return best;
    };
    let index = wanted ? closest((i, d) => d <= TEXT_MATCH_WINDOW && normalized[i] === wanted) : -1;
    if (index < 0) index = closest((i, d) => synced(target[i]) && d <= ANNOTATION_TOLERANCE);
    if (index < 0) continue;
    found.set(index, text);
    minimum = index + 1;
  }
  return target.map((line, i) => (found.has(i) ? { ...line, [kind]: found.get(i) } : line));
}

function attachSecondary(source: string, lrcLines: LyricLine[], yrcLines: LyricLine[], lines: LyricLine[], kind: Secondary): LyricLine[] {
  if (!source) return lines;
  const timed = parseYRC(source);
  if (timed.length) return attachSecondaryLines(timed, lines, kind);
  const secondary = parseLRC(source);
  if (!secondary.length) return lines;
  if (!yrcLines.length || !lrcLines.length) return attachSecondaryLines(secondary, lines, kind);
  return transferSecondary(attachSecondaryLines(secondary, lrcLines, kind), lines, kind);
}

/** Accepts secondary tracks written in the same word-timed format as the main lyrics. */
function secondarySource(source: string | undefined, format: string | undefined): string {
  if (!source) return '';
  if (format === 'qrc') {
    const cleaned = splitLines(source)
      .filter((line) => line.replace(/\[[^\]]*\]/g, '').trim() !== '//')
      .join('\n');
    const normalized = normalizeQRC(cleaned);
    return normalized ? normalized : cleaned;
  }
  if (format === 'krc' && /<\d+,\d+,\d+>/.test(source)) return parseKRC(source).yrc;
  if (format === 'lrcx' && /<-?\d+,-?\d+>/.test(source)) return parseLRCX(source).lrc;
  return source;
}

// MARK: Credits

const CREDIT_NOTICES = ['未经许可', '未经授权', '未经著作权人', '著作权', '版权所有'];
const EXACT_CREDIT_ROLES = new Set(['词', '曲', '鼓', 'op', 'sp']);
const CREDIT_ROLES = [
  '作词', '作曲', '填词', '词曲', '编曲', '编配', '编写', '制作', '监制', '出品', '混音', '缩混',
  '母带', '录音', '吉他', '贝斯', '键盘', '弦乐', '钢琴', '演奏', '发行', '宣传', '策划', '统筹',
  '经纪', '文案', '助理', '厂牌', '设计', '版权', '企划', '出版', '工程', '演唱', '歌手', '原唱',
  '配唱', '作者', 'lyric', 'compos', 'writer', 'arrang', 'produc', 'mix', 'master', 'record',
  'engineer', 'publish', 'label', 'guitar', 'bass', 'drum', 'keyboard', 'piano', 'string', 'vocal', 'artist',
];
const DUET_LABELS = new Set(['男', '女', '合', '众', '男声', '女声', '合唱', '全体']);

function isCreditRole(label: string): boolean {
  const head = label.toLowerCase().replace(/\s/g, '');
  if (!head || charCount(head) > 24) return false;
  return EXACT_CREDIT_ROLES.has(head) || CREDIT_ROLES.some((role) => head.includes(role));
}

function isCredit(text: string): boolean {
  const line = text.trim();
  if (CREDIT_NOTICES.some((notice) => line.includes(notice))) return true;
  if (/^(lyrics?|music|words|composed|written|arranged|produced|mixed|mastered|recorded)\s+by\s+\S/i.test(line)) return true;
  const colon = line.search(/[:：]/);
  if (colon < 0) return false;
  return !!line.slice(colon + 1).trim() && isCreditRole(line.slice(0, colon));
}

function isLabelled(text: string): boolean {
  const colon = text.search(/[:：]/);
  if (colon < 0) return false;
  const label = text.slice(0, colon).trim();
  const count = charCount(label);
  if (!text.slice(colon + 1).trim() || !((count >= 2 && count <= 24) || isCreditRole(label))) return false;
  return !DUET_LABELS.has(label);
}

/** Recognised credits plus the colon lines chained to them within 5 s. */
function creditIndices(lines: { start: number; text: string }[]): Set<number> {
  const drop = new Set<number>();
  lines.forEach((line, i) => {
    if (isCredit(line.text)) drop.add(i);
  });
  for (const seed of Array.from(drop)) {
    for (const step of [-1, 1]) {
      let previous = seed;
      let next = seed + step;
      while (next >= 0 && next < lines.length && Math.abs(lines[next].start - lines[previous].start) <= 5000 && (drop.has(next) || isLabelled(lines[next].text))) {
        drop.add(next);
        previous = next;
        next += step;
      }
    }
  }
  return drop;
}

function removingCredits(source: string): string {
  const lines = splitLines(source);
  const timed: { index: number; start: number; text: string }[] = [];
  lines.forEach((line, index) => {
    const head = /^\s*\[(\d+):(\d+(?:\.\d+)?)\]/.exec(line);
    if (!head) return;
    const text = line.replace(/^(\s*\[[^\]]*\])+/, '').trim();
    if (!text) return;
    timed.push({ index, start: Math.round((Number(head[1]) * 60 + Number(head[2])) * 1000), text });
  });
  const drop = new Set(Array.from(creditIndices(timed), (i) => timed[i].index));
  return lines.filter((_, i) => !drop.has(i)).join('\n');
}

const INSTRUMENTAL_MARKERS = ['纯音乐，请欣赏', '没有填词的纯音乐'];
const hasMarker = (text: string) => INSTRUMENTAL_MARKERS.some((marker) => text.includes(marker));

function isQQInstrumental(lyric: string): boolean {
  const lines = splitLines(lyric).filter((line) => line.trim());
  return lines.length <= 10 && lines.some(hasMarker);
}

// MARK: Entry

export function parseLyrics(input: {
  instrumental?: boolean;
  lrc?: string;
  main?: { format: 'yrc' | 'qrc' | 'krc' | 'lrcx' | 'ttml'; text: string };
  translation?: string;
  romanization?: string;
}): ParsedLyrics {
  if (input.instrumental) return { lines: [], instrumental: true };
  const main = input.main?.text ? input.main : undefined;
  const format = main?.format;
  let lrc = input.lrc || '';
  let yrc = '';
  let translation = secondarySource(input.translation, format);
  const romanization = secondarySource(input.romanization, format);
  let lines: LyricLine[] = [];

  if (main) {
    const text = main.text;
    switch (main.format) {
      case 'qrc': {
        if (isQQInstrumental(text)) return { lines: [], instrumental: true };
        const normalized = normalizeQRC(text);
        if (normalized && parseYRC(normalized).some(synced)) {
          yrc = normalized;
          lrc ||= lrcFromYRC(normalized);
        } else {
          lrc ||= text;
        }
        break;
      }
      case 'krc':
      case 'lrcx': {
        const parsed = main.format === 'krc' ? parseKRC(text) : parseLRCX(text);
        if (parseLRC(parsed.lrc).length) {
          lrc = parsed.lrc;
          yrc = parsed.yrc;
          translation = parsed.translation ?? translation;
        }
        break;
      }
      case 'yrc':
        yrc = text;
        lrc ||= lrcFromYRC(text);
        break;
      case 'ttml':
        lines = parseTTML(text);
        break;
      default:
        lrc = text;
    }
  }

  if (lines.length) {
    const fill = (source: string, kind: Secondary) => {
      if (!source) return;
      const secondary = parseYRC(source);
      const annotated = attachSecondaryLines(secondary.length ? secondary : parseLRC(source), lines, kind);
      lines = lines.map((line, i) => (line[kind] === undefined ? annotated[i] : line));
    };
    fill(translation, 'translation');
    fill(romanization, 'romanization');
  } else {
    if (lrc && isQQInstrumental(lrc)) return { lines: [], instrumental: true };
    const lrcLines = parseLRC(removingCredits(lrc));
    const yrcLines = parseYRC(yrc);
    lines = yrcLines.length ? yrcLines : lrcLines;
    lines = attachSecondary(translation, lrcLines, yrcLines, lines, 'translation');
    lines = attachSecondary(romanization, lrcLines, yrcLines, lines, 'romanization');
  }

  let instrumental = false;
  if (lines.length <= 10 && lines.some((line) => hasMarker(line.text))) {
    instrumental = true;
    lines = lines.filter((line) => !hasMarker(line.text) && !/^作(词|曲)\s*[:：]/.test(line.text));
  }
  const credits = creditIndices(lines);
  lines = lines.filter((_, i) => !credits.has(i));
  return instrumental ? { lines, instrumental } : { lines };
}

/** Index of the line being sung at `ms`, or -1 before the first line. */
export function activeLineIndex(lines: LyricLine[], ms: number): number {
  if (!lines.length || !Number.isFinite(ms)) return -1;
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle].start <= ms) low = middle + 1;
    else high = middle;
  }
  const latest = low - 1;
  if (latest < 0) return -1;
  const current = lines[latest];
  if (!synced(current) || current.end <= current.start || ms < current.end) return latest;
  // An earlier overlapping word-timed line may still be sung.
  for (let i = latest - 1; i >= 0 && i >= latest - 8; i--) {
    const line = lines[i];
    if (synced(line) && line.end > line.start && ms < line.end) return i;
  }
  return latest;
}
