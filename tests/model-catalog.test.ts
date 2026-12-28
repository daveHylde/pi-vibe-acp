import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseModelCatalog, readConfiguredVision, readModelCatalog, readModelIdentity } from "../extensions/lib/model-catalog.js";

const catalog = (...accounts: unknown[][]) =>
  JSON.stringify(Object.fromEntries(accounts.map((models, index) => [`account-${index}`, { payload: { models } }])));

test("catalog windows are read by id and alias, the smallest across accounts", () => {
  const { windows } = parseModelCatalog(catalog(
    [{ id: "large", aliases: ["big"], max_context_length: 1_000 }, { id: "medium", max_context_length: 500 }],
    [{ id: "large", max_context_length: 800 }, { id: "other", aliases: ["medium"], max_context_length: 9 }],
  ));
  assert.deepEqual([...windows].sort(), [["big", 1_000], ["large", 800], ["medium", 500], ["other", 9]]);
});

test("a malformed catalog yields no windows instead of failing discovery", () => {
  for (const window of [0, -1, 1.5, "1000", null, undefined]) {
    assert.equal(parseModelCatalog(catalog([{ id: "m", max_context_length: window }])).windows.size, 0);
  }
  for (const text of ["null", "[]", '{"a":null}', '{"a":{"payload":{"models":[null,1]}}}']) {
    assert.equal(parseModelCatalog(text).windows.size, 0, text);
  }
  assert.equal(readModelCatalog("/no/such/home").windows.size, 0);
});

test("a model accepts images only when every account's catalog says so", () => {
  const model = (id: string, vision: unknown) => ({ id, capabilities: { vision } });
  const { vision } = parseModelCatalog(catalog(
    [model("yes", true), model("no", false), model("mixed", true), model("bad", "true"), { id: "silent" }],
    [model("yes", true), model("mixed", false)],
  ));
  assert.deepEqual([...vision].sort(), [["mixed", false], ["no", false], ["yes", true]]);
});

test("model identity prefers config fields, then the catalog id, and refuses to guess", () => {
  const home = mkdtempSync(join(tmpdir(), "pi-vibe-model-identity-"));
  try {
    writeFileSync(join(home, "config.toml"), [
      "[[models]]", 'alias = "custom"', 'name = "real-name"', 'provider = "selfhosted"',
      "[[models]]", 'alias = "sparse"',
    ].join("\n"));
    writeFileSync(join(home, "model_catalog_cache.json"), catalog(
      [{ id: "catalog-id", aliases: ["sparse", "catalog-alias"], max_context_length: 1000 }],
    ));
    assert.deepEqual(readModelIdentity(home, "custom"), { name: "real-name", provider: "selfhosted" });
    assert.deepEqual(readModelIdentity(home, "sparse"), { name: "catalog-id", provider: "mistral" });
    assert.deepEqual(readModelIdentity(home, "catalog-alias"), { name: "catalog-id", provider: "mistral" });
    assert.equal(readModelIdentity(home, "unknown"), undefined);
    assert.equal(readModelIdentity("/no/such/home", "plain"), undefined);

    writeFileSync(
      join(home, "config.toml"),
      "models = [{ name = 'inline-one', provider = 'local', alias = 'inline-one' }]\n",
    );
    assert.equal(readModelIdentity(home, "inline-one"), undefined, "guessed a provider for inline models");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("image support of a configured model comes from its own config entry", () => {
  const home = mkdtempSync(join(tmpdir(), "pi-vibe-vision-"));
  try {
    writeFileSync(join(home, "config.toml"), [
      "[[models]]", 'alias = "on"', "supports_images = true # yes",
      "[[models]]", 'alias = "off"', "supports_images = false",
      "[[models]]", 'alias = "silent"',
      "[[models]]", 'alias = "replaced"', "supports_images = true",
      "[[models]]", 'alias = "replaced"', "",
    ].join("\n"));
    assert.deepEqual([...readConfiguredVision(home)], [["on", true], ["off", false]]);
    assert.equal(readConfiguredVision("/no/such/home").size, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
