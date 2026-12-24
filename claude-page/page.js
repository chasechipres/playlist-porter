// The Claude page: load playlists, ask Claude, preview, and go back to
// playlist-porter with a link. It uses the site's own modules for reading
// files, checking answers and drawing, so the two can't disagree.

import { AiError, EXAMPLES, allPlaylists, buildLibrary, linkHash, playlistCsv, readPrompt } from "../docs/js/ai.js";
import { readRows } from "../docs/js/csv.js";
import { collectCsvs } from "../docs/js/files.js";
import { defaultName } from "../docs/js/names.js";
import { energyPoints, keyHue, smoothPath } from "../docs/js/viz.js";
import { requestCount, rework } from "./ask.js";

const SITE = "https://chasechipres.github.io/playlist-porter/";
const EXAMPLE_FILES = ["Rainy_Sunday.csv", "Sunset_Drive.csv"];
// Shown when the page opens, so it can be tried before asking Claude anything.
const EXAMPLE_RESULT = {
  summary: "Four moods, from a quiet window seat to the last song before the lights come up.",
  playlists: [
    { name: "Rain on the Window", tracks: [9, 1, 14, 5, 13, 4] },
    { name: "Slow Coffee", tracks: [3, 2, 7, 8, 6] },
    { name: "Golden Hour Drive", tracks: [15, 24, 21, 18, 29, 22, 23, 19, 26] },
    { name: "Lights Up", tracks: [28, 16, 12, 10, 30, 20, 11, 27, 17, 25] },
  ],
  unknown: 0,
  unused: 0,
  empty: [],
};

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

let lib = null;
let sent = []; // playlist numbers to hand over
let result = null; // {playlists: [{name, tracks}], unknown, unused, empty, summary}
let history = []; // earlier results, for Undo
let isExample = false;
let exampleResult = false; // `result` is the one written in advance
let running = null; // AbortController while Claude is working
let sample = null; // the artifact's Claude call; null where it isn't available
let sampleKnown = false;
let downloads = null;

function show(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

// ---------- Loading ----------

function useLibrary(next, chosen, { example = false } = {}) {
  lib = next;
  sent = chosen;
  isExample = example;
  result = example ? structuredClone(EXAMPLE_RESULT) : null;
  exampleResult = example;
  history = [];
  show("loadmsg", "");
  show("error", "");
  drawLists();
  draw();
}

async function loadFiles(list, options) {
  const { csvs, errors } = await collectCsvs([...list]);
  const good = [];
  const problems = errors.map((e) => `${e.name}: ${e.message}`);
  for (const f of csvs) {
    const text = await f.text();
    try {
      readRows(text, f.name); // the same check the site makes
      good.push({ name: defaultName(f.name), text });
    } catch {
      problems.push(`${f.name} isn't a playlist CSV.`);
    }
  }
  if (good.length) {
    const next = buildLibrary(good);
    useLibrary(next, allPlaylists(next), options);
  } else if (!problems.length) problems.push("No CSVs in that selection.");
  show("loadmsg", problems.join(" "));
}

function loadPasted() {
  const text = $("paste").value;
  if (!text.trim()) return;
  const read = readPrompt(text);
  $("paste").value = "";
  if (!read) return show("loadmsg", "That isn't what playlist-porter copies. Use its Copy for Claude button, or choose your files here.");
  useLibrary(read.lib, read.sent);
  if (read.request) $("request").value = read.request;
}

async function loadExample() {
  const files = await Promise.all(
    EXAMPLE_FILES.map(async (name) => {
      const resp = await fetch(new URL(`../docs/sample/${name}`, import.meta.url));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return new File([await resp.text()], name);
    })
  );
  await loadFiles(files, { example: true });
}

function drawLists() {
  $("source").textContent = isExample ? "Example: two playlists of made-up songs. Load your own to replace them." : "";
  $("lists").replaceChildren(
    ...allPlaylists(lib).map((n) => {
      const i = n - 1;
      const p = lib.playlists[i];
      const box = el("input", { type: "checkbox", checked: sent.includes(i + 1), id: `list-${i + 1}` });
      box.addEventListener("change", () => {
        sent = box.checked ? [...sent, i + 1].sort((a, b) => a - b) : sent.filter((n) => n !== i + 1);
        draw();
      });
      return el("li", {}, el("label", {}, box, el("span", { textContent: p.name }), el("span", { textContent: plural(p.count, "track") })));
    })
  );
}

// ---------- Asking ----------

const PROBLEMS = {
  not_granted: "Claude wasn't allowed on this page, so nothing was asked. Reload the page to be asked again.",
  rate_limited: "Claude can't take more right now, or you've reached your plan's limit. Try again later.",
  session_expired: "Sign in to Claude again, then retry.",
  refused: "Claude declined that request. Try asking in another way.",
  prompt_too_large: "That's too much for one request. Include fewer playlists.",
};
const NO_CLAUDE =
  "This page can't reach Claude from your account. On playlist-porter, use Copy for Claude in step 2 and paste into any Claude chat instead: it does the same job.";

async function askClaude() {
  if (running || !lib) return;
  const request = $("request").value.trim();
  show("error", "");
  if (!request) return show("error", "Say what should change, or tap an example.");
  if (!sent.length) return show("error", "Tick at least one playlist.");
  if (!sample) return show("error", NO_CLAUDE);
  running = new AbortController();
  draw();
  try {
    const next = await rework({
      lib,
      sent,
      request,
      previous: exampleResult ? null : result?.playlists ?? null,
      onStep: (done, total) => ($("status").textContent = total > 1 ? `Claude is working: ${done} of ${total} parts done` : "Claude is working"),
      ask: async (prompt) => {
        const reply = await sample(prompt, { signal: running.signal });
        if (reply.truncated) throw new AiError("The answer was cut short because it's so long. Include fewer playlists, or ask for a sort or a rule instead of a hand-picked order.");
        return reply.text;
      },
    });
    if (result && !exampleResult) history.push(result);
    result = { ...next, sent: [...sent] };
    exampleResult = false;
  } catch (e) {
    if (e?.code !== "cancelled") {
      show("error", e instanceof AiError ? e.message : PROBLEMS[e?.code] ?? "Claude didn't answer. Try again in a minute.");
    }
    running.abort(); // stop any other parts still being asked
  }
  running = null;
  draw();
}

// ---------- Results ----------

/** Energy across a playlist, each track a dot in its key's colour. */
function curve(tracks) {
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  const known = tracks.map((t) => t.energy).filter((v) => v !== null);
  if (known.length < 2 || tracks.length > 400) return null;
  const width = 600;
  const svg = make("svg", { viewBox: `0 0 ${width} 64`, role: "img", "aria-label": `Energy from ${known[0]} to ${known.at(-1)}, highest ${Math.max(...known)}` });
  const points = energyPoints(tracks.map((t) => t.energy), { width, height: 64, pad: 8 });
  svg.append(make("path", { d: smoothPath(points) }));
  for (const p of points) {
    const k = keyHue(tracks[p.i].key);
    const dot = make("circle", { cx: p.x, cy: p.y, r: Math.max(2, Math.min(5, width / 2 / tracks.length)), class: k?.minor ? "minor" : "" });
    dot.style.setProperty("--k", k ? `hsl(${k.hue} 65% 52%)` : "var(--soft)");
    svg.append(dot);
  }
  return svg;
}

function card(p, i, byNumber) {
  const tracks = p.tracks.map((n) => byNumber.get(n));
  const minutes = Math.round(tracks.reduce((m, t) => m + (t.minutes ?? 0), 0));
  const name = el("input", { type: "text", value: p.name, maxLength: 100, id: `name-${i}` });
  name.setAttribute("aria-label", "Playlist name");
  name.addEventListener("change", () => {
    const typed = name.value.trim();
    if (typed && !result.playlists.some((q) => q !== p && q.name === typed)) p.name = typed;
    name.value = p.name;
    drawBack();
  });
  const top = el("div", { className: "top" }, name);
  if (downloads && !lib.tableOnly) {
    const save = el("button", { type: "button", textContent: "Save CSV" });
    save.addEventListener("click", () => downloads.save({ filename: `${p.name.replace(/[/\\:*?"<>|]/g, "")}.csv`, data: playlistCsv(lib, p.tracks) }).catch(() => {}));
    top.append(save);
  }
  const remove = el("button", { type: "button", textContent: "Remove" });
  remove.setAttribute("aria-label", `Remove ${p.name}`);
  remove.addEventListener("click", () => {
    history.push(structuredClone(result));
    result.playlists.splice(i, 1);
    draw();
  });
  top.append(remove);
  const list = el("ol", {}, ...tracks.slice(0, 300).map((t) => el("li", { textContent: t.name || "(no name)" }, el("span", { textContent: t.artists ? ` – ${t.artists.replace(/;/g, ", ")}` : "" }))));
  const more = el("details", {}, el("summary", { textContent: "Show tracks" }), list);
  if (tracks.length > 300) more.append(el("p", { className: "soft", textContent: `and ${plural(tracks.length - 300, "more track")}` }));
  return el("article", {}, top, el("p", { className: "soft", textContent: [plural(tracks.length, "track"), minutes ? `${minutes} min` : ""].filter(Boolean).join(", ") }), ...[curve(tracks)].filter(Boolean), more);
}

function draw() {
  $("ask").disabled = !!running;
  $("stop").hidden = !running;
  $("status").textContent = running ? $("status").textContent || "Claude is working" : "";
  $("ask").textContent = result && !exampleResult ? "Ask for a change" : "Ask Claude";
  const n = requestCount(lib, sent);
  $("cost").textContent = sampleKnown && !sample ? NO_CLAUDE : n > 1 ? `This is a big library, so it takes up to ${n} requests to Claude. They count toward your own plan.` : "Asking counts toward your own Claude plan.";
  $("undo").hidden = !history.length;
  $("summary").textContent = result?.summary ?? "Nothing yet. Say what should change, then ask Claude.";
  const checks = [];
  if (result) {
    const used = result.playlists.reduce((m, p) => m + p.tracks.length, 0);
    checks.push(`${plural(result.playlists.length, "playlist")}, ${plural(used, "track")}, all from your files.`);
    if (exampleResult) checks.push("This one was written in advance for the example.");
    if (result.unused) checks.push(`${plural(result.unused, "track")} left out.`);
    if (result.unknown) checks.push(`${plural(result.unknown, "number")} matched none of your tracks and ${result.unknown === 1 ? "was" : "were"} dropped.`);
    if (result.empty.length) checks.push(`No tracks fit: ${result.empty.join(", ")}.`);
  }
  $("checks").textContent = checks.join(" ");
  const byNumber = new Map(lib.tracks.map((t) => [t.n, t]));
  $("cards").replaceChildren(...(result?.playlists ?? []).map((p, i) => card(p, i, byNumber)));
  drawBack();
}

/** The way back: a link with the playlist names and track numbers. */
async function drawBack() {
  const ready = !!result?.playlists.length;
  $("back").hidden = !ready;
  if (!ready) return;
  $("backnote").textContent = isExample
    ? "Opens the example in playlist-porter, where you can run a demo import."
    : "Keep your playlist-porter tab open and it picks these up by itself. Otherwise it asks for the same files again.";
  $("open").href = SITE + (await linkHash(lib, result.sent ?? allPlaylists(lib), result.playlists));
}

// ---------- Wiring ----------

$("examples").append(
  ...EXAMPLES.map(({ label, request }) => {
    const b = el("button", { type: "button", textContent: label });
    b.addEventListener("click", () => {
      $("request").value = request;
      show("error", "");
    });
    return b;
  })
);
// A new version of the page reloads it: keep what was typed.
$("request").value = window.claude?.hot?.data?.request || EXAMPLES[0].request;
window.claude?.hot?.snapshot?.(() => ({ request: $("request").value }));
$("ask").addEventListener("click", askClaude);
$("stop").addEventListener("click", () => running?.abort());
$("undo").addEventListener("click", () => {
  result = history.pop();
  draw();
});
$("files").addEventListener("change", (e) => loadFiles(e.target.files));
$("paste").addEventListener("input", loadPasted);
$("copylink").addEventListener("click", async () => {
  const done = await navigator.clipboard.writeText($("open").href).then(() => true, () => false);
  $("copylink").textContent = done ? "Copied" : "Couldn't copy";
  setTimeout(() => ($("copylink").textContent = "Copy link"), 1500);
});
const drop = $("drop");
for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => e.preventDefault());
drop.addEventListener("dragover", () => drop.classList.add("over"));
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  drop.classList.remove("over");
  if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files);
});

await loadExample().catch(() => show("loadmsg", "The example didn't load. Choose your own files to start."));

const use = async (name) => (await window.claude?.use?.(name).catch(() => null)) ?? null;
use("downloads").then((d) => {
  downloads = d;
  if (lib) draw();
});
use("sample").then((s) => {
  sample = s;
  sampleKnown = true;
  if (lib) draw();
});
