import assert from "node:assert/strict";
import test from "node:test";
import { parseCatalogWindows, readCatalogWindows } from "../extensions/lib/model-catalog.js";

const catalog = (...accounts: unknown[][]) =>
  JSON.stringify(Object.fromEntries(accounts.map((models, index) => [`account-${index}`, { payload: { models } }])));

test("catalog windows are read by id and alias, the smallest across accounts", () => {
  const windows = parseCatalogWindows(catalog(
    [{ id: "large", aliases: ["big"], max_context_length: 1_000 }, { id: "medium", max_context_length: 500 }],
    [{ id: "large", max_context_length: 800 }, { id: "other", aliases: ["medium"], max_context_length: 9 }],
  ));
  assert.deepEqual([...windows].sort(), [["big", 1_000], ["large", 800], ["medium", 500], ["other", 9]]);
});

test("a malformed catalog yields no windows instead of failing discovery", () => {
  for (const window of [0, -1, 1.5, "1000", null, undefined]) {
    assert.equal(parseCatalogWindows(catalog([{ id: "m", max_context_length: window }])).size, 0);
  }
  for (const text of ["null", "[]", '{"a":null}', '{"a":{"payload":{"models":[null,1]}}}']) {
    assert.equal(parseCatalogWindows(text).size, 0, text);
  }
  assert.equal(readCatalogWindows("/no/such/home").size, 0);
});
