// Additive playlist sync: tracks missing from the destination are appended in
// source order. Nothing is ever removed or reordered.
import { fold, nameKey } from './match.js';

/**
 * Remembers which track on one service corresponds to which on the other, so
 * repeat runs skip the search and a two-way sync does not bounce a track back
 * as a "new" one when the two services disagree on its ISRC or title.
 */
export class MatchCache {
  constructor(data = {}) {
    this.data = data; // { "spotify:<id>": { tidal: "<id>" }, "tidal:<id>": { spotify: "<id>" } }
    this.dirty = false;
  }
  get(from, id, to) {
    return this.data[`${from}:${id}`]?.[to] ?? null;
  }
  set(a, aId, b, bId) {
    (this.data[`${a}:${aId}`] ??= {})[b] = bId;
    (this.data[`${b}:${bId}`] ??= {})[a] = aId;
    this.dirty = true;
  }
}

const playlistKey = (name) => fold(name);

export function findPlaylist(playlists, name) {
  return playlists.find((p) => playlistKey(p.name) === playlistKey(name)) ?? null;
}

/**
 * Copy tracks that `dst` lacks from the source playlist into the destination playlist.
 * Returns { added: Track[], missing: Track[], created: boolean }.
 */
export async function syncPlaylist({ src, dst, srcPlaylist, dstPlaylist, cache, dryRun = false, log = () => {} }) {
  const srcTracks = await src.getPlaylistTracks(srcPlaylist.id);
  const dstTracks = dstPlaylist ? await dst.getPlaylistTracks(dstPlaylist.id) : [];

  const dstIds = new Set(dstTracks.map((t) => t.id));
  const dstIsrcs = new Set(dstTracks.map((t) => t.isrc?.toUpperCase()).filter(Boolean));
  const dstNames = new Set(dstTracks.map(nameKey));

  const added = [];
  const missing = [];
  for (const track of srcTracks) {
    const cached = cache.get(src.name, track.id, dst.name);
    if (cached && dstIds.has(cached)) continue;
    if (track.isrc && dstIsrcs.has(track.isrc.toUpperCase())) continue;
    if (dstNames.has(nameKey(track))) continue;

    let matchId = cached;
    let match = null;
    if (!matchId) {
      match = await dst.findTrack(track);
      if (!match) {
        missing.push(track);
        log(`    ✗ not on ${dst.label}: ${describe(track)}`);
        continue;
      }
      matchId = match.id;
      cache.set(src.name, track.id, dst.name, matchId);
    }
    if (dstIds.has(matchId)) continue;
    dstIds.add(matchId);
    added.push({ ...(match ?? track), id: matchId });
    log(`    + ${describe(track)}`);
  }

  let created = false;
  if (!dryRun && (added.length || !dstPlaylist)) {
    if (!dstPlaylist) {
      dstPlaylist = await dst.createPlaylist(srcPlaylist.name, srcPlaylist.description);
      created = true;
    }
    if (added.length) await dst.addTracks(dstPlaylist.id, added.map((t) => t.id));
  }
  return { added, missing, created: created || (dryRun && !dstPlaylist), dstPlaylist };
}

export const describe = (t) => `${t.artists.join(', ') || 'Unknown artist'} – ${t.title}`;

/**
 * Sync the named playlists (or all, when `names` is empty) in the given directions.
 * `directions` is a list of [src, dst] service pairs; for two-way sync pass both orders.
 */
export async function sync({ directions, names = [], cache, dryRun = false, log = console.log }) {
  const lists = new Map();
  const listFor = async (service) => {
    if (!lists.has(service)) lists.set(service, await service.listPlaylists());
    return lists.get(service);
  };

  const summary = [];
  for (const [src, dst] of directions) {
    const srcLists = await listFor(src);
    const dstLists = await listFor(dst);
    let selected = srcLists;
    if (names.length) {
      selected = [];
      for (const name of names) {
        const playlist = findPlaylist(srcLists, name);
        if (playlist) selected.push(playlist);
        else if (!findPlaylist(dstLists, name) || directions.length === 1) {
          log(`! No playlist named "${name}" on ${src.label}`);
        }
      }
    }

    const seen = new Set();
    for (const srcPlaylist of selected) {
      const key = playlistKey(srcPlaylist.name);
      if (seen.has(key)) {
        log(`! Skipping second ${src.label} playlist named "${srcPlaylist.name}" (names must be unique to pair up)`);
        continue;
      }
      seen.add(key);

      log(`${src.label} → ${dst.label}: ${srcPlaylist.name}`);
      const existing = findPlaylist(dstLists, srcPlaylist.name);
      const result = await syncPlaylist({ src, dst, srcPlaylist, dstPlaylist: existing, cache, dryRun, log });
      if (result.created && result.dstPlaylist) dstLists.push(result.dstPlaylist);
      const verb = dryRun ? 'would add' : 'added';
      log(
        `    ${result.created ? (dryRun ? 'would create playlist, ' : 'created playlist, ') : ''}` +
          `${verb} ${result.added.length}, not found ${result.missing.length}`,
      );
      summary.push({ from: src.name, to: dst.name, playlist: srcPlaylist.name, ...result });
    }
  }
  return summary;
}
