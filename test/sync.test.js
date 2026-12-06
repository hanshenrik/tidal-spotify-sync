import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestMatch, normalizeTitle, score } from '../src/match.js';
import { MatchCache, sync } from '../src/sync.js';
import { parseDuration, toTracks } from '../src/tidal.js';

const track = (id, title, artist, isrc = null, durationMs = 200_000) => ({
  id,
  title,
  artists: [].concat(artist),
  isrc,
  durationMs,
});

/** In-memory stand-in for a streaming service. */
function fakeService(name, catalogue, playlists = {}) {
  let nextId = 1;
  const state = new Map(Object.entries(playlists).map(([n, tracks]) => [`${name}-pl-${nextId++}`, { name: n, tracks }]));
  return {
    name,
    label: name,
    state,
    writes: 0,
    tracksOf(playlistName) {
      return [...state.values()].find((p) => p.name === playlistName)?.tracks.map((t) => t.id);
    },
    async listPlaylists() {
      return [...state].map(([id, p]) => ({ id, name: p.name, description: '', trackCount: p.tracks.length }));
    },
    async getPlaylistTracks(id) {
      return [...state.get(id).tracks];
    },
    async createPlaylist(playlistName) {
      const id = `${name}-pl-${nextId++}`;
      state.set(id, { name: playlistName, tracks: [] });
      this.writes++;
      return { id, name: playlistName, description: '', trackCount: 0 };
    },
    async addTracks(id, ids) {
      this.writes++;
      state.get(id).tracks.push(...ids.map((tid) => catalogue.find((t) => t.id === tid)));
    },
    async findTrack(wanted) {
      return bestMatch(wanted, catalogue);
    },
  };
}

const quiet = () => {};

test('title normalisation ignores featuring credits and remaster notes', () => {
  assert.equal(normalizeTitle('Heroes - 2017 Remaster'), 'heroes');
  assert.equal(normalizeTitle('Umbrella (feat. JAY-Z)'), 'umbrella');
  assert.equal(normalizeTitle('Für Elise (Remastered 2011)'), 'fur elise');
  assert.equal(normalizeTitle('Live Forever'), 'live forever');
});

test('scoring: ISRC wins, live/remix versions and wrong artists are rejected', () => {
  const wanted = track('a', 'Heroes - 2017 Remaster', 'David Bowie', 'GBAAA7700001');
  assert.equal(score(wanted, track('b', 'Something else', 'Nobody', 'gbaaa7700001')), 100);
  assert.ok(score(wanted, track('b', 'Heroes', 'David Bowie', 'OTHER')) > 0);
  assert.equal(score(wanted, track('b', 'Heroes (Live)', 'David Bowie')), 0);
  assert.equal(score(wanted, track('b', 'Heroes', 'The Wallflowers')), 0);
  assert.equal(score(wanted, track('b', 'Heroes', 'David Bowie', null, 400_000)), 0);
});

test('tidal helpers parse durations and JSON:API tracks', () => {
  assert.equal(parseDuration('PT3M45S'), 225_000);
  assert.equal(parseDuration('PT1H0M1.5S'), 3_601_500);
  const [t] = toTracks(
    [
      {
        id: '1',
        type: 'tracks',
        attributes: { title: 'Heroes', version: '2017 Remaster', isrc: 'X', duration: 'PT6M' },
        relationships: { artists: { data: [{ id: '9', type: 'artists' }] } },
      },
    ],
    [{ id: '9', type: 'artists', attributes: { name: 'David Bowie' } }],
  );
  assert.deepEqual(t, { id: '1', title: 'Heroes (2017 Remaster)', artists: ['David Bowie'], isrc: 'X', durationMs: 360_000 });
});

test('one-way sync creates the playlist, appends missing tracks, and is idempotent', async () => {
  const sCat = [track('s1', 'One', 'A', 'I1'), track('s2', 'Two (feat. B)', 'A', 'I2'), track('s3', 'Only Here', 'A', 'I3')];
  const tCat = [track('t1', 'One', 'A', 'I1'), track('t2', 'Two', ['A', 'B'], 'DIFFERENT')];
  const spotify = fakeService('spotify', sCat, { Mix: [...sCat] });
  const tidal = fakeService('tidal', tCat);
  const cache = new MatchCache();

  const [result] = await sync({ directions: [[spotify, tidal]], names: ['mix'], cache, log: quiet });
  assert.deepEqual(tidal.tracksOf('Mix'), ['t1', 't2']);
  assert.deepEqual(result.missing.map((t) => t.id), ['s3']);
  assert.equal(result.created, true);

  const writes = tidal.writes;
  const [again] = await sync({ directions: [[spotify, tidal]], names: ['Mix'], cache, log: quiet });
  assert.equal(again.added.length, 0);
  assert.equal(tidal.writes, writes, 'second run writes nothing');
  assert.deepEqual(tidal.tracksOf('Mix'), ['t1', 't2']);
});

test('dry run changes nothing', async () => {
  const sCat = [track('s1', 'One', 'A', 'I1')];
  const spotify = fakeService('spotify', sCat, { Mix: [...sCat] });
  const tidal = fakeService('tidal', [track('t1', 'One', 'A', 'I1')]);
  const [result] = await sync({ directions: [[spotify, tidal]], cache: new MatchCache(), dryRun: true, log: quiet });
  assert.equal(result.added.length, 1);
  assert.equal(tidal.writes, 0);
  assert.equal(tidal.state.size, 0);
});

test('two-way sync merges both sides without bouncing tracks back', async () => {
  // s2/t2 are the same song but with different ISRCs and titles on each service.
  const sCat = [track('s1', 'One', 'A', 'I1'), track('s2', 'Two - Radio Edit', 'A', 'I2'), track('s4', 'Four', 'D', 'I4')];
  const tCat = [track('t1', 'One', 'A', 'I1'), track('t2', 'Two', 'A', 'OTHER'), track('t4', 'Four', 'D', 'I4')];
  const spotify = fakeService('spotify', sCat, { Shared: [sCat[0], sCat[1]], 'Spotify only': [sCat[0]] });
  const tidal = fakeService('tidal', tCat, { Shared: [tCat[0], tCat[2]], 'Tidal only': [tCat[2]] });
  const cache = new MatchCache();
  const directions = [[spotify, tidal], [tidal, spotify]];

  await sync({ directions, cache, log: quiet });
  assert.deepEqual(tidal.tracksOf('Shared'), ['t1', 't4', 't2']);
  assert.deepEqual(spotify.tracksOf('Shared'), ['s1', 's2', 's4']);
  assert.deepEqual(tidal.tracksOf('Spotify only'), ['t1']);
  assert.deepEqual(spotify.tracksOf('Tidal only'), ['s4']);

  const writes = [spotify.writes, tidal.writes];
  const summary = await sync({ directions, cache, log: quiet });
  assert.equal(summary.reduce((n, r) => n + r.added.length, 0), 0);
  assert.deepEqual([spotify.writes, tidal.writes], writes);
});
