# tidal-spotify-sync

Sync playlists between Tidal and Spotify, one way or both ways. Runs locally with Node 22+ and has no dependencies.

Sync only ever **adds**: a playlist missing on the other side is created, and missing tracks are appended in order. Nothing is removed or reordered, so a run can't lose anything.

## Setup (once)

Both services need you to register your own "app" to get a client ID. No client secret is used.

1. **Spotify** – at <https://developer.spotify.com/dashboard> create an app, choose *Web API*, and add the redirect URI `http://127.0.0.1:8888/callback`. The app owner needs Spotify Premium.
2. **Tidal** – at <https://developer.tidal.com/dashboard> create an app, add the same redirect URI, and enable the scopes `user.read`, `playlists.read`, `playlists.write` and `search.read`.
3. Copy `.env.example` to `.env` and paste in the two client IDs.
4. Log in to each service (opens your browser):

```bash
node src/cli.js login spotify
```

```bash
node src/cli.js login tidal
```

Logins are kept in `.tokens.json` and refresh on their own.

## Use

```bash
node src/cli.js list spotify
```

```bash
node src/cli.js sync --from spotify --to tidal --playlist "Road trip" --dry-run
```

```bash
node src/cli.js sync --from tidal --to spotify --all
```

```bash
node src/cli.js sync --both --all
```

- `--from X --to Y` copies one way. `--both` makes each side get what the other has.
- `-p, --playlist <name>` picks a playlist by name (repeat it for several). `--all` takes every playlist you own.
- `-n, --dry-run` shows what would change without changing anything.

Playlists are paired by name (case and accents ignored). New playlists are created private on Spotify and unlisted on Tidal.

## How tracks are matched

1. By ISRC, the recording's international ID.
2. Otherwise by searching for title and artist. A hit must have the same title (ignoring "feat." credits and remaster notes), a shared artist, the same kind of version (live, remix, acoustic…), and a length within 5 seconds.

Tracks with no match are listed at the end of the run and left out. Matches are remembered in `.cache/matches.json`, which makes later runs faster and stops a two-way sync from adding a song back under a slightly different name.

## Limits

- Spotify only lets an app read playlists you own or collaborate on, so followed playlists made by others are skipped.
- Local files and podcast episodes on Spotify, and videos on Tidal, are skipped.
- Removing a track on one side does not remove it on the other; with `--both` it will come back.
- Spotify limits search to 10 results a call and rate-limits new apps, so a first run over a large library can be slow. The tool waits and retries when told to.

## Tests

```bash
npm test
```
