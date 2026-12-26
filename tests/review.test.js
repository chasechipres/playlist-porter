import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCsv } from "../docs/js/csv.js";
import { planCsv, reportCsv } from "../docs/js/importer.js";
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
