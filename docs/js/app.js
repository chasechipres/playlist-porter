// Page wiring. The order of events:
//   1. load files (no account needed) and check them: names, flow order, preview;
//      optionally hand them to Claude and load the playlists it answers with
//   2. Import: set up the Spotify app and sign in only now, if needed
//   3. plan (read-only) and show a review
//   4. write to Spotify only after the user confirms, then show the results

import {
  Auth,
  CLIENT_ID_HELP,
  authorizeUrl,
  challengeFor,
  forgetApp,
  isValidClientId,
  loadClientId,
  makeState,
  makeVerifier,
  saveClientId,
} from "./auth.js";
import { AiError, EXAMPLES, allPlaylists, buildLibrary, playlistCsv, promptText, readAnswer, readLink } from "./ai.js";
import { firstArtist, readRows } from "./csv.js";
import { audioFeaturesWarning, collectCsvs, summarize, summaryText } from "./files.js";
import { DemoSpotify, exampleFor } from "./demo.js";
import { camelot, flowOrder } from "./flow.js";
import { applyPlan, chosenTrack, clashingPlans, planCsv, planParts, reportCsv, sharedTargets } from "./importer.js";
import { defaultName, matchPlaylist } from "./names.js";
import { SpotifyClient } from "./spotify.js";
import { energyPoints, keyHue, pickImage, placeholderCover, smoothPath } from "./viz.js";

const PKCE_KEY = "playlist-porter:pkce"; // sign-in in this tab (fallback)
const POPUP_KEY = "playlist-porter:popup-state"; // sign-in running in a popup
const AUTH_CHANNEL = "playlist-porter:auth"; // popup -> this page
const FILES_CHANNEL = "playlist-porter:files"; // a tab with files loaded -> the tab a Claude page link opened

// The page that runs inside Claude (source in claude-page/). It takes the same copied text as an
// ordinary Claude chat, which is always offered beside it: the page may not run for every account.
const CLAUDE_PAGE = "https://claude.ai/artifact/RFJ2AqSjzUguaYLRAv648U";

const $ = (id) => document.getElementById(id);
const redirectUri = location.origin + location.pathname.replace(/index\.html$/, "");
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

let files = []; // [{file, rows, error, ...UI}]
let running = false;
let owned = null; // the user's own playlists, once fetched
let loadingOwned = false;
let setupWanted = false; // Import was clicked before an app was set up
let keepApp = null; // puts back the app that Change app forgot, until another is saved
let pendingAuth = null; // {verifier, state} while sign-in runs in a popup
let checking = null; // AbortController while the review is being prepared
let popupClosed = false; // the sign-in window went away without an answer (yet)
let pendingImport = false; // go on to the review once signed in
let plans = null; // [{f, plan}] shown in the review, until written or changed
let reviewApi = null; // the client that made them: it remembers its searches
let unfinished = null; // after an error: {todo, done}, the plans still to write and the results so far
let step = 1; // the one open step: 1 Load, 2 Check, 3 Import
let isSample = false; // the bundled example is loaded: its import is a demo
let demoApi = null; // the pretend Spotify the example imports into
let demoOwned = null; // its playlists, once listed
let importLine = ""; // step 3's one-line summary once something was written
let ai = null; // what was last copied for Claude: {lib, sent, before: [{file, name}]}
let aiApplied = false; // the loaded playlists are Claude's, so they can be undone
let flowBeforeAi = false; // whether Flow order was on before that
let aiWaiting = null; // {answer, sent} from a link, until the files it was made from are loaded

function store(storage) {
  // Storage can throw in some privacy modes; fall back to memory.
  try {
    storage.setItem("playlist-porter:probe", "1");
    storage.removeItem("playlist-porter:probe");
    return storage;
  } catch {
    const m = new Map();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  }
}
const local = store(window.localStorage);
const session = store(window.sessionStorage);

/** Auth for the saved Client ID, or null until a valid one has been saved. */
function auth() {
  const clientId = loadClientId(local);
  return clientId ? new Auth({ clientId, redirectUri, storage: local }) : null;
}

function client(a, { signal } = {}) {
  const onWait = (s, why) => progress(why === "busy" ? `Spotify asked us to slow down; waiting ${s}s…` : `Spotify isn't answering; trying again in ${s}s…`);
  return new SpotifyClient(a, { onWait, signal });
}

/** A plain sign-in or import problem shown in step 3, or clear it with "". */
function authMessage(text, { offerSameTab = false } = {}) {
  $("auth-message").textContent = text;
  $("auth-box").hidden = !text;
  $("sign-in-here").hidden = !offerSameTab;
  if (text) step = 3;
}

/** Open one step; the others collapse to their one-line summary. */
function goTo(n) {
  if (running) return;
  step = n;
  render();
  document.querySelector(`.step[data-step="${n}"]`).scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function progress(text) {
  $("progress").textContent = text;
}

function log(text, { url, error } = {}) {
  const li = document.createElement("li");
  li.textContent = text;
  if (error) li.className = "error";
  if (url) {
    li.append(" ");
    const a = Object.assign(document.createElement("a"), { href: url, target: "_blank", rel: "noopener", textContent: "Open" });
    li.append(a);
  }
  $("log").append(li);
  $("log-box").hidden = false;
}

const usable = () => files.filter((f) => !f.error);
const flowOn = () => $("flow").checked;
const updateMode = () => document.querySelector('input[name="mode"]:checked').value;
const flowStartOf = (f) => (flowOn() ? Number(f.start.value) || null : undefined);
const nameOf = (f) => f.nameInput.value.trim();

function render() {
  const a = auth();
  const signedIn = !!a && a.isSignedIn();
  const needsNewScope = !signedIn && !!a && a.hasToken();

  // Spotify connection: shown once an app is set up, or when Import needs one.
  $("connect").hidden = isSample || !(a || setupWanted);
  $("setup").hidden = !!a;
  $("cancel-change-app").hidden = !keepApp; // a first setup has nothing to go back to
  $("connected").hidden = !a;
  $("auth-status").textContent = pendingAuth
    ? popupClosed ? "The Spotify window was closed. Sign in again to continue." : "Finish signing in in the Spotify window…"
    : signedIn
      ? "Signed in to Spotify"
      : needsNewScope
        ? "Sign in again to let the page find your existing playlists"
        : "Not signed in";
  $("auth-status").classList.toggle("ok", signedIn);
  $("app-id").textContent = a ? `…${a.clientId.slice(-6)}` : "";
  $("sign-in").hidden = signedIn;
  $("sign-out").hidden = !signedIn;
  $("sign-in").disabled = !a || running;
  $("sign-in-help").hidden = signedIn;
  $("change-app").disabled = running;
  const typed = $("client-id").value.trim();
  $("save-client-id").disabled = !isValidClientId(typed);
  $("client-id-error").textContent = CLIENT_ID_HELP;
  $("client-id-error").hidden = !typed || isValidClientId(typed);

  // The steps: one open, the ones reached collapse to a summary line.
  const list = usable();
  const importable = list.length > 0;
  const reached = Math.max(!list.length ? 1 : importable ? 3 : 2, $("auth-box").hidden ? 1 : 3);
  if (step > reached) step = reached;
  for (const sec of document.querySelectorAll(".step")) {
    const n = Number(sec.dataset.step);
    sec.dataset.state = n === step ? "open" : n <= reached ? "closed" : "locked";
    // A closed body is still in the page while it slides shut: keep focus out.
    sec.querySelector(".step-body").inert = n !== step;
  }
  for (const b of document.querySelectorAll("[data-goto]")) {
    const n = Number(b.dataset.goto);
    b.disabled = running || n > reached;
    if (b.classList.contains("step-head")) b.setAttribute("aria-expanded", String(n === step));
    else {
      b.dataset.state = n < step ? "done" : n === step ? "current" : "todo";
      if (n === step) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    }
  }
  $("load-line").textContent = list.length ? `${plural(list.length, "playlist")} loaded${isSample ? " (example)" : ""}` : "";
  $("check-line").textContent = list.length ? (flowOn() ? "Flow order" : "Playlist order") : "";
  $("import-line").textContent = importLine;
  $("sample-note").hidden = !isSample;
  $("to-import").disabled = running || !importable;

  // Step 2: the AI step and the files.
  $("ai").hidden = !list.length;
  for (const el of document.querySelectorAll("#ai button, #ai textarea, #ai input")) el.disabled = running;
  $("ai-undo").disabled = running;
  const summary = summarize(list.map((f) => f.rows));
  $("summary").textContent = summaryText(summary);
  $("flow").disabled = running;
  $("flow-settings").hidden = !flowOn();
  const warning = audioFeaturesWarning(summary, flowOn());
  $("audio-warning").textContent = warning;
  $("audio-warning").hidden = !warning;
  for (const f of list) renderTarget(f, signedIn);
  markClashes(list);
  for (const f of list) {
    renderCover(f);
    f.nameInput.disabled = running;
    f.startLabel.textContent = nameOf(f) || f.file.name;
    f.start.disabled = running || !f.start.value; // "" when the file has no tempo/key data
    renderPreview(f);
  }

  // Step 3: import.
  const notReady = list.filter((f) => !f.ready);
  $("import").disabled = running || !importable || notReady.length > 0;
  $("import").textContent = isSample ? "Run a demo import" : list.length > 1 ? `Import ${list.length} playlists` : "Import";
  $("import-hint").textContent = isSample
    ? "Demo: a pretend Spotify inside this page plays the part, so no account is needed and nothing is sent to Spotify."
    : notReady.length
    ? `Name each playlist, give each file a playlist of its own, and choose which to update where several match (step 2).`
    : !a
      ? "You'll connect your Spotify app first. Nothing changes until you confirm."
      : !signedIn
        ? "You'll sign in first. Nothing changes until you confirm."
        : "Nothing changes in Spotify until you confirm.";
  for (const el of [$("public"), ...document.querySelectorAll('input[name="mode"]')]) el.disabled = running;
  $("stop-checking").hidden = !checking;
  $("review").hidden = !plans;
  $("review-searches").inert = running;
  $("review-title").textContent = isSample ? "Demo review: nothing will be sent to Spotify" : "Check before writing to Spotify";
  $("confirm").disabled = running;
  $("cancel-review").disabled = running;
  $("write-rest").hidden = !unfinished;
  $("write-rest").disabled = running;
}

/** Anything that changes what would be written discards the current review. */
function changed() {
  plans = null;
  render();
}

// ---------- Step 1 and 2: files ----------

/** Start-track picker for flow order, listing rows that have tempo and key. */
function startPicker(f) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", `Starting track for ${f.file.name}`);
  for (const r of f.rows) {
    const code = camelot(r.key, r.mode);
    if (!code || !(r.tempo > 0)) continue;
    const artist = firstArtist(r.artists);
    select.append(new Option(`${r.name || r.uri}${artist ? ` – ${artist}` : ""} (${code}, ${Math.round(r.tempo)} BPM)`, String(r.row)));
  }
  if (!select.options.length) select.append(new Option("No Tempo/Key/Mode data: CSV order will be kept", ""));
  select.addEventListener("change", changed);
  return select;
}

async function selectFiles(list, { sample = false } = {}) {
  if (running) return;
  isSample = sample;
  demoApi = sample ? new DemoSpotify({ delay: 90 }) : null;
  demoOwned = null;
  ai = null;
  aiApplied = false;
  const { csvs, errors } = await collectCsvs([...list]);
  await showFiles(csvs.map((file) => ({ file })));
  const problems = [...errors.map((e) => `${e.name}: ${e.message}`), ...files.filter((f) => f.error).map((f) => f.error)];
  if (!files.length && list.length && !errors.length) problems.push("No .csv or .zip files in that selection.");
  $("load-errors").textContent = problems.join(" ");
  $("load-errors").hidden = !problems.length;
  if (aiWaiting && usable().length) await applyWaiting();
}

/** List playlist CSVs in step 2: [{file, name?}], where `name` replaces the
 *  default from the file name. */
async function showFiles(items) {
  importLine = "";
  files = await Promise.all(
    items.map(async ({ file, name }) => {
      try {
        const text = await file.text();
        return { file, name, text, rows: readRows(text, file.name) };
      } catch (e) {
        return { file, error: e.message, reason: e.reason ?? "couldn't be read" };
      }
    })
  );

  plans = null;
  unfinished = null;
  $("results").hidden = true;
  $("ai-result").hidden = !aiApplied;
  if (!ai) resetAi();
  const ul = $("file-list");
  const pickers = $("start-pickers");
  ul.replaceChildren();
  pickers.replaceChildren();
  for (const f of files) {
    const li = document.createElement("li");
    const meta = document.createElement("span");
    meta.className = f.error ? "meta bad" : "meta";
    meta.textContent = f.error ? f.reason : plural(f.rows.length, "row");
    if (f.error) {
      meta.title = f.error;
      li.append(Object.assign(document.createElement("span"), { textContent: f.file.name }), meta);
      ul.append(li);
      continue;
    }
    // Editable name for a new playlist; it's also what's matched against the
    // user's existing playlists.
    f.nameInput = Object.assign(document.createElement("input"), { type: "text", className: "name-input", value: f.name ?? defaultName(f.file.name) });
    f.nameInput.setAttribute("aria-label", `Playlist name for ${f.file.name}`);
    f.nameInput.addEventListener("input", changed);
    f.target = Object.assign(document.createElement("div"), { className: "target" });
    f.picks = new Map(); // tracks chosen in the review, so they outlast Back and a new Import
    // The example has no Spotify links on purpose: it's never imported.
    f.searchCount = isSample ? 0 : f.rows.filter((r) => !r.uri && (r.name || r.isrc)).length;
    f.details = Object.assign(document.createElement("details"), { className: "preview" });
    f.details.append(document.createElement("summary"), Object.assign(document.createElement("div"), { className: "chart" }), document.createElement("ol"));
    const more = Object.assign(document.createElement("button"), { type: "button", className: "link", hidden: true });
    more.addEventListener("click", () => {
      f.showAll = true;
      f.previewBuilt = false;
      renderPreview(f);
    });
    f.details.append(more);
    f.details.addEventListener("toggle", () => renderPreview(f));
    f.cover = Object.assign(document.createElement("span"), { className: "cover", hidden: true });
    f.cover.append(Object.assign(document.createElement("span"), { className: "initial" }));
    li.append(f.cover, f.nameInput, meta, f.target, f.details);
    ul.append(li);

    // Flow settings stay together: each file's start track sits under the toggle.
    f.start = startPicker(f);
    f.startLabel = document.createElement("span");
    const row = Object.assign(document.createElement("label"), { className: "start-row" });
    row.append(f.startLabel, f.start);
    pickers.append(row);
  }
  renderAiSources();
  if (usable().length) step = 2;
  render();
  if (step === 2) $("step-check").scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (!isSample) loadOwned();
}

/** The bundled example: one playlist with tempo, key, mode and energy, shown
 *  in flow order with its preview open. Its import runs against DemoSpotify. */
async function loadSample() {
  try {
    const resp = await fetch("sample/Sunset_Drive.csv");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const file = new File([await resp.text()], "Sunset_Drive.csv", { type: "text/csv" });
    $("flow").checked = true;
    await selectFiles([file], { sample: true });
    if (files[0]?.details) files[0].details.open = true;
  } catch (e) {
    $("load-errors").textContent = `Couldn't load the example (${e.message}).`;
    $("load-errors").hidden = false;
  }
}

/** Rows in the order they'd be imported: flow order when it's on. Cached,
 *  because flow ordering a big playlist takes a moment. */
function orderedRows(f) {
  const key = flowOn() ? `flow:${f.start.value}` : "csv";
  if (f.orderKey !== key) {
    f.orderKey = key;
    f.ordered = flowOn() ? flowOrder(f.rows, Number(f.start.value) || null).rows : f.rows;
    f.previewBuilt = false;
  }
  return f.ordered;
}

/** The collapsible track list. Built only while open. */
function renderPreview(f) {
  const [summary, chart, ol, more] = f.details.children;
  summary.textContent =
    `Preview ${plural(f.rows.length, "track")}` +
    (flowOn() ? " in flow order" : "") +
    (f.searchCount ? ` · ${f.searchCount} to match by name` : "");
  if (!f.details.open) return;
  const rows = orderedRows(f);
  if (f.previewBuilt) return;
  f.previewBuilt = true;
  // Where each track was in the list, so it can glide to its new place (FLIP).
  const before = new Map([...ol.children].map((li) => [li.dataset.row, listTop(ol, li)]));
  chart.replaceChildren(...(flowOn() ? [energyChart(rows)].filter(Boolean) : []));
  const shown = f.showAll ? rows : rows.slice(0, PREVIEW_ROWS);
  more.hidden = shown.length === rows.length;
  more.textContent = `Show all ${plural(rows.length, "track")}`;
  ol.replaceChildren(
    ...shown.map((r) => {
      const li = document.createElement("li");
      li.dataset.row = r.row;
      const hue = flowOn() && r.tempo > 0 ? keyHue(camelot(r.key, r.mode)) : null;
      if (hue) li.append(swatch(hue, "span"));
      li.append(Object.assign(document.createElement("span"), { textContent: r.name || r.uri || "(no name)" }));
      if (r.artists) li.append(Object.assign(document.createElement("span"), { className: "artist", textContent: ` – ${firstArtist(r.artists)}` }));
      const tag = (text, cls = "") => li.append(" ", Object.assign(document.createElement("span"), { className: `tag ${cls}`, textContent: text }));
      const code = camelot(r.key, r.mode);
      if (flowOn() && code && r.tempo > 0) tag(`${code} · ${Math.round(r.tempo)} BPM`);
      if (isSample) return li; // never imported, so no import tags
      if (r.uri.startsWith("spotify:local:")) tag("local file: skipped", "bad");
      else if (!r.uri && (r.name || r.isrc)) tag("matched by name search", "search");
      else if (!r.uri) tag("no URI or name: skipped", "bad");
      return li;
    })
  );
  if (before.size && !reducedMotion()) glide(ol, before);
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** An item's position within its list, unaffected by page scroll or by the
 *  chart above the list appearing. */
const listTop = (ol, li) => li.getBoundingClientRect().top - ol.getBoundingClientRect().top + ol.scrollTop;

/** Animate list items from their old positions to their new ones. Only items
 *  near the visible part of the list move; the rest just appear. */
function glide(ol, before) {
  const view = { top: ol.scrollTop - 200, bottom: ol.scrollTop + ol.clientHeight + 200 };
  for (const li of ol.children) {
    const from = before.get(li.dataset.row);
    if (from === undefined) continue;
    const to = listTop(ol, li);
    const dy = from - to;
    if (!dy || to > view.bottom || to < view.top) continue;
    // A track coming from far off-screen fades in rather than flying across.
    const far = Math.abs(dy) > ol.clientHeight;
    li.animate(
      [{ transform: `translateY(${dy}px)`, opacity: far ? 0 : 1 }, { transform: "none", opacity: 1 }],
      { duration: 520, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" }
    );
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/** A key colour mark: hollow for minor (A), filled for major (B). */
function swatch({ hue, minor }, tag) {
  const el = tag === "span" ? document.createElement("span") : svgEl(tag);
  el.setAttribute("class", `keyed ${minor ? "key-a" : "key-b"}${tag === "span" ? " swatch" : ""}`);
  el.style.setProperty("--key-hue", hue);
  return el;
}

/** Long lists start with the first PREVIEW_ROWS tracks and a button for the rest. */
const PREVIEW_ROWS = 1000;
let chartIds = 0;

/** The set's energy as a curve: the line shades from key colour to key colour,
 *  and each track is a dot in its key's colour. It draws itself in. Only the
 *  flow-ordered tracks (with tempo and key) are drawn. Null if no Energy. */
function energyChart(rows, { width = 600, height = 96, pad = 10, maxR = 6 } = {}) {
  const flowed = rows.filter((r) => camelot(r.key, r.mode) && r.tempo > 0);
  const values = flowed.map((r) => (r.energy >= 0 && r.energy <= 1 ? r.energy : null));
  const known = values.filter((v) => v !== null);
  if (!known.length) return null;
  // Fit the range the set uses, so its shape shows even if every track is loud.
  const min = Math.max(0, Math.min(...known) - 0.05);
  const max = Math.min(1, Math.max(...known) + 0.05);
  const points = energyPoints(values, { width, height, pad, min, max });
  const line = smoothPath(points);
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "energy draw", role: "img" });
  svg.setAttribute(
    "aria-label",
    `Energy across ${plural(flowed.length, "track")}: from ${known[0].toFixed(2)} up to ${Math.max(...known).toFixed(2)}, ending at ${known.at(-1).toFixed(2)}`
  );
  const first = points[0];
  const last = points.at(-1);
  const id = `energy-grad-${++chartIds}`;
  const grad = svgEl("linearGradient", { id, gradientUnits: "userSpaceOnUse", x1: first.x, x2: last.x === first.x ? first.x + 1 : last.x, y1: 0, y2: 0 });
  for (const p of points) {
    const stop = swatch(keyHue(camelot(flowed[p.i].key, flowed[p.i].mode)), "stop");
    stop.setAttribute("offset", last.x === first.x ? 0 : (p.x - first.x) / (last.x - first.x));
    grad.append(stop);
  }
  const defs = svgEl("defs");
  defs.append(grad);
  svg.append(
    defs,
    svgEl("path", { d: `${line} L${last.x} ${height} L${first.x} ${height} Z`, class: "area" }),
    svgEl("path", { d: line, class: "line", stroke: `url(#${id})`, pathLength: 1 })
  );
  const r = Math.max(2.5, Math.min(maxR, (width / 2) / flowed.length));
  for (const p of points) {
    const row = flowed[p.i];
    const code = camelot(row.key, row.mode);
    const dot = swatch(keyHue(code), "circle");
    for (const [k, v] of Object.entries({ cx: p.x, cy: p.y, r })) dot.setAttribute(k, v);
    dot.style.setProperty("--d", (p.i / Math.max(1, flowed.length - 1)).toFixed(3));
    const title = svgEl("title");
    title.textContent = `${row.name || row.uri} · ${code} · ${Math.round(row.tempo)} BPM · energy ${row.energy.toFixed(2)}`;
    dot.append(title);
    svg.append(dot);
  }
  return svg;
}

/** The hero: the example playlist's energy curve, large, in flow order. */
async function drawHero() {
  try {
    const resp = await fetch("sample/Sunset_Drive.csv");
    if (!resp.ok) return;
    const rows = flowOrder(readRows(await resp.text(), "Sunset_Drive.csv"), null).rows;
    const chart = energyChart(rows, { width: 700, height: 150, pad: 14, maxR: 7.5 });
    if (chart) $("hero-curve").replaceChildren(chart);
  } catch {
    // The hero is decoration: the page works without it.
  }
}

// ---------- Step 2: rework the playlists with Claude ----------
// The page sends nothing. It copies a numbered table for the visitor to paste
// into Claude, and reads the track numbers that come back (see ai.js).

/** The library as it's loaded now, with the names in the fields. */
const currentLibrary = () => buildLibrary(usable().map((f) => ({ name: nameOf(f) || defaultName(f.file.name), text: f.text })));

function aiMessage(text) {
  $("ai-message").textContent = text;
  $("ai-message").hidden = !text;
}

function resetAi() {
  $("ai-paste").hidden = true;
  $("ai-answer").value = "";
  aiMessage("");
}

/** Which playlists to include, when there's more than one. */
function renderAiSources() {
  const list = usable();
  $("ai-sources").hidden = list.length < 2;
  $("ai-source-list").replaceChildren(
    ...list.map((f) => {
      const label = Object.assign(document.createElement("label"), { className: "check" });
      f.aiBox = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
      f.aiBox.addEventListener("change", renderAiCount);
      label.append(f.aiBox, " ", Object.assign(document.createElement("span"), { textContent: `${nameOf(f)} (${plural(f.rows.length, "track")})` }));
      return label;
    })
  );
  renderAiCount();
}

function renderAiCount() {
  const chosen = usable().filter((f) => f.aiBox?.checked);
  const tracks = chosen.reduce((n, f) => n + f.rows.length, 0);
  $("ai-count").textContent = `Playlists to include: ${chosen.length} of ${usable().length}`;
  $("ai-size").textContent = tracks > 3000 ? `${tracks.toLocaleString()} tracks is a lot for one chat message. Include fewer playlists if Claude says it's too long.` : "";
  $("ai-size").hidden = tracks <= 3000;
}

async function copyForClaude() {
  const lib = currentLibrary();
  const sent = allPlaylists(lib).filter((p) => usable()[p - 1].aiBox.checked);
  const request = $("ai-request").value.trim();
  if (!request) {
    aiMessage("Say what you'd like first, or pick an example.");
    $("ai-request").focus();
    return;
  }
  if (!sent.length) return aiMessage("Include at least one playlist.");
  ai = { lib, sent, before: usable().map((f) => ({ file: f.file, name: f.nameInput.value })) };
  aiMessage("");
  const text = promptText(lib, request, { sent });
  try {
    await navigator.clipboard.writeText(text);
    $("ai-manual").hidden = true;
  } catch {
    // No clipboard access: show the text to copy by hand.
    $("ai-manual").value = text;
    $("ai-manual").hidden = false;
    $("ai-manual").select();
  }
  $("ai-copied").textContent = $("ai-manual").hidden ? "Copied." : "Your browser didn't allow copying, so copy the text above yourself.";
  $("ai-paste").hidden = false;
  $("ai-open").focus();
}

/** Load the playlists an answer describes, in place of the ones it was made
 *  from. Playlists that weren't sent stay as they are. */
async function applyAnswer(answer, { lib, sent, before }) {
  const result = readAnswer(answer, lib, sent);
  // The oldest date of the files used, so "keep songs added since the export"
  // keeps at least as much as it would have.
  const lastModified = Math.min(...sent.map((p) => before[p - 1].file.lastModified));
  const made = result.playlists.map(({ name, tracks }) => ({
    name,
    file: new File([playlistCsv(lib, tracks)], `${name}.csv`, { type: "text/csv", lastModified }),
  }));
  const rest = before.filter((_, i) => !sent.includes(i + 1));
  ai = { lib, sent, before };
  if (!aiApplied) flowBeforeAi = flowOn();
  aiApplied = true;
  aiWaiting = null;
  $("ai-waiting").hidden = true;
  $("flow").checked = false; // it would undo the order that was asked for
  const count = result.playlists.reduce((n, p) => n + p.tracks.length, 0);
  $("ai-result-text").textContent = [
    `Claude's version is loaded: ${plural(made.length, "playlist")}, ${plural(count, "track")}, all from your own files.`,
    result.unused ? `${plural(result.unused, "track")} from the originals ${result.unused === 1 ? "isn't" : "aren't"} in any of them.` : "",
    result.unknown ? `${plural(result.unknown, "track number")} in the answer matched nothing of yours and ${result.unknown === 1 ? "was" : "were"} left out.` : "",
    result.empty.length ? `Left out because no tracks fit: ${result.empty.join(", ")}.` : "",
    rest.length ? `${plural(rest.length, "other playlist")} stayed as ${rest.length === 1 ? "it was" : "they were"}.` : "",
  ].filter(Boolean).join(" ");
  // The paste box stays: Claude can be asked for another version in the same chat.
  $("ai-answer").value = "";
  aiMessage("");
  $("ai").open = false;
  await showFiles([...made, ...rest]);
}

async function readPasted() {
  const text = $("ai-answer").value;
  if (!text.trim() || running || !ai) return;
  try {
    // A copied link from the Claude page works here too.
    const link = await readLink(text);
    await applyAnswer(link?.answer ?? text, link ? { ...ai, sent: link.sent } : ai);
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    aiMessage(e.message);
  }
}

async function undoAi() {
  if (running || !ai) return;
  aiApplied = false;
  $("flow").checked = flowBeforeAi;
  await showFiles(ai.before);
}

/** Someone came back from the Claude page: the link has the new playlists as
 *  track numbers, so the CSVs they're made of are needed too. Another open tab
 *  may still have them; if not, ask for the files again. */
async function handleLink() {
  if (!location.hash.startsWith("#ai=")) return;
  const hash = location.hash;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    aiWaiting = await readLink(hash);
    if (!aiWaiting) throw new AiError("That link is incomplete. Go back to the Claude page and open it again, or copy the answer instead.");
    const { library } = aiWaiting.answer;
    const before = (await filesFromHere(library)) ?? (await filesFromOtherTab(library)) ?? (await filesFromExample(library));
    if (before) {
      await applyAnswer(aiWaiting.answer, { lib: await libraryOf(before), sent: aiWaiting.sent, before });
      return;
    }
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    aiWaiting = null;
    $("load-errors").textContent = e.message;
    $("load-errors").hidden = false;
  }
  $("ai-waiting").hidden = !aiWaiting;
  goTo(1);
}

const libraryOf = async (items) =>
  buildLibrary(await Promise.all(items.map(async ({ file, name }) => ({ name: name ?? defaultName(file.name), text: await file.text() }))));

/** The files this tab has loaded or last copied, if they're the ones. */
function filesFromHere(code) {
  if (ai?.lib.code === code) return ai.before;
  return usable().length && currentLibrary().code === code ? usable().map((f) => ({ file: f.file, name: f.nameInput.value })) : null;
}

function filesFromOtherTab(code) {
  return new Promise((done) => {
    const id = makeState();
    const timer = setTimeout(() => done(null), 1000);
    filesWanted = (data) => {
      if (data.reply !== id) return;
      clearTimeout(timer);
      done(data.items.map(({ fileName, text, lastModified, name }) => ({ name, file: new File([text], fileName, { type: "text/csv", lastModified }) })));
    };
    filesChannel.postMessage({ want: code, id });
  });
}

/** The bundled example a link was made from, if it was, so it comes back
 *  without any files of your own. */
async function filesFromExample(code) {
  const example = await exampleFor(code, async (name) => {
    const resp = await fetch(`sample/${name}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.text();
  });
  if (!example) return null;
  isSample = true;
  demoApi = new DemoSpotify({ delay: 90 });
  demoOwned = null;
  return example.map(({ fileName, name, text }) => ({ name, file: new File([text], fileName, { type: "text/csv" }) }));
}

/** The files a link was waiting for may just have been loaded. */
async function applyWaiting() {
  const before = usable().map((f) => ({ file: f.file, name: f.nameInput.value }));
  const lib = currentLibrary();
  if (lib.code !== aiWaiting.answer.library) {
    $("load-errors").textContent = "These aren't the files Claude worked on, so its changes are still waiting. Load the same Exportify zip or CSVs, or continue with these as they are.";
    $("load-errors").hidden = false;
    goTo(1); // where that message and the drop zone are
    return;
  }
  try {
    await applyAnswer(aiWaiting.answer, { lib, sent: aiWaiting.sent, before });
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    aiWaiting = null;
    $("ai-waiting").hidden = true;
    $("load-errors").textContent = e.message;
    $("load-errors").hidden = false;
    goTo(1);
  }
}

// Tabs of this page, in this browser only, ask each other for loaded files.
let filesWanted = null;
const filesChannel = new BroadcastChannel(FILES_CHANNEL);
filesChannel.onmessage = async ({ data }) => {
  if (data?.reply) return filesWanted?.(data);
  const items = data?.want && !isSample ? filesFromHere(data.want) : null;
  if (!items) return;
  const plain = items.map(async ({ file, name }) => ({ name, fileName: file.name, lastModified: file.lastModified, text: await file.text() }));
  filesChannel.postMessage({ reply: data.id, items: await Promise.all(plain) });
};

// ---------- Theme ----------

const THEME_KEY = "playlist-porter:theme";
// Dark on a first visit, whatever the system prefers; light only once chosen.
const currentTheme = () => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

function renderTheme() {
  const theme = currentTheme();
  const other = theme === "dark" ? "light" : "dark";
  $("theme-toggle").setAttribute("aria-label", `Switch to ${other} theme`);
  $("theme-toggle").title = `Switch to ${other} theme`;
  document.querySelector('meta[name="theme-color"]').content = theme === "dark" ? "#121212" : "#fbfbf9";
}

/** Switch theme and remember the choice in this browser. */
function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  local.setItem(THEME_KEY, next);
  renderTheme();
}

/** Once signed in, the cover of the playlist a file updates, or a generated
 *  tile for a new one (or until a choice is made between several). */
function renderCover(f) {
  const show = !!owned && !isSample && !!nameOf(f);
  f.cover.hidden = !show;
  if (!show) return;
  const playlist = f.choice?.playlist;
  const url = playlist ? pickImage(playlist.images) : null;
  const name = playlist?.name ?? nameOf(f);
  const key = `${url}|${name}`;
  if (f.coverKey === key) return;
  f.coverKey = key;
  // The tile sits underneath, so a cover that fails to load still shows something.
  const { hues, initial } = placeholderCover(name);
  f.cover.style.setProperty("--ph-a", hues[0]);
  f.cover.style.setProperty("--ph-b", hues[1]);
  f.cover.firstChild.textContent = initial;
  f.cover.title = !playlist ? `New playlist “${name}”` : url ? `Cover of “${name}”` : `“${name}” has no cover yet`;
  f.cover.querySelector("img")?.remove();
  if (url) {
    const img = Object.assign(document.createElement("img"), { src: url, alt: "", loading: "lazy", referrerPolicy: "no-referrer" });
    img.addEventListener("error", () => img.remove());
    f.cover.append(img);
  }
}

/** Fetch the user's own playlists once, so each file can show what it updates. */
async function loadOwned() {
  const a = auth();
  if (owned || loadingOwned || !a?.isSignedIn() || !files.length) return;
  loadingOwned = true;
  render();
  try {
    owned = await client(a).ownedPlaylists();
  } catch (e) {
    authMessage(e.message);
  } finally {
    loadingOwned = false;
    render();
  }
}

const trackCount = (p) => {
  const n = p.items?.total ?? p.tracks?.total;
  return Number.isFinite(n) ? ` (${plural(n, "track")})` : "";
};

/** Show which playlist a file will update, and set f.choice / f.ready.
 *  f.choice is passed to planCsv: {playlist} to update, "new" to create, or
 *  undefined to match automatically. Before sign-in nothing is shown. */
function renderTarget(f, signedIn) {
  const name = nameOf(f);
  const show = (text, cls = "") => {
    f.ambiguousSig = null; // the choice list is rebuilt if it comes back
    f.target.className = `target ${cls}`;
    f.target.replaceChildren(text);
  };
  f.choice = undefined;
  f.ready = !!name;
  if (!name) return show("Enter a name for this playlist.", "bad");
  if (isSample || !owned) return show(loadingOwned ? "Looking up your playlists…" : "");
  const match = matchPlaylist(owned, name);
  if (match.status === "none") return show("New playlist");
  if (match.status === "match") {
    f.choice = { playlist: match.playlist };
    return show(`Updates your playlist “${match.playlist.name}”${trackCount(match.playlist)}`, "ok");
  }
  // Several match and none is exact: ask rather than guess.
  const sig = match.candidates.map((p) => p.id).join() + "|" + name;
  if (f.ambiguousSig !== sig) {
    f.ambiguousSig = sig;
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Which playlist ${f.file.name} updates`);
    select.append(new Option("Several of your playlists match this name. Choose one…", ""));
    match.candidates.forEach((p, i) => select.append(new Option(`Update “${p.name}”${trackCount(p)}`, String(i))));
    select.append(new Option(`Create a new playlist “${name}”`, "new"));
    select.addEventListener("change", changed);
    f.ambiguousSelect = select;
    f.ambiguousCandidates = match.candidates;
    f.target.replaceChildren(select);
  }
  const v = f.ambiguousSelect.value;
  f.target.className = v ? "target" : "target bad";
  f.ambiguousSelect.disabled = running;
  f.ready = !!v;
  if (v === "new") f.choice = "new";
  else if (v) f.choice = { playlist: f.ambiguousCandidates[Number(v)] };
}

const quoted = (names) => names.map((n) => `“${n}”`).join(", ");

/** Files that would write to the same playlist aren't ready: the later one would
 *  replace the earlier one's tracks. Known once the user's playlists are. */
function markClashes(list) {
  if (isSample || !owned) return;
  const clashes = sharedTargets(list.map((f) => (!f.ready ? [] : f.choice?.playlist ? [f.choice] : [{ name: nameOf(f) }])));
  list.forEach((f, i) => {
    f.target.querySelector(".clash")?.remove();
    if (!clashes[i].length) return;
    f.ready = false;
    const others = quoted(clashes[i].map((j) => list[j].file.name));
    f.target.classList.add("bad");
    f.target.append(
      Object.assign(document.createElement("span"), {
        className: "clash",
        textContent: ` Also the playlist for ${others}: the last one written would replace the other's tracks. Rename one of them.`,
      })
    );
  });
}

// ---------- Step 3: sign in only when importing ----------

function startImport() {
  if (running) return;
  if (isSample) return prepare();
  const a = auth();
  pendingImport = true;
  authMessage("");
  if (!a) {
    setupWanted = true;
    render();
    $("connect").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  if (!a.isSignedIn()) return signIn();
  prepare();
}

/** Sign in in a popup, so the files loaded in this page stay put. The popup
 *  must open straight from the click, before any await, or it's blocked. */
function signIn() {
  const a = auth();
  if (!a || running) return;
  const popup = window.open("", "playlist-porter-sign-in", "popup,width=520,height=720");
  if (!popup) {
    authMessage(
      "Your browser blocked the Spotify sign-in window. Allow pop-ups for this page and try again, or sign in in this tab (you'll need to add your files again afterwards).",
      { offerSameTab: true }
    );
    render();
    return;
  }
  const verifier = makeVerifier();
  const state = makeState();
  pendingAuth = { verifier, state };
  popupClosed = false;
  watchPopup(popup, state);
  local.setItem(POPUP_KEY, state);
  render();
  challengeFor(verifier).then((challenge) => {
    popup.location.href = authorizeUrl(a.clientId, redirectUri, challenge, state);
  });
}

/** Say so when the sign-in window is closed early. The sign-in stays open for an
 *  answer all the same, because some pages make an open window look closed. */
function watchPopup(popup, state) {
  const timer = setInterval(() => {
    if (pendingAuth?.state !== state) return clearInterval(timer);
    if (!popup.closed) return;
    clearInterval(timer);
    popupClosed = true;
    render();
  }, 1000);
}

/** Fallback: sign in by leaving the page. Loaded files are lost. */
async function signInHere() {
  const a = auth();
  if (!a) return;
  const verifier = makeVerifier();
  const state = makeState();
  session.setItem(PKCE_KEY, JSON.stringify({ verifier, state, clientId: a.clientId }));
  location.assign(authorizeUrl(a.clientId, redirectUri, await challengeFor(verifier), state));
}

async function finishSignIn(code, verifier) {
  const a = auth();
  try {
    await a.exchangeCode(code, verifier);
    // Check access straight away, so an allowlist problem shows up now.
    await client(a).request("GET", "/me");
    log("Signed in to Spotify.");
  } catch (e) {
    pendingImport = false;
    authMessage(e.message);
    render();
    return;
  }
  owned = null;
  render();
  if (pendingImport && files.length) await prepare();
  else loadOwned();
}

/** Returns true when this page is the sign-in popup and should do nothing else. */
async function handleRedirect() {
  const params = new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return false;
  history.replaceState(null, "", redirectUri); // don't leave the code in the address bar
  const state = params.get("state");

  // This is the popup: hand the result to the page that started sign-in.
  if (state && state === local.getItem(POPUP_KEY)) {
    local.removeItem(POPUP_KEY);
    const channel = new BroadcastChannel(AUTH_CHANNEL);
    channel.postMessage({ state, code: params.get("code"), error: params.get("error") });
    channel.close();
    const done = params.has("code") ? "Signed in." : "Sign-in didn't finish.";
    document.querySelector("main").replaceChildren(
      Object.assign(document.createElement("p"), { className: "lede", textContent: `${done} You can close this window and go back to playlist-porter.` })
    );
    window.close();
    return true;
  }

  // Sign-in in this tab (the fallback).
  const saved = JSON.parse(session.getItem(PKCE_KEY) || "null");
  session.removeItem(PKCE_KEY);
  if (params.get("error") === "access_denied") return authMessage("Sign-in was cancelled on Spotify's page."), false;
  if (params.has("error")) return authMessage(`Spotify sign-in failed: ${params.get("error")}`), false;
  if (!saved || saved.state !== state) return authMessage("Sign-in state mismatch. Please sign in again."), false;
  if (!isValidClientId(saved.clientId)) return false;
  saveClientId(local, saved.clientId);
  await finishSignIn(params.get("code"), saved.verifier);
  if (!files.length) authMessage("Signed in. Add your files again to continue.");
  return false;
}

const authChannel = new BroadcastChannel(AUTH_CHANNEL);
authChannel.onmessage = ({ data }) => {
  if (!pendingAuth || data?.state !== pendingAuth.state) return;
  const { verifier } = pendingAuth;
  pendingAuth = null;
  render();
  if (data.error) {
    pendingImport = false;
    authMessage(data.error === "access_denied" ? "Sign-in was cancelled on Spotify's page." : `Spotify sign-in failed: ${data.error}`);
    return;
  }
  finishSignIn(data.code, verifier);
};

function useTypedClientId() {
  const typed = $("client-id").value.trim();
  if (!isValidClientId(typed)) return render();
  saveClientId(local, typed);
  keepApp = null;
  $("client-id").value = "";
  authMessage("");
  render();
}

function changeApp() {
  if (running) return;
  const previous = loadClientId(local);
  keepApp = forgetApp(local);
  owned = null;
  plans = null;
  setupWanted = true;
  $("client-id").value = previous; // ready to correct, or replace
  authMessage("");
  render();
  $("client-id").focus();
  $("client-id").select();
}

/** Cancel or Escape in the form that Change app opened: go back to the app as it was. */
function cancelChangeApp() {
  if (!keepApp) return;
  keepApp();
  keepApp = null;
  $("client-id").value = "";
  render();
  $("change-app").focus();
  loadOwned();
}

// ---------- Step 3: review, then write ----------

/** Read-only: search, match and work out every playlist's new contents. */
async function prepare() {
  const a = isSample ? null : auth();
  const list = usable();
  if ((!isSample && !a?.isSignedIn()) || !list.length || running) return;
  pendingImport = false;
  running = true;
  checking = new AbortController();
  const { signal } = checking;
  plans = null;
  unfinished = null;
  $("results").hidden = true;
  authMessage("");
  render();
  try {
    const api = isSample ? demoApi : client(a, { signal });
    if (isSample) demoOwned ??= await api.ownedPlaylists();
    else if (!owned) {
      progress("Looking up your playlists…");
      owned = await api.ownedPlaylists();
    }
    render(); // now each file shows what it updates; some may need a choice
    if (list.some((f) => !f.ready)) {
      progress("Some playlists need a look in step 2 (Check): choose which one to update, or rename one of two files for the same playlist. Then click Import again.");
      return;
    }
    const out = [];
    for (const [i, f] of list.entries()) {
      const where = `Checking ${i + 1} of ${list.length}: ${nameOf(f)}`;
      progress(`${where}…`);
      const searches = !f.rows.every((r) => r.uri);
      const plan = await planCsv(f.file.name, await f.file.text(), api, {
        name: nameOf(f),
        owned: isSample ? demoOwned : owned,
        choice: f.choice,
        flowStart: flowStartOf(f),
        mode: updateMode(),
        fileTime: f.file.lastModified,
        picks: f.picks,
        onProgress: (n, of) => {
          signal.throwIfAborted(); // the demo has no client to stop it
          if (searches) progress(n < of ? `${where}, track ${(n + 1).toLocaleString()} of ${of.toLocaleString()}…` : `${where}…`);
        },
      });
      signal.throwIfAborted();
      out.push({ f, plan });
    }
    refuseClashes(out);
    plans = out;
    reviewApi = api;
    progress("");
    renderReview();
    renderMatches();
  } catch (e) {
    progress(signal.aborted ? "Cancelled. Nothing was changed." : "");
    if (!signal.aborted) authMessage(e.message);
  } finally {
    running = false;
    checking = null;
    render();
    if (plans) $("review").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/** Parts of a split playlist only show once planned which playlists they'd write to. */
function refuseClashes(list) {
  const i = clashingPlans(list.map((o) => o.plan)).findIndex((others) => others.length);
  if (i >= 0) throw new Error(`“${list[i].f.file.name}” and another file would write to the same playlist, and the later one would replace the other's tracks. Rename one of them in step 2.`);
}

/** What will be written, playlist by playlist. */
function renderReview() {
  const ul = $("review-list");
  ul.replaceChildren();
  let removed = 0;
  let writes = 0;
  const cutoffs = new Set(); // the dates "since the export" was judged by
  const item = (main, ...details) => {
    const li = document.createElement("li");
    li.append(Object.assign(document.createElement("span"), { className: "what", textContent: main }));
    for (const [text, cls] of details.filter(([text]) => text)) {
      li.append(" · ", Object.assign(document.createElement("span"), { className: `detail ${cls ?? ""}`, textContent: text }));
    }
    ul.append(li);
  };
  for (const { f, plan } of plans) {
    const skipped = plan.skipped.length ? [`${plural(plan.skipped.length, "row")} won't be imported`, "muted"] : [];
    const repeats = plan.repeats ? [`${plan.repeats === 1 ? "1 track is" : `${plan.repeats.toLocaleString()} tracks are`} a repeat of one already in the CSV, and imported again`, "muted"] : [];
    let noted = false; // once per file, on its first playlist
    const notes = () => (noted ? [] : ((noted = true), [repeats, skipped]));
    if (!plan.parts.length) item(`${f.file.name}: nothing to import`, skipped);
    for (const p of plan.parts) {
      if (p.action === "ambiguous") {
        item(`Skip “${p.name}”: several of your playlists match`, ["rename one in Spotify to import this part", "muted"]);
        continue;
      }
      writes++;
      if (p.action === "create") {
        item(`New playlist “${p.name}”: ${plural(p.uris.length, "track")}`, ...notes());
        continue;
      }
      removed += p.removed;
      if (p.kept.length || p.removed) cutoffs.add(f.file.lastModified);
      const localNote = p.removedLocal ? ` (${p.removedLocal} local file${p.removedLocal === 1 ? "" : "s"}, which Spotify's API can't add back)` : "";
      item(
        `Update “${p.name}”: ${plural(p.uris.length, "track")}`,
        [`${p.added} new from the CSV`],
        [p.kept.length ? `${p.kept.length} kept: added in Spotify after the export` : "", "ok"],
        [p.removed ? `${p.removed} removed${localNote}` : "", "bad"],
        ...notes()
      );
    }
  }

  // "Since the export" goes by each file's date, which editing or copying a file
  // changes, so show it where it decided anything.
  const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const [from, to] = [Math.min(...cutoffs), Math.max(...cutoffs)];
  $("review-cutoff").hidden = updateMode() !== "keep" || !cutoffs.size;
  $("review-cutoff").textContent =
    `Songs added in Spotify after ${from === to ? when(from) : `each file's date (${when(from)} to ${when(to)})`} are kept. ` +
    `That's when the ${from === to ? "file was" : "files were"} last saved: if you edited or copied ${from === to ? "it" : "them"} after exporting, songs added in between count as old.`;

  // Confirmation for anything that removes songs from an existing playlist.
  $("review-removal").hidden = !removed;
  const [is, was] = removed === 1 ? ["it's", "was"] : ["they're", "were"];
  $("review-removal").textContent =
    updateMode() === "replace"
      ? `${plural(removed, "song")} will be removed from your existing playlists, because you chose to replace their tracks with exactly the CSV's.`
      : `${plural(removed, "song")} will be removed from your existing playlists: ${is} not in the CSV, and ${was} added before the export (or ${removed === 1 ? "is a local file" : "are local files"}).`;
  const write = isSample ? "Finish the demo" : "Write to Spotify";
  $("confirm").textContent = removed ? `${write} and remove ${plural(removed, "song")}` : write;
  $("confirm").hidden = !writes;
}

const trackLabel = (t) => `“${t.name}” – ${t.artists}`;

/** Name-search matches: the tracks most worth a look, doubtful ones first. Each
 *  can be swapped for another search result, or left out. */
function renderMatches() {
  const box = $("review-searches");
  const doubt = (s) => (s.match ? (s.match.note ? 1 : 2) : 0);
  const searched = plans.flatMap((o) => o.plan.searched.map((s) => ({ ...s, o }))).sort((a, b) => doubt(a) - doubt(b));
  box.replaceChildren();
  box.hidden = !searched.length;
  if (!searched.length) return;
  const details = Object.assign(document.createElement("details"), { open: !isSample, className: "searches" });
  const summary = document.createElement("summary");
  const ol = document.createElement("ol");
  const one = searched.length === 1;
  const count = () => {
    const out = searched.filter((s) => !chosenTrack(s, s.o.f.picks)).length;
    summary.textContent =
      `${plural(searched.length, "track")} had no Spotify link, so ${one ? "it was" : "they were"} matched by name: ` +
      `check ${one ? "it" : "these"}${out ? ` (${out} left out)` : ""}`;
  };
  for (const s of searched) {
    const li = document.createElement("li");
    const from = `“${s.row.name || s.row.isrc}”${s.row.artists ? ` – ${firstArtist(s.row.artists)}` : ""}`;
    const track = chosenTrack(s, s.o.f.picks);
    const to = document.createElement("span");
    to.append(Object.assign(document.createElement("span"), { className: track ? "" : "bad", textContent: track ? trackLabel(track) : s.match ? "left out" : "not found, left out" }));
    if (track?.note) to.append(Object.assign(document.createElement("span"), { className: "bad", textContent: ` (${track.note})` }));
    const change = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: track ? "Change" : "Choose" });
    change.setAttribute("aria-label", `${change.textContent} the track for ${from}`);
    change.addEventListener("click", () => offerChoices(s, { from, to, change, count }));
    li.append(`${from} → `, to, " ", change);
    if (plans.length > 1) li.append(Object.assign(document.createElement("span"), { className: "detail muted", textContent: ` (${nameOf(s.o.f)})` }));
    ol.append(li);
  }
  count();
  details.append(summary, ol);
  box.append(details);
}

/** Swap a match's text for a list of what Spotify's search offers for it. The
 *  list is fetched when asked for, so a review with hundreds of matches needs
 *  no extra searches. */
async function offerChoices(s, { from, to, change, count }) {
  const { picks } = s.o.f;
  change.disabled = true;
  change.textContent = "Searching…";
  let choices;
  try {
    choices = await reviewApi.trackChoices({ ...s.row, firstArtist: firstArtist(s.row.artists) });
  } catch (e) {
    change.disabled = false;
    change.textContent = `Try again (${e.message})`;
    return;
  } finally {
    progress(""); // the client may have said it was waiting
  }
  // Releases that would read the same are one choice.
  const options = new Map();
  for (const t of [chosenTrack(s, picks), s.match, ...choices].filter(Boolean)) {
    const text = [trackLabel(t), t.album, t.explicit && "explicit"].filter(Boolean).join(" · ");
    if (!options.has(text)) options.set(text, t);
  }
  if (!options.size) return change.replaceWith("(nothing similar on Spotify)");
  const tracks = [...options.values()];
  const select = document.createElement("select");
  select.setAttribute("aria-label", `Track for ${from}`);
  select.append(...[...options].map(([text, t], i) => new Option(t.note ? `${text} (${t.note})` : text, String(i))), new Option("Leave this song out", ""));
  select.value = chosenTrack(s, picks) ? "0" : "";
  let last = select.value;
  select.addEventListener("change", async () => {
    if (await pick(s, tracks[select.value] ?? null)) last = select.value;
    else select.value = last;
    count();
    select.focus(); // it can lose focus while the totals are worked out
  });
  to.replaceChildren(select);
  change.remove();
  select.focus();
}

/** Import `track` for a looked-up row (null leaves it out), and bring the review's
 *  totals up to date, so what's written is still exactly what it shows. */
async function pick({ row, o }, track) {
  if (running || !plans) return false;
  const { picks } = o.f;
  const before = [picks.has(row.row), picks.get(row.row)];
  picks.set(row.row, track);
  running = true; // no writing until the totals match
  render();
  try {
    // Reads Spotify only if the new length changes which playlist it goes to.
    const plan = await planParts(o.plan, reviewApi);
    refuseClashes(plans.map((other) => (other === o ? { ...o, plan } : other)));
    o.plan = plan;
    authMessage("");
    return true;
  } catch (e) {
    if (before[0]) picks.set(row.row, before[1]);
    else picks.delete(row.row);
    authMessage(e.message);
    return false;
  } finally {
    running = false;
    renderReview();
    render();
  }
}

/** Write what the review showed, or the part of it that an error left over. */
async function writePlans(todo, done = {}) {
  if (!todo || running) return;
  const a = isSample ? null : auth();
  if (a && !a.isSignedIn()) return authMessage(`Sign in to Spotify again, then click ${plans ? "Write to Spotify" : "Write the rest"}.`), render();
  running = true;
  unfinished = null;
  authMessage("");
  render();
  $("log").replaceChildren();
  const api = isSample ? demoApi : client(a);
  const lists = ["created", "updated", "ambiguous", "skipped"];
  const result = { partial: null };
  for (const k of lists) result[k] = [...(done[k] ?? [])];
  let error = null;
  let at = 0;
  try {
    for (const [i, { plan }] of todo.entries()) {
      at = i;
      progress(`Writing ${i + 1} of ${todo.length}…`);
      const r = await applyPlan(plan, api, { isPublic: $("public").checked, owned: (isSample ? demoOwned : owned) ?? [], log: (text, url) => log(text, { url }) });
      for (const k of lists) result[k].push(...r[k]);
    }
  } catch (e) {
    error = e;
    for (const k of lists) result[k].push(...(e.result?.[k] ?? []));
    result.partial = e.result?.partial ?? null;
    unfinished = { todo: [{ ...todo[at], plan: e.rest ?? todo[at].plan }, ...todo.slice(at + 1)], done: result };
    log(e.message, { error: true });
  } finally {
    plans = null;
    running = false;
    progress("");
    showResults(result, error);
    render();
  }
}

function showResults({ created, updated, ambiguous, skipped, partial }, error) {
  $("results-title").textContent = error ? "Stopped by an error" : isSample ? "Demo done" : "Done";
  const parts = [`${created.length} created`, `${updated.length} updated`];
  if (ambiguous.length) parts.push(`${ambiguous.length} skipped because several playlists matched`);
  $("results-summary").textContent =
    parts.join(", ") + "." + (isSample ? " This was a demo: nothing was sent to Spotify. Load your own playlists to import for real." : "");
  importLine = error ? "Stopped by an error" : `${isSample ? "Demo done" : "Done"}: ${parts.slice(0, 2).join(", ")}`;
  const ul = $("results-list");
  ul.replaceChildren();
  const row = (p, what, size = plural(p.count, "track")) => {
    const li = document.createElement("li");
    const name = p.url
      ? Object.assign(document.createElement("a"), { href: p.url, target: "_blank", rel: "noopener", textContent: p.name })
      : Object.assign(document.createElement("span"), { textContent: p.name });
    const bits = [what, size];
    if (p.kept) bits.push(`${p.kept} kept`);
    if (p.removed) bits.push(`${p.removed} removed`);
    li.append(name, Object.assign(document.createElement("span"), { className: "meta", textContent: ` ${bits.join(" · ")}` }));
    ul.append(li);
  };
  created.forEach((p) => row(p, "new"));
  updated.forEach((p) => row(p, "updated"));
  if (partial) row(partial, "unfinished", `at least ${partial.written.toLocaleString()} of ${plural(partial.count, "track")}`);
  $("results-error").hidden = !error;
  $("results-error").textContent = error
    ? `${error.message} ` +
      (partial ? `“${partial.name}” is unfinished: it may be missing tracks, or songs you'd added to it, until you click Write the rest. ` : "") +
      (created.length || updated.length ? `${partial ? "The others" : "The playlists"} listed above are complete. ` : "") +
      `Write the rest picks up where this stopped and writes exactly what you reviewed.`
    : "";
  const link = $("report");
  if (skipped.length) {
    URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(new Blob([reportCsv(skipped)], { type: "text/csv" }));
    link.download = "skipped-tracks.csv";
    link.textContent = `Download the skipped-rows report (${plural(skipped.length, "row")} not imported)`;
  }
  link.hidden = !skipped.length;
  $("results").hidden = false;
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------- Wiring ----------

$("redirect-uri").textContent = redirectUri;
document.querySelectorAll(".redirect-uri-inline").forEach((el) => (el.textContent = redirectUri));
$("copy-redirect").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(redirectUri);
    $("copy-redirect").textContent = "Copied";
    setTimeout(() => ($("copy-redirect").textContent = "Copy"), 1500);
  } catch {}
});
$("client-id").addEventListener("input", render);
$("client-id").addEventListener("keydown", (e) => {
  if (e.key === "Enter") useTypedClientId();
});
$("setup").addEventListener("keydown", (e) => {
  if (e.key === "Escape") cancelChangeApp();
});
$("save-client-id").addEventListener("click", useTypedClientId);
$("change-app").addEventListener("click", changeApp);
$("cancel-change-app").addEventListener("click", cancelChangeApp);
$("sign-in").addEventListener("click", signIn);
$("sign-in-here").addEventListener("click", signInHere);
$("sign-out").addEventListener("click", () => {
  auth()?.signOut();
  owned = null;
  plans = null;
  authMessage("");
  render();
});
for (const input of [$("files"), $("folder")]) {
  input.addEventListener("change", () => {
    const chosen = [...input.files];
    input.value = ""; // or choosing the same file again, once it's fixed, does nothing
    selectFiles(chosen);
  });
}
// One drop zone for CSVs and Exportify's zip.
const drop = $("drop");
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  selectFiles(e.dataTransfer.files);
});
// A file dropped beside the zone would otherwise open in the tab and lose the page.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());
$("flow").addEventListener("change", changed);
$("public").addEventListener("change", changed);
for (const el of document.querySelectorAll('input[name="mode"]')) el.addEventListener("change", changed);
$("import").addEventListener("click", startImport);
$("ai-examples").append(
  ...EXAMPLES.map(({ label, request }) => {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "secondary chip", textContent: label });
    b.addEventListener("click", () => {
      $("ai-request").value = request;
      aiMessage("");
    });
    return b;
  })
);
$("ai-copy").addEventListener("click", copyForClaude);
$("ai-open").href = CLAUDE_PAGE;
$("ai-answer").addEventListener("input", readPasted);
$("ai-undo").addEventListener("click", undoAi);
$("ai-forget").addEventListener("click", () => {
  aiWaiting = null;
  $("ai-waiting").hidden = true;
});
window.addEventListener("hashchange", handleLink);
$("sample").addEventListener("click", loadSample);
$("load-own").addEventListener("click", () => goTo(1));
$("to-import").addEventListener("click", () => goTo(3));
for (const b of document.querySelectorAll("[data-goto]")) b.addEventListener("click", () => goTo(Number(b.dataset.goto)));
$("confirm").addEventListener("click", () => writePlans(plans));
$("write-rest").addEventListener("click", () => writePlans(unfinished?.todo, unfinished?.done));
$("cancel-review").addEventListener("click", changed);
$("stop-checking").addEventListener("click", () => checking?.abort());
window.addEventListener("beforeunload", (e) => {
  if (running) e.preventDefault();
});

$("theme-toggle").addEventListener("click", toggleTheme);

if (!(await handleRedirect())) {
  renderTheme();
  render();
  drawHero();
  await handleLink();
}
