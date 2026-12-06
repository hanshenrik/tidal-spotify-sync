// Track matching across services. A track is { id, title, artists: string[], isrc, durationMs }.

const VERSION_FLAGS = ['live', 'remix', 'acoustic', 'instrumental', 'demo', 'karaoke'];

export function fold(text) {
  return (text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’'`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Title without featuring credits and edition noise ("- 2011 Remaster", "(Deluxe)"). */
export function normalizeTitle(title) {
  const stripped = (title ?? '')
    .replace(/[([](feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, ' ')
    .replace(/\s(feat\.?|ft\.?|featuring)\s.*$/i, ' ')
    .replace(/[([][^)\]]*(remaster|version|edit|mono|stereo|deluxe|bonus|anniversary|explicit)[^)\]]*[)\]]/gi, ' ')
    .replace(/\s-\s[^-]*(remaster|version|edit|mono|stereo|deluxe|bonus|anniversary)[^-]*$/i, ' ');
  return fold(stripped) || fold(title);
}

export function versionFlags(title) {
  const words = new Set(fold(title).split(' '));
  return VERSION_FLAGS.filter((flag) => words.has(flag)).join(',');
}

export function nameKey(track) {
  return `${normalizeTitle(track.title)}|${versionFlags(track.title)}|${fold(track.artists[0])}`;
}

function artistsOverlap(a, b) {
  const left = a.artists.map(fold).filter(Boolean);
  const right = b.artists.map(fold).filter(Boolean);
  return left.some((x) => right.some((y) => x === y || x.includes(y) || y.includes(x)));
}

/**
 * Score how well `candidate` matches `wanted`. 0 means "not the same recording".
 * Same ISRC wins outright; otherwise title, version (live/remix/…) and an artist
 * must agree, and durations may differ by at most 5 seconds.
 */
export function score(wanted, candidate) {
  if (wanted.isrc && candidate.isrc && wanted.isrc.toUpperCase() === candidate.isrc.toUpperCase()) return 100;
  if (normalizeTitle(wanted.title) !== normalizeTitle(candidate.title)) return 0;
  if (versionFlags(wanted.title) !== versionFlags(candidate.title)) return 0;
  if (!artistsOverlap(wanted, candidate)) return 0;
  let points = 50;
  if (wanted.durationMs && candidate.durationMs) {
    const diff = Math.abs(wanted.durationMs - candidate.durationMs);
    if (diff > 5000) return 0;
    points += 20 - diff / 250;
  }
  if (fold(wanted.artists[0]) === fold(candidate.artists[0])) points += 10;
  if (fold(wanted.title) === fold(candidate.title)) points += 5;
  return points;
}

export function bestMatch(wanted, candidates) {
  let best = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    const s = score(wanted, candidate);
    if (s > bestScore) [best, bestScore] = [candidate, s];
  }
  return best;
}

/** Free-text search query for a track: clean title plus main artist. */
export function searchQuery(track) {
  const title = (track.title ?? '')
    .replace(/[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s-\s.*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${title || track.title} ${track.artists[0] ?? ''}`.trim();
}
