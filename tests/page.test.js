import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";

const docs = new URL("../docs/", import.meta.url);
const html = (await readFile(new URL("index.html", docs), "utf8")).replace(/\r\n/g, "\n");
const policy = Object.fromEntries(
  /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1].split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)])
);
/** Whether a directive allows an address on another site. */
const allows = (directive, url) => (policy[directive] ?? policy["default-src"]).some((s) => s === "https:" || s === new URL(url).origin);

test("the content security policy allows the inline script, and no other", () => {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(inline.length, 1);
  const hash = createHash("sha256").update(inline[0][1]).digest("base64");
  assert.deepEqual(policy["script-src"], ["'self'", `'sha256-${hash}'`]);
  assert.doesNotMatch(html, /\son\w+="|\sstyle="/); // inline handlers and styles would be blocked
});

test("the policy allows everything the page loads from elsewhere", async () => {
  for (const [, href] of html.matchAll(/<link rel="stylesheet" href="(https:[^"]+)"/g)) {
    assert.ok(allows("style-src", href) && allows("font-src", href), href);
  }
  const js = await Promise.all((await readdir(new URL("js/", docs))).map((f) => readFile(new URL(`js/${f}`, docs), "utf8")));
  for (const [, url] of js.join("\n").matchAll(/(?:API_BASE|TOKEN_URL) = "(https:[^"]+)"/g)) assert.ok(allows("connect-src", url), url);
});

test("every element the page's code looks up is in the page", async () => {
  const app = await readFile(new URL("js/app.js", docs), "utf8");
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const [, id] of app.matchAll(/\$\("([^"]+)"\)/g)) assert.ok(ids.has(id), id);
});

test("Cancel comes before the progress text, so the text can't push it away from the pointer", () => {
  assert.ok(html.indexOf('id="stop-checking"') < html.indexOf('id="progress"'));
});
