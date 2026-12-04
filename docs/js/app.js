// Page wiring: sign-in, file selection, import, report download.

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
import { firstArtist, readRows } from "./csv.js";
import { audioFeaturesWarning, collectCsvs, summarize, summaryText } from "./files.js";
import { camelot } from "./flow.js";
import { importCsv, playlistName, playlistsByName, reportCsv } from "./importer.js";
import { SpotifyClient } from "./spotify.js";

const PKCE_KEY = "playlist-porter:pkce";

const $ = (id) => document.getElementById(id);
const redirectUri = location.origin + location.pathname.replace(/index\.html$/, "");

let files = []; // [{file, rows, error}]
let running = false;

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

/** A plain error in step 1 (sign-in problems), or clear it with "". */
function authMessage(text) {
  $("auth-message").textContent = text;
  $("auth-message").hidden = !text;
}

function log(text, { url, error } = {}) {
  const li = document.createElement("li");
  li.textContent = text;
  if (error) li.className = "error";
  if (url) {
    li.append(" ");
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open";
    li.append(a);
  }
  $("log").append(li);
  li.scrollIntoView({ block: "nearest" });
}

function render() {
  const a = auth();
  const signedIn = !!a && a.isSignedIn();
  const needsNewScope = !signedIn && !!a && a.hasToken();
  $("auth-status").textContent = signedIn
    ? "Signed in"
    : needsNewScope
      ? "Sign in again to let the page find your existing playlists"
      : "Not signed in";
  $("auth-status").classList.toggle("ok", signedIn);
  $("setup").hidden = !!a;
  $("connected").hidden = !a;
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
  const usable = files.filter((f) => !f.error);
  $("import").disabled = running || !signedIn || !usable.length;
  $("import").textContent = usable.length > 1 ? `Import ${usable.length} playlists` : "Import";
  const flow = $("flow").checked;
  $("flow").disabled = running;
  $("flow-help").hidden = !flow;
  const summary = summarize(usable.map((f) => f.rows));
  $("summary").textContent = summaryText(summary);
  $("summary").hidden = !files.length;
  const warning = audioFeaturesWarning(summary, flow);
  $("audio-warning").textContent = warning;
  $("audio-warning").hidden = !warning;
  for (const f of files) {
    if (!f.start) continue;
    f.start.hidden = !flow;
    f.start.disabled = running || !f.start.value; // "" when the file has no tempo/key data
  }
}

/** Start-track picker for flow order, listing rows that have tempo and key. */
function startPicker(f) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", `Starting track for ${playlistName(f.file.name)}`);
  for (const r of f.rows) {
    const code = camelot(r.key, r.mode);
    if (!code || !(r.tempo > 0)) continue;
    const artist = firstArtist(r.artists);
    const option = new Option(
      `Start with: ${r.name || r.uri}${artist ? ` – ${artist}` : ""} (${code}, ${Math.round(r.tempo)} BPM)`,
      String(r.row)
    );
    select.append(option);
  }
  if (!select.options.length) select.append(new Option("No Tempo/Key/Mode data: CSV order will be kept", ""));
  return select;
}

async function signIn() {
  const a = auth();
  if (!a) return;
  const verifier = makeVerifier();
  const state = makeState();
  session.setItem(PKCE_KEY, JSON.stringify({ verifier, state, clientId: a.clientId }));
  location.assign(authorizeUrl(a.clientId, redirectUri, await challengeFor(verifier), state));
}

async function handleRedirect() {
  const params = new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return;
  history.replaceState(null, "", redirectUri); // don't leave the code in the address bar
  const saved = JSON.parse(session.getItem(PKCE_KEY) || "null");
  session.removeItem(PKCE_KEY);
  if (params.get("error") === "access_denied") return authMessage("Sign-in was cancelled on Spotify's page. Click Sign in with Spotify to try again.");
  if (params.has("error")) return authMessage(`Spotify sign-in failed: ${params.get("error")}`);
  if (!saved || saved.state !== params.get("state")) return authMessage("Sign-in state mismatch. Please sign in again.");
  if (!isValidClientId(saved.clientId)) return;
  saveClientId(local, saved.clientId);
  const a = auth();
  try {
    await a.exchangeCode(params.get("code"), saved.verifier);
    // Check access straight away, so an allowlist problem shows up now rather
    // than half-way through an import.
    await new SpotifyClient(a).request("GET", "/me");
    log("Signed in to Spotify.");
  } catch (e) {
    authMessage(e.message);
  }
}

function useTypedClientId() {
  const typed = $("client-id").value.trim();
  if (!isValidClientId(typed)) return render();
  saveClientId(local, typed);
  $("client-id").value = "";
  authMessage("");
  render();
}

function changeApp() {
  if (running) return;
  const previous = loadClientId(local);
  forgetApp(local);
  $("client-id").value = previous; // ready to correct, or replace
  authMessage("");
  render();
  $("client-id").focus();
  $("client-id").select();
}

async function selectFiles(list) {
  if (running) return;
  const { csvs, errors } = await collectCsvs([...list]);
  for (const e of errors) log(`${e.name}: ${e.message}`, { error: true });
  files = await Promise.all(
    csvs.map(async (file) => {
      try {
        return { file, rows: readRows(await file.text(), file.name) };
      } catch (e) {
        return { file, error: e.message };
      }
    })
  );
  const ul = $("file-list");
  ul.replaceChildren();
  if (!files.length && list.length && !errors.length) log("No .csv or .zip files in that selection.", { error: true });
  for (const f of files) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = playlistName(f.file.name);
    const meta = document.createElement("span");
    meta.className = f.error ? "meta bad" : "meta";
    meta.textContent = f.error ? "not a playlist CSV" : `${f.rows.length.toLocaleString()} rows`;
    if (f.error) meta.title = f.error;
    li.append(name, meta);
    if (!f.error) {
      f.start = startPicker(f);
      li.append(f.start);
    }
    ul.append(li);
  }
  render();
}

async function runImport() {
  const a = auth();
  const usable = files.filter((f) => !f.error);
  if (!a || !usable.length) return;
  running = true;
  render();
  $("log").replaceChildren();
  $("report").hidden = true;
  const client = new SpotifyClient(a, {
    onWait: (s) => log(`Spotify rate limit hit; waiting ${s}s and retrying…`),
  });
  const isPublic = $("public").checked;
  const flow = $("flow").checked;
  const skipped = [];
  let createdCount = 0;
  let updatedCount = 0;
  try {
    $("progress").textContent = "Looking up your existing playlists…";
    const existing = playlistsByName(await client.ownedPlaylists());
    for (const [i, f] of usable.entries()) {
      $("progress").textContent = `Importing ${i + 1} of ${usable.length}: ${f.file.name}`;
      const result = await importCsv(f.file.name, await f.file.text(), client, {
        isPublic,
        existing,
        flowStart: flow ? Number(f.start?.value) || null : undefined,
        log: (text, url) => log(text, { url }),
      });
      createdCount += result.created.length;
      updatedCount += result.updated.length;
      skipped.push(...result.skipped);
    }
    $("progress").textContent = `Done: ${createdCount} created, ${updatedCount} updated.`;
  } catch (e) {
    log(e.message, { error: true });
    $("progress").textContent = "Stopped because of an error. Playlists already created or updated stay as they are.";
  } finally {
    // Offer the report even after an error, so earlier skips aren't lost.
    if (skipped.length) {
      const link = $("report");
      URL.revokeObjectURL(link.href);
      link.href = URL.createObjectURL(new Blob([reportCsv(skipped)], { type: "text/csv" }));
      link.download = "skipped-tracks.csv";
      link.textContent = `Download skipped-rows report (${skipped.length} row${skipped.length === 1 ? "" : "s"})`;
      link.hidden = false;
    } else {
      log("No rows skipped.");
    }
    running = false;
    render();
  }
}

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
$("save-client-id").addEventListener("click", useTypedClientId);
$("change-app").addEventListener("click", changeApp);
$("sign-in").addEventListener("click", signIn);
$("sign-out").addEventListener("click", () => {
  auth()?.signOut();
  authMessage("");
  render();
});
$("files").addEventListener("change", (e) => selectFiles(e.target.files));
$("folder").addEventListener("change", (e) => selectFiles(e.target.files));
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
$("import").addEventListener("click", runImport);
$("flow").addEventListener("change", render);
window.addEventListener("beforeunload", (e) => {
  if (running) e.preventDefault();
});

await handleRedirect();
render();
