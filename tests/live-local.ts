/**
 * No-quota live smoke against the real `vibe-acp`.
 *
 *   npm run test:live:local
 *
 * Vibe is configured with two local models backed by a scripted
 * OpenAI-compatible server on loopback, so no Mistral account or Vibe usage is
 * needed. It checks the real ACP handshake, two turns with a model switch, that
 * the upstream requests used the requested model, and that the user's
 * `config.toml` in the temp VIBE_HOME is byte-identical afterward. On Vibe
 * 3.2.5+ this exercises the shared-home path and `VIBE_MODELS`; on older Vibe
 * it exercises the staged-home path.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { VibeSessionPool } from "../extensions/lib/provider-session.js";

const TIMEOUT_MS = 60_000;

function userMessage(text: string): Message {
  return { role: "user", content: text, timestamp: Date.now() };
}

function fail(message: string): never {
  throw new Error(`live local smoke failed: ${message}`);
}

interface SeenRequest {
  method: string;
  url: string;
  body: string;
}

const seen: SeenRequest[] = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", body });
    if (req.method === "GET" && /models/.test(req.url ?? "")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        object: "list",
        data: ["local-one", "local-two"].map((id) => ({ id, object: "model", created: 0, owned_by: "local" })),
      }));
      return;
    }
    let payload: { model?: string; stream?: boolean } = {};
    try {
      payload = JSON.parse(body) as { model?: string; stream?: boolean };
    } catch {
      // Let the response below speak for the malformed request.
    }
    const model = payload.model ?? "local-one";
    const text = `OK ${model}`;
    if (payload.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: "chatcmpl-local",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } } : {}),
        })}\n\n`;
      res.write(chunk({ role: "assistant", content: text }));
      res.write(chunk({}, "stop"));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "cmpl-local",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    }));
  });
});

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-vibe-live-local-"));
  const home = join(root, "home");
  const proj = join(root, "project");
  const pool = new VibeSessionPool();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") fail("local server did not bind a TCP port");
    const port = address.port;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(proj, { recursive: true });

    const models = ["local-one", "local-two"].map((alias) => [
      "[[models]]",
      `name = "${alias}"`,
      'provider = "local"',
      `alias = "${alias}"`,
      `display_name = "Local ${alias}"`,
      "max_context_length = 32768",
      'thinking = "off"',
      'thinking_levels = ["off"]',
    ].join("\n")).join("\n\n");
    const config = `active_model = "local-one"

[[providers]]
name = "local"
api_base = "http://127.0.0.1:${port}/v1"
api_key_env_var = "LOCAL_API_KEY"
api_style = "openai"
backend = "generic"

${models}
`;
    writeFileSync(join(home, "config.toml"), config);
    writeFileSync(
      join(home, ".env"),
      "MISTRAL_API_KEY=dummy-not-a-key\nLOCAL_API_KEY=dummy-local-key\n",
      { mode: 0o600 },
    );
    writeFileSync(join(home, "auth_mechanism.json"), '{"mechanism":"api_key"}\n');
    const env = { ...process.env, HOME: home, VIBE_HOME: home };

    const first = await pool.runTurn({
      cwd: proj,
      messages: [userMessage("Reply with exactly: OK local-one")],
      model: "local-one",
      contextWindow: 32768,
      permission: "deny",
      env,
      timeoutMs: TIMEOUT_MS,
    });
    if (!first.text.includes("OK local-one")) fail(`turn 1 returned ${JSON.stringify(first.text)}`);

    const assistantReply: Message = {
      role: "assistant",
      content: [{ type: "text", text: first.text }],
      api: "vibe-acp",
      provider: "vibe",
      model: "local-one",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    const second = await pool.runTurn({
      cwd: proj,
      messages: [
        userMessage("Reply with exactly: OK local-one"),
        assistantReply,
        userMessage("Reply with exactly: OK local-two"),
      ],
      model: "local-two",
      contextWindow: 32768,
      permission: "deny",
      env,
      timeoutMs: TIMEOUT_MS,
    });
    if (!second.text.includes("OK local-two")) fail(`turn 2 returned ${JSON.stringify(second.text)}`);

    const posts = seen
      .filter((request) => request.method === "POST")
      .map((request) => JSON.parse(request.body) as { model?: string });
    assert.deepEqual(posts.map((post) => post.model), ["local-one", "local-two"]);
    if (!seen.some((request) => request.url.endsWith("/chat/completions"))) {
      fail(`no chat completions request reached the local provider: ${seen.map((r) => r.url).join(", ")}`);
    }
    const after = readFileSync(join(home, "config.toml"), "utf8");
    if (after !== config) fail("the turns rewrote config.toml in the temp VIBE_HOME");
    if (!existsSync(join(proj))) fail("the project directory disappeared");
    console.log("turn 1:", JSON.stringify(first.text), "turn 2:", JSON.stringify(second.text));
    console.log("upstream models:", posts.map((post) => post.model).join(", "));
    console.log("config.toml unchanged: true");
    console.log("live local smoke ok");
  } finally {
    await pool.reset();
    server.close();
    server.closeAllConnections?.();
    await removeTree(root);
  }
}

/** Vibe's plugin packages leave read-only directories that plain `rm` cannot unlink. */
async function removeTree(root: string): Promise<void> {
  const unlock = (path: string): void => {
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) return;
      chmodSync(path, stat.isDirectory() ? 0o700 : 0o600);
      if (!stat.isDirectory()) return;
      for (const name of readdirSync(path)) unlock(join(path, name));
    } catch {
      // Best-effort cleanup.
    }
  };
  unlock(root);
  await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

await main();
