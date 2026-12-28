module.exports.activate = function (coda) {
  const base = coda.storage.get('base');
  const check = (ok, what) => { if (!ok) throw new Error('host api failed: ' + what); };
  check(coda.crypto.md5('abc') === '900150983cd24fb0d6963f7d28e17f72', 'md5');
  const key = '0123456789abcdef';
  const enc = coda.crypto.aes.encrypt('hello', key, { mode: 'ecb' });
  check(coda.crypto.aes.decrypt(enc, key, { mode: 'ecb', output: 'utf8' }) === 'hello', 'aes');
  const des = coda.crypto.des.encrypt('hello', '12345678', { mode: 'ecb' });
  check(coda.crypto.des.decrypt(des, '12345678', { mode: 'ecb', output: 'utf8' }) === 'hello', 'des');
  check(coda.codec.utf8.decode(coda.codec.zlib.inflate(coda.codec.zlib.deflate('zip'))) === 'zip', 'zlib');
  check(coda.codec.base64.encode('abc') === 'YWJj', 'base64');
  check(new URL('https://a.b/c?d=1').searchParams.get('d') === '1', 'url');
  coda.secrets.set('s', 'v');
  check(coda.secrets.get('s') === 'v', 'secrets');
  check(coda.decrypt.lrcxTiming('[kuwo:013]')(300, 100).start === 200, 'lrcx');
  check(typeof require === 'undefined' && typeof process === 'undefined', 'isolation');

  const songs = Array.from({ length: 12 }, (_, i) => ({
    id: String(i + 1), title: '测试歌曲 ' + (i + 1), artists: [{ id: 'a1', name: '测试歌手' }],
    album: { id: 'al1', name: '测试专辑' }, durationMs: 8000, coverUrl: base + '/cover.svg?i=' + i,
  }));
  const lists = [{ id: 'p1', title: '我的歌单', trackCount: 12, ownerId: '42', coverUrl: base + '/cover.svg?i=1' },
    { id: 'p2', title: '收藏歌单', trackCount: 12, ownerId: '7', isSubscribed: true, coverUrl: base + '/cover.svg?i=2' }];
  let liked = [songs[0]];
  let polls = 0;
  const comments = [{ id: 'c1', content: '好听', time: Date.now(), likedCount: 3, user: { id: 1, nickname: '路人' } }];
  coda.sources.register({
    id: 'netease',
    capabilities: {
      'search@1': { async searchSongs() { return { items: songs }; }, async suggestions(k) { return [k + ' 1']; } },
      'playback.audio@1': { qualities: ['standard'], async getAudioSource() { return { url: base + '/a.wav', quality: 'standard', format: 'wav' }; } },
      'lyrics@1': { async getLyrics() { return { main: { format: 'yrc', text: '[0,2000](0,1000,0)你好(1000,1000,0)世界\n[2000,2000](2000,2000,0)第二行' }, translation: '[00:00.00]hello world' }; } },
      'auth@1': {
        async createQr() { polls = 0; return { key: 'k', url: 'https://example.com/login' }; },
        async checkLogin() { return ++polls > 1 ? { status: 'confirmed', credentials: { token: 't' } } : { status: 'scanned' }; },
        async getProfile() { return { userId: '42', nickname: '测试用户' }; },
        async restoreSession() {},
      },
      'library@1': { async getUserPlaylists() { return lists; }, async getLikedSongs() { return liked; }, async getUserAlbums() { return [{ id: 'al1', title: '测试专辑' }]; } },
      'catalog@1': {
        async getPlaylistDetail(p) { return { playlist: p, songs }; },
        async getAlbumDetail(a) { return { album: a, songs }; },
        async getArtistDetail(a) { return { artist: a, songs }; },
      },
      'recommendations@1': {
        async getDailySongs() { return songs; },
        async getPersonalFm() { return songs.slice(0, 3); },
        async getRecommendedCollections() { return lists; },
      },
      'coda.browse@1': { async getRadarPlaylists() { return lists.map((l) => ({ ...l, subtitle: '从测试歌曲开启' })); } },
      'explore@1': { shelves: [{ id: 's1', title: '华语' }], async getSectionItems() { return { items: lists }; } },
      'mutations@1': {
        async likeSong(s, on) { liked = liked.filter((x) => x.id !== s.id); if (on) liked.push(s); },
        async createPlaylist(name) { const p = { id: 'p' + (lists.length + 1), title: name, trackCount: 0, ownerId: '42' }; lists.push(p); return p; },
        async updatePlaylistTracks() {},
        async renamePlaylist(p, n) { return n; },
      },
      'coda.comments@1': {
        async getComments() { return { comments, total: comments.length }; },
        async postComment(s, c) { comments.unshift({ id: 'c' + (comments.length + 1), content: c, time: Date.now(), user: { id: 42, nickname: '测试用户' } }); },
        async likeComment() {},
      },
      'coda.cloud@1': { async getCloudTracks() { return { items: [{ song: songs[0], fileSize: 1000 }], size: 1000, maxSize: 100000 }; } },
      'coda.stats@1': { async getPlayRanking() { return [{ song: songs[0], playCount: 9 }]; } },
    },
  });
};
