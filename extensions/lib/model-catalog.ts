import { readFileSync } from "node:fs";
import { join } from "node:path";
import { modelEntries } from "./compaction.js";
import { tomlString } from "./toml.js";

/** What Vibe's model catalog says about each model, by id and alias. */
export interface ModelCatalog {
  /** Context window in tokens. */
  windows: ReadonlyMap<string, number>;
  /** Whether the model accepts images. */
  vision: ReadonlyMap<string, boolean>;
}

/**
 * Read Vibe's own model catalog cache.
 *
 * ACP carries neither fact: the `size` in Vibe's `usage_update` is its
 * compaction threshold, 400k for a 1M model, and image support is advertised
 * once for all models. The cache holds one catalog per account and nothing here
 * says which is active, so where accounts disagree the cautious answer wins:
 * the smallest window, and no images.
 */
export function readModelCatalog(vibeHome: string): ModelCatalog {
  try {
    return parseModelCatalog(readFileSync(join(vibeHome, "model_catalog_cache.json"), "utf8"));
  } catch {
    // Missing or unreadable: discovery falls back to what ACP reports.
    return { windows: new Map(), vision: new Map() };
  }
}

export function parseModelCatalog(text: string): ModelCatalog {
  const models = values(JSON.parse(text))
    .flatMap((account) => values(record(record(account).payload).models))
    .map(record);
  return {
    windows: collect(models, ({ max_context_length: window }) =>
      typeof window === "number" && Number.isSafeInteger(window) && window > 0 ? window : undefined,
    Math.min),
    vision: collect(models, ({ capabilities }) => {
      const { vision } = record(capabilities);
      return typeof vision === "boolean" ? vision : undefined;
    }, (a, b) => a && b),
  };
}

export interface VibeModelIdentity {
  name: string;
  provider: string;
}

/**
 * Resolve the `name` and `provider` Vibe's env layer requires for a sparse
 * `VIBE_MODELS` entry. A configured model's own fields win; a catalog model
 * takes its catalog id and Mistral provider. When neither names a provider
 * (for example an inline `models = [...]` entry), return `undefined` rather
 * than guessing Mistral and risking redirecting a custom model's requests.
 */
export function readModelIdentity(vibeHome: string, alias: string): VibeModelIdentity | undefined {
  const key = alias.trim();
  let name: string | undefined;
  let provider: string | undefined;
  try {
    for (const { alias: entryAlias, body } of modelEntries(readFileSync(join(vibeHome, "config.toml"), "utf8"))) {
      if (entryAlias !== key) continue;
      // Vibe keeps the last entry for an alias, even when it drops a field.
      const read = (field: string): string | undefined => {
        const found = body.find(({ entry }) => entry?.path.length === 1 && entry.path[0] === field);
        const value = found?.entry ? tomlString(found.entry.value) : undefined;
        return value?.trim() || undefined;
      };
      name = read("name");
      provider = read("provider");
    }
  } catch {
    // Missing or unreadable config: fall through to the catalog.
  }
  let catalogId: string | undefined;
  try {
    catalogId = parseModelCatalogIds(readFileSync(join(vibeHome, "model_catalog_cache.json"), "utf8")).get(key);
  } catch {
    // Missing or unreadable catalog cache: only configured fields can identify the model.
  }
  name ??= catalogId;
  provider ??= catalogId !== undefined ? "mistral" : undefined;
  if (!name || !provider) return undefined;
  return { name, provider };
}

function parseModelCatalogIds(text: string): Map<string, string> {
  const ids = new Map<string, string>();
  for (const account of values(JSON.parse(text))) {
    for (const model of values(record(record(account).payload).models)) {
      const entry = record(model);
      if (typeof entry.id !== "string") continue;
      ids.set(entry.id, entry.id);
      for (const alias of values(entry.aliases)) {
        if (typeof alias === "string") ids.set(alias, entry.id);
      }
    }
  }
  return ids;
}

/** `supports_images` for models the user configured, which no catalog lists. */
export function readConfiguredVision(vibeHome: string): ReadonlyMap<string, boolean> {
  try {
    const vision = new Map<string, boolean>();
    for (const { alias, body } of modelEntries(readFileSync(join(vibeHome, "config.toml"), "utf8"))) {
      // The last entry for an alias replaces earlier ones, as in Vibe.
      vision.delete(alias);
      const value = body.find(({ entry }) => entry?.path.join(".") === "supports_images")?.entry?.value;
      const flag = /^(true|false)\b/.exec(value ?? "")?.[1];
      if (flag) vision.set(alias, flag === "true");
    }
    return vision;
  } catch {
    return new Map();
  }
}

function collect<T>(
  models: ReadonlyArray<Record<string, unknown>>,
  read: (model: Record<string, unknown>) => T | undefined,
  combine: (a: T, b: T) => T,
): ReadonlyMap<string, T> {
  const byId = new Map<string, T>();
  const byAlias = new Map<string, T>();
  const add = (map: Map<string, T>, key: unknown, value: T) => {
    if (typeof key !== "string") return;
    const known = map.get(key);
    map.set(key, known === undefined ? value : combine(known, value));
  };
  for (const model of models) {
    const value = read(model);
    if (value === undefined) continue;
    add(byId, model.id, value);
    for (const alias of values(model.aliases)) add(byAlias, alias, value);
  }
  // An exact id beats another model's alias.
  return new Map([...byAlias, ...byId]);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function values(value: unknown): unknown[] {
  return Object.values(record(value));
}
