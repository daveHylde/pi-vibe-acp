import type { Api, Provider } from "@earendil-works/pi-ai";

type Streams = Pick<Provider<Api>, "stream" | "streamSimple">;

const ROUTES_KEY = Symbol.for("pi-vibe-acp:sessionRoutes");

/** Shared through `globalThis`: a host may load this module once per session. */
function sharedRoutes(): Map<string, Streams> {
  const store = globalThis as Record<symbol, unknown>;
  return (store[ROUTES_KEY] ??= new Map<string, Streams>()) as Map<string, Streams>;
}

/**
 * Send each turn to the extension instance that owns its Pi session.
 *
 * An in-process subagent loads its own copy of this extension while sharing the
 * parent's model registry, so its `registerProvider` replaces the parent's
 * provider. Without routing, the parent's next turn reaches an instance with an
 * empty pool: its parked tool call is stranded and the action runs again.
 */
export function routeProviderBySession(provider: Streams): {
  claim: (sessionId: string | undefined) => void;
  release: (sessionId: string | undefined) => void;
} {
  const routes = sharedRoutes();
  const own: Streams = { stream: provider.stream, streamSimple: provider.streamSimple };
  const owner = (sessionId: string | undefined): Streams =>
    (sessionId === undefined ? undefined : routes.get(sessionId)) ?? own;
  provider.stream = ((model, context, options) =>
    owner(options?.sessionId).stream(model, context, options)) as Streams["stream"];
  provider.streamSimple = (model, context, options) =>
    owner(options?.sessionId).streamSimple(model, context, options);
  return {
    claim: (sessionId) => {
      if (sessionId !== undefined) routes.set(sessionId, own);
    },
    release: (sessionId) => {
      if (sessionId !== undefined && routes.get(sessionId) === own) routes.delete(sessionId);
    },
  };
}
