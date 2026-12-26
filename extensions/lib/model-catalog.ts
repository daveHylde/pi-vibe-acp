import { readFileSync } from "node:fs";
import { join } from "node:path";
import { modelEntries } from "./compaction.js";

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
