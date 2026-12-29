import type { Api, Provider } from "@earendil-works/pi-ai";

type Streams = Pick<Provider<Api>, "stream" | "streamSimple">;

const ROUTES_KEY = Symbol.for("pi-vibe-acp:sessionRoutes");

/** Shared through `globalThis`: a host may load this module once per session. */
function sharedRoutes(): Map<string, Streams> {
  const store = globalThis as Record<symbol, unknown>;
  return (store[ROUTES_KEY] ??= new Map<string, Streams>()) as Map<string, Streams>;
}

export interface SessionRoute {
  /** Send this Pi session's turns to this extension instance. */
  claim(sessionId: string | undefined): void;
  /** Stop doing so, unless another instance has claimed the session since. */
  release(sessionId: string | undefined): void;
}

/**
 * Send each turn to the extension instance that owns its Pi session.
 *
 * An in-process subagent loads its own copy of this extension but shares the
 * parent's model registry, so the provider it registers replaces the parent's.
 * Unrouted, the parent's next turn would reach an instance with an empty pool:
 * its parked tool call would be stranded and the action requested again.
 */
export function routeProviderBySession(provider: Streams): SessionRoute {
  const routes = sharedRoutes();
  const own: Streams = { stream: provider.stream, streamSimple: provider.streamSimple };
  const owner = (sessionId: string | undefined): Streams =>
    (sessionId === undefined ? undefined : routes.get(sessionId)) ?? own;
  provider.stream = (model, context, options) =>
    owner(options?.sessionId).stream(model, context, options);
  provider.streamSimple = (model, context, options) =>
    owner(options?.sessionId).streamSimple(model, context, options);
  return {
    claim(sessionId) {
      if (sessionId !== undefined) routes.set(sessionId, own);
    },
    release(sessionId) {
      if (sessionId !== undefined && routes.get(sessionId) === own) routes.delete(sessionId);
    },
  };
}
