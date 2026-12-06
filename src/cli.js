#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { CACHE_FILE, readJson, writeJson } from './config.js';
import { login } from './oauth.js';
import { spotify } from './spotify.js';
import { tidal } from './tidal.js';
import { MatchCache, describe, sync } from './sync.js';

const SERVICES = { spotify, tidal };

const HELP = `Sync playlists between Tidal and Spotify.

Usage:
  node src/cli.js login <spotify|tidal>      Log in (opens your browser)
  node src/cli.js list <spotify|tidal>       List your playlists
  node src/cli.js sync <direction> <what> [--dry-run]

Direction (pick one):
  --from spotify --to tidal    One way, Spotify → Tidal
  --from tidal --to spotify    One way, Tidal → Spotify
  --both                       Both ways: each side gets what the other has

What (pick one):
  -p, --playlist <name>        A playlist by name (repeatable)
  --all                        Every playlist you own

Options:
  -n, --dry-run                Show what would change without changing anything

Sync only ever adds: playlists missing on the other side are created, and
missing tracks are appended. Nothing is removed or reordered.`;

function service(name) {
  const s = SERVICES[name?.toLowerCase()];
  if (!s) throw new Error(`Expected "spotify" or "tidal", got "${name ?? ''}"`);
  return s;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      both: { type: 'boolean' },
      playlist: { type: 'string', short: 'p', multiple: true },
      all: { type: 'boolean' },
      'dry-run': { type: 'boolean', short: 'n' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, arg] = positionals;

  if (values.help || !command) return console.log(HELP);

  if (command === 'login') {
    const s = service(arg);
    await login(s.name);
    console.log(`Logged in to ${s.label} as ${(await s.me()).name}.`);
    return;
  }

  if (command === 'list') {
    const s = service(arg);
    const playlists = await s.listPlaylists();
    for (const p of playlists) console.log(`${String(p.trackCount ?? '?').padStart(5)}  ${p.name}`);
    console.log(`\n${playlists.length} playlists on ${s.label}`);
    return;
  }

  if (command === 'sync') {
    let directions;
    if (values.both) {
      if (values.from || values.to) throw new Error('Use either --both or --from/--to, not both.');
      directions = [[spotify, tidal], [tidal, spotify]];
    } else {
      if (!values.from || !values.to) throw new Error('Say which way: --from <service> --to <service>, or --both.');
      const [src, dst] = [service(values.from), service(values.to)];
      if (src === dst) throw new Error('--from and --to must be different services.');
      directions = [[src, dst]];
    }
    const names = values.playlist ?? [];
    if (!names.length === !values.all) throw new Error('Say what to sync: --playlist <name> (repeatable) or --all.');

    const dryRun = Boolean(values['dry-run']);
    const cache = new MatchCache(readJson(CACHE_FILE, {}));
    let summary;
    try {
      summary = await sync({ directions, names, cache, dryRun });
    } finally {
      if (cache.dirty) writeJson(CACHE_FILE, cache.data);
    }

    const added = summary.reduce((n, r) => n + r.added.length, 0);
    const missing = summary.flatMap((r) => r.missing.map((t) => ({ ...r, track: t })));
    console.log(`\n${dryRun ? 'Dry run — would add' : 'Done — added'} ${added} tracks across ${summary.length} playlist syncs.`);
    if (missing.length) {
      console.log(`\n${missing.length} tracks could not be found on the other service:`);
      for (const m of missing) console.log(`  [${m.playlist}] ${describe(m.track)} (not on ${SERVICES[m.to].label})`);
    }
    return;
  }

  throw new Error(`Unknown command "${command}".\n\n${HELP}`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
