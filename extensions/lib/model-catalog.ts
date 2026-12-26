import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Context windows from Vibe's own model catalog cache, by model id and alias.
 *
 * ACP does not carry the window: the `size` in Vibe's `usage_update` is its
 * compaction threshold, 400k for a 1M model. The cache holds one catalog per
 * account and nothing here says which is active, so where accounts disagree
 * the smallest window wins: too small compacts early, too large overflows.
 */
export function readCatalogWindows(vibeHome: string): ReadonlyMap<string, number> {
  try {
    return parseCatalogWindows(readFileSync(join(vibeHome, "model_catalog_cache.json"), "utf8"));
  } catch {
    // Missing or unreadable: discovery falls back to what ACP reports.
    return new Map();
  }
}

export function parseCatalogWindows(text: string): ReadonlyMap<string, number> {
  const byId = new Map<string, number>();
  const byAlias = new Map<string, number>();
  for (const account of values(JSON.parse(text))) {
    for (const model of values(record(record(account).payload).models)) {
      const { id, aliases, max_context_length: window } = record(model);
      if (typeof window !== "number" || !Number.isSafeInteger(window) || window <= 0) continue;
      if (typeof id === "string") keepSmallest(byId, id, window);
      for (const alias of values(aliases)) {
        if (typeof alias === "string") keepSmallest(byAlias, alias, window);
      }
    }
  }
  // An exact id beats another model's alias.
  return new Map([...byAlias, ...byId]);
}

function keepSmallest(windows: Map<string, number>, key: string, window: number): void {
  windows.set(key, Math.min(window, windows.get(key) ?? window));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function values(value: unknown): unknown[] {
  return Object.values(record(value));
}
