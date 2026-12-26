import assert from "node:assert/strict";
import test from "node:test";
import { routeProviderBySession } from "../extensions/lib/session-router.js";

type Routed = Parameters<typeof routeProviderBySession>[0];

function fakeProvider(name: string, calls: string[]): Routed {
  const record = ((_model: unknown, _context: unknown, options?: { sessionId?: string }) => {
    calls.push(`${name}:${options?.sessionId}`);
  }) as unknown;
  return { stream: record, streamSimple: record } as Routed;
}

test("a subagent's provider sends the parent's turn back to the parent's instance", () => {
  const calls: string[] = [];
  const parent = fakeProvider("parent", calls);
  const child = fakeProvider("child", calls);
  const parentRoute = routeProviderBySession(parent);
  parentRoute.claim("p");
  const childRoute = routeProviderBySession(child);
  childRoute.claim("c");
  const turn = (provider: Routed, sessionId?: string): void => {
    provider.streamSimple({} as never, {} as never, { sessionId });
    provider.stream({} as never, {} as never, { sessionId } as never);
  };

  // The child registered last, so the shared registry now holds its provider.
  turn(child, "c");
  turn(child, "p");
  turn(child, undefined);
  // A child that ends must not release the parent's route.
  childRoute.release("p");
  childRoute.release("c");
  turn(child, "p");
  parentRoute.release("p");
  turn(child, "p");

  const twice = (value: string): string[] => [value, value];
  assert.deepEqual(calls, [
    ...twice("child:c"),
    ...twice("parent:p"),
    ...twice("child:undefined"),
    ...twice("parent:p"),
    ...twice("child:p"),
  ]);
});
