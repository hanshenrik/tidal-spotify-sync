// TIDAL API v2 client (JSON:API, https://openapi.tidal.com/v2).
import { createApi } from './oauth.js';
import { bestMatch, searchQuery } from './match.js';

const JSON_API = 'application/vnd.api+json';
const api = createApi('tidal', 'https://openapi.tidal.com/v2', { contentType: JSON_API, accept: JSON_API });

/** "PT3M45S" → milliseconds */
export function parseDuration(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(iso ?? '');
  if (!m) return null;
  return Math.round(((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000);
}

/** Build tracks (with artist names) from a JSON:API document's resources. */
export function toTracks(resources, included = []) {
  const artistNames = new Map(included.filter((r) => r.type === 'artists').map((r) => [r.id, r.attributes?.name]));
  return resources
    .filter((r) => r.type === 'tracks' && r.attributes)
    .map((r) => {
      const { title, version, isrc, duration } = r.attributes;
      return {
        id: r.id,
        title: version && !title.toLowerCase().includes(version.toLowerCase()) ? `${title} (${version})` : title,
        artists: (r.relationships?.artists?.data ?? []).map((a) => artistNames.get(a.id)).filter(Boolean),
        isrc: isrc ?? null,
        durationMs: parseDuration(duration),
      };
    });
}

async function* pages(path, query) {
  let doc = await api('GET', path, { query });
  while (doc) {
    yield doc;
    doc = doc.links?.next ? await api('GET', doc.links.next) : null;
  }
}

let me;

async function country() {
  return (await tidal.me()).country;
}

/** Fetch full tracks, including artist names, by id (20 per request). Keeps input order. */
async function tracksById(ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += 20) {
    const doc = await api('GET', '/tracks', {
      query: { 'filter[id]': ids.slice(i, i + 20), include: 'artists', countryCode: await country() },
    });
    for (const t of toTracks(doc?.data ?? [], doc?.included)) found.set(t.id, t);
  }
  return ids.map((id) => found.get(id)).filter(Boolean);
}

export const tidal = {
  name: 'tidal',
  label: 'Tidal',

  async me() {
    if (!me) {
      const doc = await api('GET', '/users/me');
      const a = doc.data.attributes ?? {};
      me = { id: doc.data.id, name: a.username ?? a.firstName ?? doc.data.id, country: a.country ?? 'US' };
    }
    return me;
  },

  async listPlaylists() {
    const out = [];
    const query = { 'filter[owners.id]': 'me', countryCode: await country() };
    for await (const doc of pages('/playlists', query)) {
      for (const p of doc.data ?? []) {
        out.push({
          id: p.id,
          name: p.attributes?.name ?? '',
          description: p.attributes?.description ?? '',
          trackCount: p.attributes?.numberOfItems ?? null,
        });
      }
    }
    return out;
  },

  async getPlaylistTracks(playlistId) {
    const ids = [];
    const query = { countryCode: await country() };
    for await (const doc of pages(`/playlists/${playlistId}/relationships/items`, query)) {
      for (const item of doc.data ?? []) if (item.type === 'tracks') ids.push(item.id);
    }
    // Duplicates in a playlist collapse to one lookup but keep their positions.
    const byId = new Map((await tracksById([...new Set(ids)])).map((t) => [t.id, t]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  },

  async createPlaylist(name, description) {
    const attributes = { name: name.slice(0, 250), accessType: 'UNLISTED' };
    if (description) attributes.description = description.slice(0, 500);
    const doc = await api('POST', '/playlists', { body: { data: { type: 'playlists', attributes } } });
    return { id: doc.data.id, name, description: description ?? '', trackCount: 0 };
  },

  async addTracks(playlistId, trackIds) {
    for (let i = 0; i < trackIds.length; i += 50) {
      const data = trackIds.slice(i, i + 50).map((id) => ({ id, type: 'tracks' }));
      await api('POST', `/playlists/${playlistId}/relationships/items`, { body: { data } });
    }
  },

  async findTrack(wanted) {
    const countryCode = await country();
    if (wanted.isrc) {
      const doc = await api('GET', '/tracks', {
        query: { 'filter[isrc]': wanted.isrc, include: 'artists', countryCode },
      });
      const hit = bestMatch(wanted, toTracks(doc?.data ?? [], doc?.included));
      if (hit) return hit;
    }
    const q = encodeURIComponent(searchQuery(wanted));
    let doc;
    try {
      doc = await api('GET', `/searchResults/${q}/relationships/tracks`, { query: { countryCode } });
    } catch (err) {
      if (err.status === 404 || err.status === 400) return null;
      throw err;
    }
    const ids = (doc?.data ?? []).filter((r) => r.type === 'tracks').map((r) => r.id).slice(0, 10);
    return ids.length ? bestMatch(wanted, await tracksById(ids)) : null;
  },
};
