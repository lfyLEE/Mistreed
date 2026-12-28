export interface Matchable { title: string; artists: string[]; album?: string; durationMs?: number }

export function normalize(text: string): string {
  return (text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const VERSIONS: [string, RegExp][] = [
  ['live', /\blive\b|现场|演唱会|音乐会/i],
  ['inst', /伴奏|instrumental|off\s*vocal|纯音乐|karaoke|消音/i],
  ['remix', /remix|混音|\bdj\b|dj版/i],
  ['acoustic', /acoustic|不插电/i],
  ['demo', /\bdemo\b/i],
  ['cover', /翻唱|\bcover\b/i],
  ['speed', /加速|降速|sped\s*up|slowed|0\.\d+x|1\.\d+x/i],
];

export function parseTitle(title: string) {
  const notes: string[] = [];
  const base = (title || '').replace(/[([（【「]([^)\]）】」]*)[)\]）】」]/g, (_m, n) => { notes.push(n); return ' '; });
  const versions = new Set<string>();
  for (const [k, re] of VERSIONS) if (re.test(title || '')) versions.add(k);
  return { base: normalize(base) || normalize(title), notes: notes.map(normalize).filter(Boolean), versions };
}

function splitArtists(list: string[]) {
  const out = new Set<string>();
  for (const a of list) {
    out.add(normalize(a));
    for (const p of a.split(/[/、,，;；&＆]/)) out.add(normalize(p));
  }
  out.delete('');
  return out;
}

export function matchScore(target: Matchable, hit: Matchable, policy: 'playback' | 'lyrics' = 'playback'): number | null {
  const t = parseTitle(target.title);
  const h = parseTitle(hit.title);
  if (!t.base || !h.base) return null;
  const sameVersions = t.versions.size === h.versions.size && [...t.versions].every((v) => h.versions.has(v));
  const untaggedLive = !h.versions.size && t.versions.size === 1 && t.versions.has('live');
  if (!sameVersions && !untaggedLive) return null;
  let score = 40;
  if (t.base === h.base) { if (normalize(target.title) === normalize(hit.title)) score += 4; }
  else if (t.notes.includes(h.base) || h.notes.includes(t.base)) score -= 4;
  else return null;

  const cap = policy === 'playback' ? 5 : 12;
  let delta: number | undefined;
  const td = (target.durationMs ?? 0) / 1000;
  const hd = (hit.durationMs ?? 0) / 1000;
  if (td > 0 && hd > 0) {
    delta = Math.abs(td - hd);
    const limit = policy === 'playback' ? Math.min(cap, Math.max(3, td * 0.04)) : cap;
    if (delta > limit) return null;
    score += Math.max(0, 18 - delta * 2);
  } else if (policy === 'playback') return null;
  if (untaggedLive) {
    if (delta === undefined || delta > 2) return null;
    score -= 6;
  }
  const ta = parseTitle(target.album ?? '').base;
  const ha = parseTitle(hit.album ?? '').base;
  if (ta && ha) score += ta === ha ? 20 : -10;

  const main = splitArtists(target.artists.slice(0, 1));
  if (!main.size) return null;
  const found = splitArtists(hit.artists);
  if ([...main].some((a) => found.has(a))) return score + 30;
  if (policy === 'lyrics' && t.base === h.base && delta !== undefined && delta <= 2) return score - 15;
  return null;
}

export function bestMatch<T>(target: Matchable, list: T[], view: (x: T) => Matchable, policy: 'playback' | 'lyrics' = 'playback'): T | null {
  let best: T | null = null;
  let top = -Infinity;
  for (const x of list) {
    const s = matchScore(target, view(x), policy);
    if (s !== null && s > top) { top = s; best = x; }
  }
  return best;
}
