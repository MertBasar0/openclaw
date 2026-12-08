import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const [output, stableEntry, candidateEntry] = process.argv.slice(2).map((value) => path.resolve(value));
assert(output && stableEntry, "Usage: node prefix-proof.mjs OUTPUT STABLE_ENTRY [CANDIDATE_ENTRY]");
await mkdir(output, { recursive: true });
const seedText = "prefix-fixture seed: save this fact: the demo value is 42.";
const toolText = "prefix-fixture tool turn: read proof.txt and report its contents.";
const followupText = "prefix-fixture follow-up: confirm that the saved value was 42.";
const fileMarker = "PREFIX_FIXTURE_REAL_FILE_RESULT_42";
const sessionId = "20448200-0000-4000-8000-000000000042";
const modelId = "gemini-4-argon";
const workspace = path.join(output, "workspace");
await mkdir(workspace);
await writeFile(path.join(workspace, "proof.txt"), fileMarker + "\n");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const requests = [];
let phase = "seed";
let phaseStart = 0;

const fixture = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url?.startsWith("/v1beta/models")) {
      return res.setHeader("Content-Type", "application/json").end(JSON.stringify({
        models: [{ name: "models/" + modelId, displayName: "Synthetic Gemini 4", inputTokenLimit: 1048576,
          outputTokenLimit: 256, supportedGenerationMethods: ["generateContent"] }],
      }));
    }
    assert.equal(req.method, "POST");
    assert.match(req.url, /\/models\/gemini-4-argon:streamGenerateContent(?:\?|$)/);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw);
    assert(Array.isArray(body.contents));
    requests.push({ phase, raw, body });
    const call = requests.length - phaseStart;
    let parts;
    if (phase === "seed") {
      assert.equal(call, 1);
      parts = [{ text: "PREFIX_FIXTURE_SEED_REPLY" }];
    } else if (call === 1) {
      const names = body.tools?.flatMap((tool) => tool.functionDeclarations?.map((decl) => decl.name) ?? []) ?? [];
      assert(names.includes("read"), JSON.stringify({ names }));
      parts = [{ functionCall: { name: "read", args: { path: path.join(workspace, "proof.txt") } } }];
    } else if (call === 2) {
      assert(raw.includes(fileMarker), "The next model request must contain the actual read tool result");
      parts = [{ text: "PREFIX_FIXTURE_TOOL_REPLY_42" }];
    } else {
      assert.equal(call, 3);
      assert(raw.includes(fileMarker), "The follow-up turn must reload the earlier tool result");
      parts = [{ text: "PREFIX_FIXTURE_FOLLOW_UP_REPLY_42" }];
    }
    res.setHeader("Content-Type", "text/event-stream").end(
      "data: " + JSON.stringify({
        candidates: [{ index: 0, content: { role: "model", parts }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 5, totalTokenCount: 125 },
        modelVersion: modelId,
      }) + "\n\n",
    );
  } catch (error) {
    console.error("LOCAL FIXTURE ASSERTION:", error.message, req.method, req.url);
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json").end(JSON.stringify({ error: { message: error.message } }));
  }
});
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
const providerPort = fixture.address().port;
const claim = net.createServer().listen(0, "127.0.0.1");
await once(claim, "listening");
const port = claim.address().port;
await new Promise((resolve) => claim.close(resolve));
const preload = path.join(output, "local-only-fetch.mjs");
await writeFile(preload, `
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (/^https?:$/.test(url.protocol) && url.hostname !== "127.0.0.1") {
    throw new Error("Fixture blocked non-loopback fetch");
  }
  return originalFetch(input, init);
};
`);
const config = {
  agents: {
    ownership: "explicit",
    defaults: { workspace, model: { primary: "google/" + modelId }, skipBootstrap: true, timeoutSeconds: 35 },
    entries: { main: { } },
  },
  tools: { allow: ["read"], codeMode: { enabled: false } },
  models: {
    mode: "merge", catalogRefresh: { enabled: false },
    providers: { google: {
      baseUrl: "http://127.0.0.1:" + providerPort + "/v1beta",
      api: "google-generative-ai",
      apiKey: "prefix-fixture-synthetic-key",
      models: [{ id: modelId, name: "Synthetic Gemini 4", reasoning: false, input: ["text"], contextWindow: 1048576, maxTokens: 256 }],
    } },
  },
  gateway: {
    mode: "local", bind: "loopback", port, auth: { mode: "token", token: "prefix-fixture-gateway-token" },
    controlUi: { enabled: false }, reload: { mode: "off" },
  },
  cron: { enabled: false },
  plugins: { allow: ["google"], entries: { google: { enabled: true } }, slots: { memory: "none" } },
};
const seedState = path.join(output, "seed");
const stableState = path.join(output, "stable-resume");
const candidateState = path.join(output, "candidate-resume");
await mkdir(seedState);
const configBytes = JSON.stringify(config, null, 2) + "\n";
await writeFile(path.join(seedState, "openclaw.json"), configBytes);

async function withGateway(name, state, entry, callback) {
  const home = path.join(state, "home");
  await mkdir(home, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, TZ: "UTC", LANG: "C.UTF-8", CI: "1",
    OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: path.join(state, "openclaw.json"),
    OPENCLAW_SKIP_CHANNELS: "1", OPENCLAW_SKIP_GMAIL_WATCHER: "1",
    OPENCLAW_SKIP_CRON: "1", OPENCLAW_SKIP_BROWSER_CONTROL_SERVER: "1",
    OPENCLAW_SKIP_CANVAS_HOST: "1", OPENCLAW_DISABLE_BONJOUR: "1",
    NODE_OPTIONS: "--import=" + preload,
  };
  const server = spawn(process.execPath, [entry, "gateway", "run", "--port", String(port)], { env, cwd: workspace });
  const exited = once(server, "exit");
  let gatewayLog = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (bytes) => { gatewayLog += bytes.toString(); });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (server.exitCode !== null) throw new Error("Gateway exited before readiness");
      try {
        const response = await fetch("http://127.0.0.1:" + port + "/readyz", { signal: AbortSignal.timeout(600) });
        if (response.ok) { ready = true; break; }
      } catch {}
      await delay(500);
    }
    assert(ready, "Gateway did not become ready");
    await callback(async (text, marker) => {
      const child = spawn(process.execPath, [entry, "agent", "--agent", "main", "--session-id", sessionId,
        "--message", text, "--thinking", "off", "--json", "--timeout", "45"], {
        env, cwd: workspace, signal: AbortSignal.timeout(65_000),
      });
      let stdout = ""; let stderr = "";
      child.stdout.on("data", (bytes) => { stdout += bytes.toString(); });
      child.stderr.on("data", (bytes) => { stderr += bytes.toString(); });
      const [code] = await once(child, "close");
      if (code !== 0 || !stdout.includes(marker)) {
        await writeFile(path.join(output, name + "-failed-cli.log"), stdout + "\n" + stderr);
        throw new Error(`CLI exit ${code}, expected marker ${marker}; see failure log`);
      }
      const line = stdout.indexOf("{\n");
      assert(line >= 0, "Expected CLI JSON");
      const json = JSON.parse(stdout.slice(line));
      assert.equal(json.result?.meta?.agentMeta?.sessionId, sessionId, "Existing session ID must be preserved");
    });
    assert.equal(await readFile(env.OPENCLAW_CONFIG_PATH, "utf8"), configBytes, "Saved settings changed");
  } finally {
    if (server.exitCode === null) {
      server.kill("SIGTERM");
      const reapLimit = setTimeout(() => server.kill("SIGKILL"), 8000);
      await exited;
      clearTimeout(reapLimit);
    }
    await writeFile(path.join(output, name + "-gateway.log"), gatewayLog);
  }
}

// Capture the exact bytes of each top-level contents entry as sent to the HTTP endpoint.
function wireEntries(raw) {
  const start = /"contents"\s*:\s*\[/.exec(raw);
  assert(start);
  let depth = 0; let quoted = false; let escaped = false;
  const entries = [];
  let entryStart = start.index + start[0].length;
  for (let i = entryStart; i < raw.length; i++) {
    const char = raw[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (depth === 0 && (char === "," || char === "]")) {
      entries.push(raw.slice(entryStart, i));
      entryStart = i + 1;
      if (char === "]") return entries;
    } else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
  }
  throw new Error("Unclosed contents array");
}
function compare(previous, current) {
  const a = wireEntries(previous.raw);
  const b = wireEntries(current.raw);
  const stableEntries = a.findIndex((entry, i) => entry !== b[i]);
  const isPrefix = a.length <= b.length && stableEntries === -1;
  const bytes = a.join(",");
  return {
    prefixUnchanged: isPrefix, previousEntries: a.length, nextEntries: b.length,
    firstChangedEntry: isPrefix ? null : stableEntries,
    expectedPrefixSha256: hash(bytes), actualPrefixSha256: hash(b.slice(0, a.length).join(",")),
    systemInstructionUnchanged: JSON.stringify(previous.body.systemInstruction) === JSON.stringify(current.body.systemInstruction),
  };
}
async function resume(which, state, entry) {
  phase = which;
  phaseStart = requests.length;
  await withGateway(which, state, entry, async (turn) => {
    await turn(toolText, "PREFIX_FIXTURE_TOOL_REPLY_42");
    await turn(followupText, "PREFIX_FIXTURE_FOLLOW_UP_REPLY_42");
  });
  const series = requests.slice(phaseStart);
  assert.equal(series.length, 3);
  for (const req of series) {
    assert(req.raw.includes(seedText), "Seed user message missing from resumed history");
    assert(req.raw.includes("PREFIX_FIXTURE_SEED_REPLY"), "Seed assistant reply missing from resumed history");
  }
  return { toolRound: compare(series[0], series[1]), nextUserTurn: compare(series[1], series[2]) };
}
try {
  await withGateway("seed", seedState, stableEntry, (turn) => turn(seedText, "PREFIX_FIXTURE_SEED_REPLY"));
  assert.equal(requests.length, 1);
  await cp(seedState, stableState, { recursive: true });
  await cp(seedState, candidateState, { recursive: true });
  const stable = await resume("stable", stableState, stableEntry);
  const candidate = candidateEntry ? await resume("candidate", candidateState, candidateEntry) : undefined;
  const result = { sessionResumed: true, realReadToolExecuted: true, configPreserved: true, stable, candidate };
  await writeFile(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally {
  await writeFile(path.join(output, "synthetic-requests.json"), JSON.stringify(requests, null, 2) + "\n");
  fixture.closeAllConnections();
  await new Promise((resolve) => fixture.close(resolve));
}
