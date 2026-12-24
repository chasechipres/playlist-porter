# CLAUDE.md

A static web page that imports Exportify CSVs into Spotify using the visitor's own developer app.
Live at https://chasechipres.github.io/playlist-porter/. README.md covers features and behaviour;
the ground rules and PR workflow below are binding.

@CONTRIBUTING.md

## Commands
- `npm install`: only turns on the git hooks; there are no packages.
- `npm test`: all tests. One file: `node --test tests/csv.test.js`.
- `python -m http.server 8000 --bind 127.0.0.1 --directory docs`: serve the page locally.

## Layout
`docs/` is the live site, not documentation: merging to `main` publishes it. Modules in `docs/js/`:
- `app.js`: page wiring; its header comment gives the order of events.
- `files.js`, `zip.js`, `csv.js`: picked or dropped files to playlist rows.
- `names.js`: playlist names, and matching them to existing playlists.
- `flow.js`, `viz.js`: flow order, and drawing its preview.
- `importer.js`: `planCsv` only reads, `applyPlan` writes.
- `auth.js`, `spotify.js`: PKCE sign-in and Web API calls.
- `demo.js`: in-memory stand-in for `SpotifyClient`, used by the example import.
- `ai.js`: the AI step: numbered table out, checked answer back, CSVs rebuilt from the original rows.

`claude-page/` is the source of a Claude artifact that shares those modules; its README says how to publish it.

## Keep intact
- Nothing is written to Spotify until the user has confirmed the review. Keep `planCsv` read-only.
- When the importer or page calls a new `SpotifyClient` method, add it to `demo.js` and to the
  fakes in `tests/helpers.js` too.
- An AI answer only ever picks track numbers. Rebuild playlists from the loaded rows; never take a
  Track URI, name or artist from the answer.
- Never commit personal CSVs. Only the samples in `docs/sample/` are tracked.
