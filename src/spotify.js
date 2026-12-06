// Spotify Web API client (endpoints as of the February 2026 changes:
// /playlists/{id}/items, /me/playlists, search limit ≤ 10).
import { createApi } from './oauth.js';
import { bestMatch, searchQuery } from './match.js';

const api = createApi('spotify', 'https://api.spotify.com/v1');

const toTrack = (t) => ({
  id: t.id,
  title: t.name,
  artists: (t.artists ?? []).map((a) => a.name),
  isrc: t.external_ids?.isrc ?? null,
  durationMs: t.duration_ms ?? null,
});

async function* pages(path, query) {
  let page = await api('GET', path, { query });
  while (page) {
    yield* page.items ?? [];
    page = page.next ? await api('GET', page.next) : null;
  }
}

async function search(q) {
  const res = await api('GET', '/search', { query: { q, type: 'track', limit: 10 } });
  return (res?.tracks?.items ?? []).filter(Boolean).map(toTrack);
}

let me;

export const spotify = {
  name: 'spotify',
  label: 'Spotify',

  async me() {
    me ??= await api('GET', '/me');
    return { id: me.id, name: me.display_name ?? me.id };
  },

  /** Playlists the user owns or collaborates on (others' items are not readable). */
  async listPlaylists() {
    const { id } = await this.me();
    const out = [];
    for await (const p of pages('/me/playlists', { limit: 50 })) {
      if (!p || (p.owner?.id !== id && !p.collaborative)) continue;
      out.push({
        id: p.id,
        name: p.name,
        description: p.description ?? '',
        trackCount: p.items?.total ?? p.tracks?.total ?? null,
      });
    }
    return out;
  },

  async getPlaylistTracks(playlistId) {
    const out = [];
    for await (const entry of pages(`/playlists/${playlistId}/items`, { limit: 50 })) {
      const t = entry?.item ?? entry?.track;
      // Skip local files, podcast episodes and removed tracks.
      if (!t || !t.id || entry.is_local || (t.type && t.type !== 'track')) continue;
      out.push(toTrack(t));
    }
    return out;
  },

  async createPlaylist(name, description) {
    const body = { name, public: false };
    if (description) body.description = description.slice(0, 300);
    const p = await api('POST', '/me/playlists', { body });
    return { id: p.id, name: p.name, description: description ?? '', trackCount: 0 };
  },

  async addTracks(playlistId, trackIds) {
    for (let i = 0; i < trackIds.length; i += 100) {
      const uris = trackIds.slice(i, i + 100).map((id) => `spotify:track:${id}`);
      await api('POST', `/playlists/${playlistId}/items`, { body: { uris } });
    }
  },

  async findTrack(wanted) {
    if (wanted.isrc) {
      const hit = bestMatch(wanted, await search(`isrc:${wanted.isrc}`));
      if (hit) return hit;
    }
    return bestMatch(wanted, await search(searchQuery(wanted)));
  },
};
