# playlist-porter

[![CI](https://github.com/chasechipres/playlist-porter/actions/workflows/test.yml/badge.svg)](https://github.com/chasechipres/playlist-porter/actions/workflows/test.yml) · **[Try it live](https://chasechipres.github.io/playlist-porter/)**

**Move playlists into Spotify from CSV files, with no track limits, and optionally re-sequence each one like a DJ set.** One static page: no server, no sign-up, and your files never leave your browser.

**[Try it](https://chasechipres.github.io/playlist-porter/)** on the live site: click **See an example** to load a demo playlist and run a demo import, with no account or Spotify needed.

**How it works**

1. **Load:** export your playlists with [Exportify](https://exportify.net), then drop its zip or your CSVs on the page. They're read in your browser and never uploaded.
2. **Check:** preview each playlist's track order, name it, and optionally have Claude split or regroup it, or turn on Flow order to sequence it like a DJ set.
3. **Import:** sign in with your own Spotify app, look over the review of every change, then write the playlists to Spotify.

<p align="center"><img src="media/hero-dark.png" width="680" alt="The playlist-porter page: its logo, the tagline, and an energy curve that builds, peaks and eases off, with each track's dot coloured by its musical key."></p>

It's a single web page that runs entirely in your browser. It reads [Exportify](https://exportify.net)-style CSVs, signs you in with **your own** Spotify developer app (OAuth Authorization Code + PKCE, no client secret), and creates or updates one playlist per CSV. Your files are read locally and never uploaded anywhere. There's no server: the page talks straight to Spotify.

You can try the whole thing before setting anything up: click **See an example** to load a demo playlist in flow order, then run a **demo import** into a pretend Spotify that lives in the page, from review to results. You can also load your own files and preview each playlist's track order. None of this needs an account. Importing needs **Spotify Premium** (for the developer app's owner) and a free developer app, which the page walks you through when you click **Import**.

<p align="center"><img src="media/demo.gif" width="680" alt="The demo on the live site: See an example loads a 16-track playlist, the Check step draws its energy curve, then Run a demo import shows a review and Finish the demo shows the results. A white ring marks each button pressed."></p>

<sub>The demo import on the live site, with the built-in example playlist (made-up tracks) and the pretend Spotify inside the page. Nothing was sent to Spotify.</sub>

Not affiliated with or endorsed by Spotify.

## Highlights

- **No limits of its own.** Free tiers of playlist-transfer sites stop at a few hundred songs. Here the only cap is Spotify's 10,000 tracks per playlist, and bigger CSVs are split into parts.
- **Private by design.** CSVs are read in the browser, the zip from Exportify is unzipped in the browser, and the page talks only to Spotify: a content security policy has the browser block anything else. No analytics, no backend.
- **Bring your own Spotify app.** Sign-in uses OAuth Authorization Code with PKCE, so there's no client secret to paste or leak. The page walks you through the two-minute setup.
- **Flow order.** Re-sequences a playlist like a DJ set: each next track is in a compatible key on the Camelot wheel and within about 6% BPM, while Spotify's Energy values shape a build, a peak and a cool-down. The preview draws the curve, with each track coloured by its key.
- **Rework with Claude, without editing CSVs.** Say "split this by mood" or "45 minutes for the gym", paste the copied list into a page that runs inside Claude, and one button brings the new playlists back. An ordinary Claude chat works too. Claude answers with track numbers and the page rebuilds the playlists from your own rows, so it can't add a song or change a link.
- **Nothing changes until you confirm.** A review lists every playlist to create or update, every name-search match, and every song that would be removed. A wrong match can be swapped for another track or left out. Updating an existing playlist keeps songs you added in Spotify after the export, unless you choose to replace it exactly.
- **Small and dependency-free.** Plain HTML, CSS and ES modules, no build step, a `node:test` suite that never calls Spotify, and CI on every pull request.

<p align="center"><img src="media/check-dark.png" width="680" alt="Step 2, Check, with the example loaded: a summary line, the Flow order option with its starting track, and the playlist's preview drawn as an energy curve with key-coloured dots."></p>

<p align="center"><img src="media/light-and-mobile.png" width="680" alt="Left: the same page in its light theme. Right: the Check step on a phone-width screen."></p>

<sub>Screenshots of the live site with its built-in example playlist (made-up tracks). No Spotify account was used.</sub>

## Under the hood

- **OAuth in a popup.** Sign-in opens Spotify in a small window, so the files you loaded stay on the page. The popup hands the authorization code back over a `BroadcastChannel`, checked against a random `state`; a same-tab sign-in is the fallback. Tokens refresh automatically, once however many requests need it.
- **Zip reading without a library.** Exportify's **Export All** zip is parsed by hand and inflated with the browser's `DecompressionStream`.
- **A careful API client.** Writes go in batches of 100, `429` responses wait for `Retry-After`, and server errors and dropped connections are retried only for reads, so a write is never applied twice. A request that gets no answer stops after 30 seconds.
- **Reviewed writes.** Importing is split into a read-only plan (search, match, merge with what's already in the playlist) and a write that applies exactly what the review showed.
- **Motion with restraint.** Steps slide open, curves draw themselves in, and preview rows glide to their new places when the order changes (a FLIP animation). All of it switches off under `prefers-reduced-motion`.

## What's tested, and what isn't

- **Automated:** the AI step (the copied table, reading answers, rules, made-up or altered tracks, rebuilt CSVs through the importer's own parser, links, and 10,000 tracks in 30 playlists), CSV parsing, zip reading, PKCE and token refresh, the API client's retries and search matching, planning and writing (create, update, keep or replace, splitting at 10,000, changing or leaving out name matches), flow ordering, playlist naming and the chart helpers. The tests use fakes for `fetch` and Spotify and never touch the network. CI runs them on every pull request and on `main`.
- **Checked by hand:** the live page in desktop and phone-width browsers, both themes, and the example's preview. On desktop, the AI step too: copying, a pasted answer, and links back with the bundled examples.
- **Not yet tried by hand:** live answers from Claude, and the Claude page from an account other than its owner's. Its tests use written answers.
- **Not yet verified against real Spotify:** the popup sign-in hand-off hasn't been tried end to end with a real Spotify account since it was added. Writing playlists relies on the same API client the tests cover, but a real import also depends on Spotify's live rules for development-mode apps. If the popup misbehaves, **Sign in in this tab instead** works around it; please [open an issue](https://github.com/chasechipres/playlist-porter/issues) with what you saw.

## Getting your CSVs: use Exportify

playlist-porter only imports. To get CSVs of your playlists, use [Exportify](https://exportify.net) ([source](https://github.com/pavelkomarov/exportify)). Its exports include more than track lists:

- **Genres**, from each artist's Spotify profile
- **Audio features**: Danceability, Energy, Valence (how happy a track sounds), Tempo, Key, Loudness and more

Step 1 (**Load**) of the page starts with an **Open Exportify** button, with these steps under **How does this work?**:

1. On [exportify.net](https://exportify.net), click **Get Started** and sign in with Spotify. Exportify uses its own Spotify app, so this doesn't need yours.
2. Click **Export All** to download every playlist as one zip (`spotify_playlists.zip`), or click **Export** next to a playlist to download just that one as a CSV.
3. Drop the zip or the CSVs onto playlist-porter's drop zone (or use **Choose files**). The zip is unzipped in your browser, and nothing is uploaded.

Exportify has no settings: audio features are always included when Spotify returns them. After the files load, the page shows a summary such as `11 playlists, 1,240 tracks, 96% with BPM and key`. If **Flow order** is ticked and the files have no Tempo, Key or Mode values, the page warns you. Those columns are missing if a CSV came from another tool, and blank if Spotify didn't return audio features for that export. Export again from Exportify; if they're still blank, untick Flow order.

Exportify names each file after its playlist with spaces replaced by underscores (`Road Trip` becomes `Road_Trip.csv`). You don't need to rename anything: playlist-porter treats underscores and spaces as the same when it looks for your existing playlists, and suggests `Road Trip` as the name for a new one. See [Updating existing playlists](#updating-existing-playlists).

These columns let you re-sort a library by mood, not just by artist. For example, use Genres to pick a family (trap, R&B/pop, hyperpop…), then Valence and Energy to split hype tracks from moody ones, song by song. [Rework with Claude](#rework-with-claude) does that inside the page. You can also do it in a spreadsheet or a script: save each group as its own CSV and keep the `Track URI` column, so every track is added exactly, without a name search.

**Why playlist-porter can't export these itself:** Spotify closed its audio-features endpoint to new developer apps in November 2024. In February 2026 it also removed the bulk artist lookup that genres come from for development-mode apps. Exportify still calls both, through its own long-standing app that every Exportify user signs in to. Your own new app (see below) can't make those calls. Exportify's access is up to Spotify and could end at any time. playlist-porter doesn't depend on it, because importing only needs the `Track URI` column.

## Features

- **No track limits of its own.** Free plans on other playlist-transfer sites cap you at a few hundred songs. The only limit here is Spotify's 10,000 tracks per playlist, and bigger CSVs are split into parts (see below).
- One CSV becomes one playlist. Its name starts as the file name with underscores as spaces, and you can edit it. Drop Exportify's **Export All** zip, several CSVs, or pick a whole folder.
- **Updates instead of duplicating**: if you already own a playlist with a matching name (underscores and spaces count as the same), it's updated rather than duplicated. A new playlist is created only when no name matches.
- **Safe updates**: by default, songs you added to that playlist in Spotify after the export are kept, after the CSV's tracks. You can choose to replace its tracks with exactly the CSV's instead. See [Updating existing playlists](#updating-existing-playlists).
- **Rework with Claude** (optional): split, sort, trim or regroup the loaded playlists by asking in plain words (see [Rework with Claude](#rework-with-claude)).
- **Preview and review before writing**: open any file's preview to see its track order, with tracks that will be matched by name search marked. Clicking **Import** first shows a review of every playlist to be created or updated, the name-search matches (each can be [changed or left out](#check-the-name-matches)), and any songs that will be removed. Nothing changes in Spotify until you click **Write to Spotify**.
- **Results screen**: a link to each created or updated playlist, with track counts, and the skipped-rows report.
- New playlists are **private** by default, with a checkbox to make them public.
- Uses the `Track URI` column when present. If a row has no URI, it searches Spotify by ISRC (the code that identifies a recording) when the row has one, then by track name and artist.
- Keeps the CSV's row order, or optionally sequences it as a DJ-style set (see [Flow order](#flow-order)). The preview draws the set's energy as a small curve and colours each track by its key, so the ordering shows at a glance.
- **See an example**: a bundled demo playlist (`docs/sample/Sunset_Drive.csv`, made-up tracks with tempo, key, mode and energy) loads in flow order, so you can see the preview before going to Exportify.
- **Demo import**: with the example loaded, **Import** becomes **Run a demo import**. It runs the real import code against a pretend Spotify inside the page (`docs/js/demo.js`): the review, **Finish the demo**, and a results screen. Nothing is sent to Spotify and no account is needed. Each made-up track "matches" itself by name search, with a live take and a cover beside it, so the review shows what name matching looks like and you can try changing one, and running it twice shows an update instead of a new playlist.
- Adds tracks in batches of 100 and retries on rate limits (`429` + `Retry-After`).
- Splits playlists over Spotify's 10,000-track cap into `Name (Part 1 of N)`, `Name (Part 2 of N)`, ….
- Skips `spotify:local:` files, unrecognised URIs, rows with no search match and songs you left out in the review, and offers a downloadable report listing them.
- Plain HTML, CSS and JavaScript. No build step, no dependencies, no tracking.

## Look and feel

- **Dark by default, with a light theme.** The page uses a near-black, charcoal and green palette. A first visit is always dark, whatever your system's setting. The sun/moon button in the corner switches theme and remembers your choice in this browser. playlist-porter is unofficial: it doesn't use Spotify's logo or layout.
- **Type**: headings use [Space Grotesk](https://fonts.google.com/specimen/Space+Grotesk), body text your system's font. The font is loaded from [jsDelivr](https://www.jsdelivr.com/) ([Fontsource](https://fontsource.org/) package, pinned to one version with a subresource-integrity hash). It's the only file the page loads from another site, and if it can't load, headings fall back to the system font.
- **The hero** at the top is the bundled example playlist's energy curve in flow order: the line shades from key colour to key colour, with one dot per track. It draws itself in when the page opens.
- **Motion**: steps slide open and closed, energy curves draw themselves in, and when you switch Flow order on or off with a preview open, tracks glide to their new places. If your system asks for reduced motion (`prefers-reduced-motion`, for example Windows' "Animation effects" turned off), all of this is switched off and changes happen instantly.
- **Cover art**: once you're signed in, each file in **Check** shows the cover of the playlist it will update, loaded from Spotify. A new playlist, or one with no cover yet, gets a generated tile instead: two colours and a letter from its name, the same every time for the same name.

## Why bring your own app?

playlist-porter has no shared, built-in Spotify app. Everyone signs in through a free developer app of their own. That's because of two Spotify rules:

- **Development Mode allows at most 5 users per app.** Each user must be added by name and email under the app's **User Management**, and the app owner needs an **active Spotify Premium** subscription, or the app stops working. Spotify applied these rules to new apps from 11 February 2026 and to existing Development Mode apps from 9 March 2026.
- **Extended Quota Mode, which lifts the cap, is for organisations only.** Since 15 May 2025, Spotify only accepts Extended Quota applications from registered businesses with an established, large-scale service. Individual developers and hobby projects can't get it.

One shared app could therefore serve only 5 people, ever. With your own app, the 5-user cap applies only to the people you add yourself, and the page works for anyone who sets one up.

No client secret is involved. The page signs in with OAuth Authorization Code + PKCE, which needs only the public Client ID, so there's no secret to paste, store or leak.

## Set up your Spotify app

The first time you click **Import**, the page shows these steps in short form, with the details under **Why do I need my own app?**. You can load and preview files before this. It takes about two minutes and only has to be done once per browser.

**Before you start:** the app's owner needs an active Spotify Premium subscription.

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), log in and click **Create app**. Enter any name and description.
2. Under **Redirect URIs**, add exactly:
   ```
   https://chasechipres.github.io/playlist-porter/
   ```
   The page shows this address with a Copy button. It must match exactly, including the trailing `/`.
3. Under **Which API/SDKs are you planning to use?**, tick **Web API**. Accept the terms and click **Save**.
4. Open the app's **Settings** and copy the **Client ID**. You don't need the client secret.
5. Open **User Management** and add the name and Spotify account email of everyone who will sign in, **including yourself**: even the owner may need to be listed (5 people max).
6. Paste the Client ID into the page and click **Use this app**.

The page checks that the Client ID looks right (32 characters, 0–9 and a–f) before saving it, and keeps it in this browser's local storage. **Sign in with Spotify** stays disabled until a valid ID is saved. To switch to a different app, click **Change app**. That forgets the saved ID and signs you out. If you change your mind, click **Cancel** in the form, or press Escape, to put both back.

### If sign-in goes wrong

| What you see | What it means |
| --- | --- |
| Spotify's page says **INVALID_CLIENT: Invalid redirect URI** | Your app's Redirect URI doesn't exactly match the page's address. Copy it from the page into the dashboard, save, and sign in again. |
| Spotify's page says **INVALID_CLIENT: Invalid client** | The Client ID is wrong. Click **Change app** and paste it again from your app's Settings. |
| The page says **Spotify refused access (403)** | The Spotify account you signed in with isn't on your app's **User Management** list, or the app owner's Premium has lapsed. Add the account, then sign out and in again. The page checks this right after sign-in. |
| The page says **Your Spotify sign-in has expired** | Spotify ends every sign-in after [6 months](https://developer.spotify.com/blog/2026-06-18-refresh-token-expiration). Click **Sign in with Spotify** again. |
| The page says the Client ID doesn't look right | You pasted something other than the Client ID, such as the client secret or a URL. |

## Use it

The page has three steps, **Load**, **Check** and **Import**, with a slim progress bar at the top. One step is open at a time. A finished step collapses to one line, such as `11 playlists loaded · Change`: click it, or its part of the progress bar, to reopen it. Details sit behind small **How does this work?** toggles.

1. Open https://chasechipres.github.io/playlist-porter/. To look around first, click **See an example**, then **Continue** and **Run a demo import** to walk through the whole flow without Spotify.
2. **Load**: export your playlists from Exportify (see [Getting your CSVs](#getting-your-csvs-use-exportify)), then drop the `spotify_playlists.zip` or the CSVs onto the page. No account is needed yet. The page moves on to **Check**.
3. **Check**: the page shows a summary and lists each file with an editable playlist name and its row count (and, once you're signed in, the cover of the playlist it will update). Open **Preview** to see the track order (the first 1,000, with a button for the rest): tracks without a `Track URI` are tagged **matched by name search**, and local files and unusable rows are tagged as skipped.
   To change the playlists first, open **Rework with Claude** (see [below](#rework-with-claude)).
4. Tick **Flow order** to sequence tracks like a DJ set. The start-track picker for each playlist appears right under it, and previews switch to the flow order, with the energy curve, key colours, and each track's Camelot key and BPM. Click **Continue**.
5. **Import**: tick **Make new playlists public** if you want that, and choose what happens to playlists you already have: **keep songs added in Spotify after the export** (the default) or **replace its tracks with exactly the CSV's**.
6. Click **Import**. The first time, the page asks you to set up your app (see above). Then it opens Spotify's sign-in in a small window, so the files you loaded stay on the page. Once signed in, each file shows which of your playlists it will update.
7. Check the review. It lists each playlist to be created or updated with how many tracks are new, kept and removed, and every name-search match (`"Song" – Artist → "Song (Remastered)" – Artist`, or **not found**), which you can [change or leave out](#check-the-name-matches). It also counts tracks the CSV lists more than once, which are imported as often as they're listed. If any songs will be removed, the button says so: **Write to Spotify and remove 3 songs**. Click **Back** to change something instead.
8. Click **Write to Spotify** and keep the tab open until it finishes. The results show a link to each created or updated playlist, how many tracks it has, and how many songs were kept or removed. If any rows were skipped, a **Download the skipped-rows report** link appears. Step-by-step messages are under **Details**.

If your browser blocks the sign-in window, allow pop-ups for the page, or click **Sign in in this tab instead**. That leaves the page, so you'll need to add your files again afterwards.

The page asks for the `playlist-modify-private` and `playlist-modify-public` permissions, plus `playlist-read-private` so it can find playlists you already have. If you signed in before that permission was added, the page asks you to sign in again. Your Client ID and sign-in token are kept in this browser's local storage. **Sign out** deletes the token. **Change app** deletes both.

### Check the name matches

A row without a Spotify link is looked up by name, and the review lists what was found: songs that weren't found first, then ones where only a different version was, then the rest.

- **Do nothing** and a match is imported as shown. A song that wasn't found is left out.
- **Change** (or **Choose**, when nothing was found) turns the match into a list of what Spotify's search offers for that song, with albums. Pick another track, or **Leave this song out**.

Each choice updates the review straight away, including how many songs will be added and removed, and nothing is written until you click **Write to Spotify**. The list is only fetched when you open it, so a file with hundreds of matches takes no longer to prepare. Your choices are kept if you click **Back** and import again; loading other files, or Claude's version of them, starts over. Songs you leave out are in the skipped-rows report as `left out in the review`.

### Updating existing playlists

When you're signed in and load files, the page lists the playlists in your library and keeps the ones you own (not ones you follow or collaborate on). Each file then shows what it will do: **Will update your playlist "Road Trip" (42 tracks)**, or **Will create a new playlist**.

Each file has an editable **name**. It starts as the file name with underscores turned into spaces (`Road_Trip.csv` → `Road Trip`), and it's matched against your playlists like this:

- **Underscores and spaces count as the same**, so `Road_Trip.csv` matches your playlist "Road Trip", and a playlist really named `lofi_beats` still matches `lofi_beats.csv`. The characters Exportify drops from file names (`/ \ : * ? " < > |`) are ignored too, so `ACDC_Live.csv` matches "AC/DC: Live". Upper and lower case must still match.
- **One match:** it's updated (see [Keep or replace](#keep-or-replace) below). It keeps its real Spotify name, description, cover and public/private setting.
- **Several match:** if exactly one has the name in the field character for character, that one is updated. Otherwise the page asks: the file gets a **Choose one…** list of the matching playlists (with track counts), plus **Create a new playlist**. **Import** stays disabled until you choose. Two playlists with the identical name also count as several.
- **Two files for one playlist:** a write sets the playlist's whole contents, so the second file would replace the first one's tracks. The page names both files and won't import until you rename one. The same goes for two files that would create playlists with the same name.
- **No match:** a new playlist is created with the name in the field. Edit the field to rename it, or to match a different existing playlist.
- If a CSV has no importable tracks, a matching playlist is left untouched.

Split playlists are matched part by part, so `Name (Part 2 of 3)` updates the playlist with that name. If a part matches several playlists, the review says it will be skipped, rather than guessing.

#### Keep or replace

An update makes the playlist the CSV's tracks, in the CSV's order (or flow order). What happens to songs in the playlist that aren't in the CSV depends on the choice in step 3:

- **Keep songs added in Spotify after the export** (default): a song you added in Spotify after you exported the CSV stays, after the CSV's tracks, in the order they were in the playlist. Songs added before the export, and not in the CSV, are removed: you took them out when you edited the CSV.
- **Replace its tracks with exactly the CSV's**: every song not in the CSV is removed.

"After the export" compares each song's **added** date in the playlist with the CSV file's date. For a CSV inside a zip, that's the zip's date, which is when you downloaded the export. Editing, re-saving or copying a CSV can move its date, so the review shows the date it went by whenever it kept or removed songs. It doesn't use Exportify's `Added At` column, because that's the date in the playlist the CSV came from: after re-sorting songs into new mood CSVs, it says nothing about the playlist being updated. If either date is unknown, the song is kept. Local files in the playlist are always removed, because Spotify's API can't add them back; the review counts them separately. The playlist still can't go over 10,000 tracks, so kept songs stop at the cap.

Either way, the review shows how many songs will be removed from each playlist before anything is written, and the **Write to Spotify** button names the number. Tracks are written with `PUT /playlists/{id}/items` for the first 100 and appended in batches of 100.

### Rework with Claude

In **Check**, open **Rework with Claude** to split, sort, trim or regroup what you loaded. You need a Claude account, and it counts toward your own plan. No CSV has to be edited, saved or uploaded.

1. Pick an example (**Split by mood**, **Gym set**, **Road trip**, **By decade**, **Tidy up**, **Quiet focus**) or type what you want. With several playlists loaded, choose which to include.
2. Click **Copy for Claude**, then **Open the Claude page**. Paste there and click **Ask Claude**. The first time, Claude asks you to allow it.
3. Look over the new playlists, ask for changes if you like, then click **Open in playlist-porter**. Keep the first tab open: the new one gets your files from it. The new playlists replace the ones you included; the others stay. **Undo** brings the originals back.

**If the Claude page can't reach Claude from your account**, use a Claude chat instead: paste the same copied text into a [new chat](https://claude.ai/new), send it, copy the answer and paste it into step 2. To adjust the result, ask for a change in the same chat and paste the new answer.

Flow order is switched off when an answer loads, so Claude's order is kept; tick it again to sequence the new playlists.

**Claude can't add or alter tracks.** The copied text numbers every track, and an answer can only list those numbers or give rules such as "energy at least 0.7, sorted by BPM", which the page works out itself. Each playlist is then rebuilt from your original CSV rows, with every column. A number that isn't in your list is dropped and counted, and an answer made for other playlists is refused. Claude can still misjudge a song's mood, so look at the previews.

**What Claude sees:** your request, the playlist names, and each track's name, artists, genres, year, date added, length, BPM, key, energy, mood, danceability and popularity. Track links and the name of whoever added a track are left out. The page itself sends nothing: you paste the text. It was written for Claude, but another AI chat that follows the format works too.

**Big libraries:** a chat message has a size limit, so above about 3,000 tracks the page suggests including fewer playlists.

#### The Claude page

[The Claude page](https://claude.ai/artifact/RFJ2AqSjzUguaYLRAv648U) is a Claude artifact; its source is in [`claude-page/`](claude-page/). You can also start there: drop the Exportify zip or CSVs, ask, preview the playlists, then click **Open in playlist-porter**. That link carries the playlist names and track numbers after the `#`, which browsers don't send to any server. If playlist-porter is still open in another tab of the same browser, the new tab gets your files from it; otherwise it asks for the same zip or CSVs again. Bigger libraries are handled in batches.

Whether its Claude part runs for every visitor isn't confirmed. Claude's help pages disagree: [one](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them) says people sign in and use their own plan, [another](https://support.claude.com/en/articles/9547008-share-artifacts) says the parts that use Claude don't work outside the owner's account. So the site always offers the chat beside it, and the Claude page offers the chat itself when it can't reach Claude.

### Flow order

Tick **Flow order** to reorder each CSV like a DJ set before it's imported. It uses Exportify's `Key`, `Mode`, `Tempo` and `Energy` columns:

- Each track's key and mode become a [Camelot](https://mixedinkey.com/camelot-wheel/) code: minor keys are `A`, major keys are `B` (C major is `8B`, A minor is `8A`).
- A next key is compatible if it has the same code, is one number away with the same letter (`8A` → `7A` or `9A`; `12` wraps to `1`), or is the other letter at the same number (`8A` ↔ `8B`).
- The next track's tempo must be within about 6% of the current one. Half and double time count, so 70 BPM can follow 140 BPM.
- The set starts with the track you pick. At each step, among the tracks that pass both rules, it takes the one whose Energy is closest to the set's target. The target rises in a straight line from the first track's energy to the playlist's highest energy over the first 70% of the set, then eases back down to where it started. Changing key adds a small penalty (one step on the wheel weighs about the same as 0.01 Energy).
- Tracks with tempo and key but no `Energy` value fall back to a tempo build: about 1% faster each step for the first 70%, then about 1% slower.
- If no compatible track is left, it takes the nearest remaining one in tempo and key so nothing is dropped.
- Rows with no tempo, no key (Spotify's `-1`) or no mode go at the end, in CSV order. A CSV with none of these columns keeps its order.

In the preview, the curve above the track list is each track's Energy in set order, scaled to the range the playlist uses. Each dot, and the swatch beside each track, is coloured by its Camelot key. Neighbouring numbers on the wheel get neighbouring hues (30° apart), so a run of compatible keys reads as one colour family. Minor (`A`) and major (`B`) keys at the same number share a colour: minor dots are hollow and major dots are filled. Hover over a dot for its track, key, BPM and energy.

#### Why each column has its own job

- **Key and tempo make the transitions smooth.** They describe how one track meets the next. Compatible keys sound right played over each other, and tempos within about 6% can be beat-matched without obvious speeding up or slowing down. So they're used as rules every step must pass, not as the shape of the set.
- **Energy shapes the set.** Spotify's Energy measures how loud, dense and intense a track feels. That is what a crowd notices as a set builds and winds down. Tempo alone misses it: a fast ballad can be low energy, and a slower rage track can be high energy. Building a set by tempo would push the ballad toward the peak and the rage track toward the start.
- **Tempo is only the fallback for the build.** When a track has no Energy value, its tempo is the next best sign of intensity, so the build leans slightly faster then slower. With Energy available, tempo only keeps transitions blendable.

### CSV format

These are the columns Exportify writes. Other columns are ignored.

| Column | Used for |
| --- | --- |
| `Track URI` (or `Track URL`) | Added exactly when it's a track or episode, as a `spotify:track:` URI or an `open.spotify.com/track/` link |
| `Track Name` | Search fallback when there's no URI |
| `Artist Name(s)` (or older `Artist Name`) | Search fallback; a match must have the same title and share an artist. Exportify separates multiple artists with `;` |
| `Album Name` | Picks between equally good search matches |
| `ISRC` | Finds the exact recording when there's no URI, before the search by name |
| `Key`, `Mode`, `Tempo`, `Energy` | [Flow order](#flow-order) only |

A CSV needs at least a `Track URI`, `Track URL` or `Track Name` column. If you've edited or saved it in a spreadsheet:

- Headings are matched whatever their capitals and spacing, and columns can be separated by commas, semicolons or tabs.
- UTF-8 and UTF-16 files are read as they are. Anything else is read as Windows-1252, Excel's usual choice for a plain CSV in Western languages.
- **A quote that's opened and not closed properly stops that file from loading**, with the line it's on. Reading past it would hide the rows after it, so their songs would be missing without a word.

### Skipped-rows report

The report lists each skipped row. Text in it that a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) has a `'` in front.

```
file,row,track_name,artists,uri,reason
Road Trip.csv,14,My Demo,Me,spotify:local:Me::My Demo:201,local file (not on Spotify)
Road Trip.csv,30,Rare B-Side,Some Band,,no search match
Road Trip.csv,41,Night Drive,Some Band,,left out in the review
```

`row` is the spreadsheet row number, with the header as row 1 and blank rows counted.

## Limits and behaviour

- **10,000 tracks per playlist** (Spotify's cap): larger CSVs become multiple playlists.
- **100 tracks per request**: tracks are added in batches of 100, in order.
- **Rate limits**: on a `429` the page waits for the `Retry-After` time and retries, up to 8 times per request. If Spotify asks for a wait longer than 10 minutes, it stops with an error instead of hanging.
- **Search** returns at most 10 results per query under the 2026 API rules. A row matches only if the result has the same title and shares an artist with the CSV, ignoring case, accents, punctuation and guest credits. That avoids wrong matches but can miss some songs, which you can choose by hand in the review; the ones left out appear in the report. When Spotify only has another version, such as a live take, it's used and marked **a different version** in the review. Remasters count as the same version.
- **Podcast episodes** need a `Track URI` or link. Exportify writes one for each, but a row without it is only looked up among songs.
- **Empty CSVs**: a CSV with column headings but no tracks isn't loaded, and the page names it.
- **Repeated tracks**: a track the CSV lists more than once is imported each time, and the review says how many repeats there are.
- **Folders**: only CSVs directly inside the chosen folder are used, not ones in subfolders.
- **Zips**: every CSV inside is used. The reader handles ordinary zips (stored or deflated, like Exportify's and your operating system's), but not encrypted or over-4 GB (Zip64) ones.
- **Failures part-way through**: playlists already created or updated stay as they are. The results name the playlist it stopped in, which may have only some of its tracks. **Write the rest** picks up there and writes exactly what the review showed, without creating a second playlist or adding a track twice. Use it rather than **Import**: songs you'd added in Spotify that the update was keeping go back in last, and a new import can't see the ones that were missing. Closing the page loses that button.
- **Reading before writing**: the review reads each playlist that will be updated (`GET /playlists/{id}/items`), so preparing it takes a moment for large playlists. If a playlist changes in Spotify between the review and **Write to Spotify**, the write uses what the review showed.
- **Connection problems**: a read that fails is tried 3 more times, then the page says it couldn't reach Spotify. A write isn't repeated, because it may have got through.
- **Cancelling**: while the page prepares the review it shows which track it's on, and **Cancel** stops it. Nothing has been written at that point.

## Development

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). In short: all changes go through squash-merged pull requests, and the CI test check must pass. If you use Claude Code here, a project hook stops it from opening a pull request for this repo until `README.md` has changed on the branch. PRs for other repos opened from the same session are not affected. [CLAUDE.md](CLAUDE.md) has the rules for Claude Code here, including how it should test, report progress and treat other agents, and [Ponytail](https://github.com/DietrichGebert/ponytail)'s rules for keeping changes small.

Commits and pull requests carry no Claude attribution, and three guards keep it that way:

- `npm install` (there are no packages; it only runs `git config core.hooksPath .githooks`) turns on the `commit-msg` hook, which refuses a message with a Claude `Co-Authored-By` line, a "Generated with Claude Code" line or a Claude session link, and an Anthropic author or committer. The `pre-push` hook checks the same things on every commit you push, then runs the tests.
- The **pr-text** workflow checks the PR title and description (a squash merge turns them into the commit on `main`) and every commit on the branch, with the same rules. The footer Claude's cloud sessions add to a description by themselves is removed instead of failing the check. To check a branch by hand: `sh .githooks/check-commits origin/main HEAD`.
- `.claude/settings.json` turns Claude Code's own commit and PR attribution off.

The site is the `docs/` folder, published by GitHub Pages from `main`.

```
docs/
  index.html, style.css
  favicon.svg, og.png   logo and share image (og.png is rendered from tools/og-image.svg)
  sample/          the "See an example" playlist, and a second one for the Claude page
  js/csv.js        CSV parsing
  js/auth.js       PKCE sign-in and token refresh
  js/spotify.js    API calls, retry, search matching
  js/zip.js        in-browser zip reading (DecompressionStream)
  js/files.js      CSV/zip selection, summary, audio-features warning
  js/flow.js       Camelot keys and flow ordering
  js/names.js      default names from file names, matching to existing playlists
  js/importer.js   rows -> plan (create, or update keeping or replacing) -> write; batching, parts, report
  js/viz.js        key colours, the energy curve, cover thumbnails and generated tiles
  js/demo.js       the pretend Spotify behind the example's demo import
  js/ai.js         the AI step: table and prompt, checking an answer, rebuilding CSVs, the link back
  js/app.js        page wiring: steps, preview, sign-in, review, results
claude-page/       the page that runs inside Claude; it shares docs/js/
tests/             node:test suites with a fake fetch; they never call Spotify
.githooks/         commit-msg and pre-push hooks, and the attribution checks the pr-text workflow runs
```

Run the tests with Node 20+:

```bash
npm test
```

### Share image

`docs/og.png` is the picture link previews show (Open Graph and Twitter cards). It's drawn in the site's dark default theme, from `tools/og-image.svg`. To change it, edit the SVG and render it at 1200 × 630 with any SVG renderer, for example headless Edge or Chrome from the repo root:

```bash
msedge --headless=new --hide-scrollbars --force-device-scale-factor=1 --window-size=1200,630 --screenshot=docs/og.png tools/og-image.svg
```

The SVG loads Space Grotesk from jsDelivr, like the page. After replacing the image, bump the `?v=` number on the `og:image` URL in `docs/index.html`, so sites that cached the old preview fetch the new one.

### Screenshots and demo GIF

The pictures in `media/` are screenshots of the live site with the built-in example playlist, never a real Spotify account. `media/demo.gif` is a sequence of 960 × 720 screenshots of the demo import (See an example, Continue, Run a demo import, Finish the demo), scaled to 720 px wide and joined with short crossfades at 10 frames a second. If the page changes, take new screenshots of the same steps and rebuild it with any tool that makes GIFs, for example ffmpeg with `palettegen` and `paletteuse`.

To try the page locally, serve `docs/` over `127.0.0.1` and add that address as an extra Redirect URI in your Spotify app. For example, run `python -m http.server 8000 --bind 127.0.0.1 --directory docs` and add `http://127.0.0.1:8000/`. Spotify only allows plain `http` for loopback IP addresses, so use `127.0.0.1`, not `localhost`.

## License

[MIT](LICENSE)
