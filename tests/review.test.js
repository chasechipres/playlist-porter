import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCsv } from "../docs/js/csv.js";
import { applyPlan, planCsv, planParts, reportCsv } from "../docs/js/importer.js";
import { FakeClient, csv, uri } from "./helpers.js";

test("the plan counts tracks the CSV lists more than once, and imports them all", async () => {
  const client = new FakeClient({ B: uri(1) });
  const rows = [[uri(1), "A", "X", "", ""], [uri(2), "C", "X", "", ""], [uri(1), "A", "X", "", ""], ["", "B", "X", "", ""]];
  const plan = await planCsv("d.csv", csv(rows), client);
  assert.equal(plan.repeats, 2);
  assert.deepEqual(plan.parts[0].uris, [uri(1), uri(2), uri(1), uri(1)]);
  assert.equal((await planCsv("e.csv", csv(rows.slice(0, 2)), client)).repeats, 0);
});

test("the report can't start a formula in a spreadsheet", () => {
  const row = { file: "a.csv", row: 2, trackName: '=HYPERLINK("http://x")', artists: "-M-", uri: "@x", reason: "no search match" };
  assert.deepEqual(parseCsv(reportCsv([row]))[1], ["a.csv", "2", `'=HYPERLINK("http://x")`, "'-M-", "'@x", "no search match"]);
});

// ---------- Choosing name matches ----------

const looked = csv([[uri(1), "A", "X", "", ""], ["", "B", "X", "", ""], ["", "C", "X", "", ""], ["", "Gone", "X", "", ""]]);

test("picks swap a match, leave one out and fill in one that wasn't found", async () => {
  const client = new FakeClient({ B: uri(2), C: uri(3) });
  let plan = await planCsv("d.csv", looked, client);
  assert.deepEqual(plan.parts[0].uris, [uri(1), uri(2), uri(3)]); // untouched matches go in as they are
  assert.deepEqual(plan.skipped.map((s) => [s.row, s.reason]), [[5, "no search match"]]);

  plan.picks.set(3, { uri: uri(8) }).set(4, null).set(5, { uri: uri(9) });
  plan = await planParts(plan, client);
  assert.deepEqual(plan.parts[0].uris, [uri(1), uri(8), uri(9)]);
  assert.deepEqual(plan.skipped.map((s) => [s.row, s.trackName, s.reason]), [[4, "C", "left out in the review"]]);
  assert.equal(client.searches.length, 3); // nothing searched again
  assert.deepEqual(client.addCalls, []); // and nothing written

  const result = await applyPlan(plan, client);
  assert.deepEqual(client.playlists.pl0.items, [uri(1), uri(8), uri(9)]);
  assert.deepEqual(result.skipped.map((s) => s.row), [4]);
});

test("picks made before a new import still count", async () => {
  const client = new FakeClient({ B: uri(2), C: uri(3) });
  const picks = new Map([[4, null]]);
  const plan = await planCsv("d.csv", looked, client, { picks });
  assert.deepEqual(plan.parts[0].uris, [uri(1), uri(2)]);
});

test("after a pick, an update's counts match what will be written, from one read", async () => {
  const client = new FakeClient({ B: uri(2), C: uri(3) });
  client.playlists.old = { name: "d", items: [uri(1), uri(2), uri(3)] };
  const owned = [{ id: "old", name: "d" }];
  let plan = await planCsv("d.csv", looked, client, { owned, mode: "replace" });
  assert.deepEqual([plan.parts[0].added, plan.parts[0].removed], [0, 0]);
  plan.picks.set(3, { uri: uri(8) }).set(4, null);
  plan = await planParts(plan, client);
  assert.deepEqual([plan.parts[0].added, plan.parts[0].removed], [1, 2]);
  assert.equal(client.itemReads, 1);
});

test("leaving out every song leaves nothing to write", async () => {
  const client = new FakeClient({ B: uri(2) });
  const plan = await planCsv("d.csv", csv([["", "B", "X", "", ""]]), client, { picks: new Map([[2, null]]) });
  assert.deepEqual(plan.parts, []);
});

test("a pick that brings a split playlist under the cap makes it one playlist", async () => {
  const client = new FakeClient({ B: uri(2) });
  const rows = Array.from({ length: 10_000 }, () => [uri(1), "A", "X", "", ""]);
  let plan = await planCsv("Huge.csv", csv([...rows, ["", "B", "X", "", ""]]), client);
  assert.equal(plan.parts.length, 2);
  plan.picks.set(10_002, null);
  plan = await planParts(plan, client);
  assert.deepEqual(plan.parts.map((p) => [p.name, p.uris.length]), [["Huge", 10_000]]);
});
