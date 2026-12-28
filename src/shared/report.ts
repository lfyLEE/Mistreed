import type { ListeningReport, PlayRecord, Song } from './types';

const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function buildReport(records: PlayRecord[], songs: Record<string, Song>, days: number, now = Date.now()): ListeningReport {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const from = days > 0 ? start.getTime() : 0;
  const list = records.filter((r) => r.at >= from && songs[r.key]);
  const dayMap = new Map<string, number>();
  const hours = new Array(24).fill(0);
  const bySong = new Map<string, { song: Song; plays: number; ms: number }>();
  const byArtist = new Map<string, { name: string; plays: number; ms: number; coverUrl?: string }>();
  const byAlbum = new Map<string, { name: string; plays: number; ms: number; coverUrl?: string }>();
  let totalMs = 0;
  const bump = <T extends { plays: number; ms: number }>(m: Map<string, T>, k: string, init: () => T, ms: number) => {
    const e = m.get(k) ?? init();
    e.plays++; e.ms += ms; m.set(k, e);
  };
  for (const r of list) {
    const s = songs[r.key];
    totalMs += r.ms;
    const d = dayKey(r.at);
    dayMap.set(d, (dayMap.get(d) ?? 0) + r.ms);
    hours[new Date(r.at).getHours()] += r.ms;
    bump(bySong, r.key, () => ({ song: s, plays: 0, ms: 0 }), r.ms);
    for (const a of s.artists) bump(byArtist, a.name, () => ({ name: a.name, plays: 0, ms: 0, coverUrl: s.coverUrl }), r.ms);
    if (s.album) bump(byAlbum, s.album, () => ({ name: s.album, plays: 0, ms: 0, coverUrl: s.coverUrl }), r.ms);
  }
  const span = days > 0 ? Math.min(days, 31) : 30;
  const dayList: { day: string; ms: number }[] = [];
  for (let i = span - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    const k = dayKey(d.getTime());
    dayList.push({ day: k, ms: dayMap.get(k) ?? 0 });
  }
  const top = <T extends { plays: number; ms: number }>(m: Map<string, T>) => [...m.values()].sort((a, b) => b.plays - a.plays || b.ms - a.ms).slice(0, 10);
  return { totalMs, plays: list.length, songs: bySong.size, artists: byArtist.size, days: dayList, hours, topSongs: top(bySong), topArtists: top(byArtist), topAlbums: top(byAlbum) };
}
