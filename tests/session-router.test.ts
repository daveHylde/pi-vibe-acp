import assert from "node:assert/strict";
import test from "node:test";
import { routeProviderBySession } from "../extensions/lib/session-router.js";

type Routed = Parameters<typeof routeProviderBySession>[0];

/** A registered provider whose streams only record which instance served them. */
function instance(name: string) {
  const served = (() => name) as unknown;
  const provider = { stream: served, streamSimple: served } as Routed;
  const route = routeProviderBySession(provider);
  const serve = (sessionId?: string): unknown[] => [
    provider.stream({} as never, {} as never, { sessionId } as never),
    provider.streamSimple({} as never, {} as never, { sessionId }),
  ];
  return { route, serve };
}

test("a turn reaches the instance that claimed its Pi session, whichever registered last", () => {
  const parent = instance("parent");
  parent.route.claim("p");
  const child = instance("child");
  child.route.claim("c");
  assert.deepEqual(child.serve("p"), ["parent", "parent"]);
  assert.deepEqual(child.serve("c"), ["child", "child"]);
  // An unclaimed or unnamed session stays with the registered provider.
  assert.deepEqual(child.serve("unclaimed"), ["child", "child"]);
  assert.deepEqual(child.serve(undefined), ["child", "child"]);
  parent.route.release("p");
  child.route.release("c");
});

test("an instance releases only the sessions it still owns", () => {
  const old = instance("old");
  old.route.claim("s");
  const reloaded = instance("reloaded");
  reloaded.route.claim("s");
  // A late shutdown of the replaced instance must not drop the new claim.
  old.route.release("s");
  assert.deepEqual(old.serve("s"), ["reloaded", "reloaded"]);
  reloaded.route.release("s");
  assert.deepEqual(old.serve("s"), ["old", "old"]);
});
