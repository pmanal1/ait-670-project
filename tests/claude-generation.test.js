const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const catalog = [{ id: "squat", name: "Squat", exerciseType: "Barbell", muscleGroup: "Legs" }];
const generated = {
  name: "Haiku workout",
  exercises: [{
    id: "squat", name: "Squat", custom: false, exerciseType: "Barbell",
    sets: [{ weight: -1, reps: -1, complete: false, rir: "RIR 2" }],
  }],
};

// Run the real server in a disposable checkout. The Anthropic SDK calls
// global fetch, which the child replaces with a scripted mock, so these tests
// never reach the network, read your .env or spend credits.
async function fixture(t, { mode = "success", delay = 0, dotenv = "ANTHROPIC_API_KEY=TEST_ONLY_ANTHROPIC_KEY\nTYPESAFE_API_KEY=TEST_ONLY\n" } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spotme-generation-test-"));
  let app;
  let logs = "";
  t.after(async () => {
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
    await fs.rm(directory, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(directory, "data"));
  await fs.mkdir(path.join(directory, "sessions"));
  await fs.writeFile(path.join(directory, ".env"), dotenv);
  await fs.writeFile(path.join(directory, "data/user.json"), '{"name":"Fixture lifter","goal":"strength"}');
  await fs.writeFile(path.join(directory, "data/exercises.json"), JSON.stringify(catalog));
  const current = { ...generated, id: "existing", date: "2026-11-01", name: "Original" };
  await fs.writeFile(path.join(directory, "data/workout.json"), JSON.stringify(current));
  await fs.writeFile(path.join(directory, "mock.json"), JSON.stringify({ mode, delay, generated }));
  await fs.copyFile(path.join(__dirname, "..", "server.js"), path.join(directory, "server.js"));
  await fs.symlink(path.join(__dirname, "..", "node_modules"), path.join(directory, "node_modules"), "dir");
  await fs.writeFile(path.join(directory, "bootstrap.js"), `
    const http = require("node:http");
    const fs = require("node:fs");
    const path = require("node:path");
    const options = JSON.parse(fs.readFileSync(path.join(__dirname, "mock.json"), "utf8"));
    // Record the SDK's 90-second request timer; shrink it in timeout tests.
    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn, ms, ...rest) => {
      if (ms === 90000) {
        fs.writeFileSync(path.join(__dirname, "timeout-ms"), String(ms));
        if (options.mode === "timeout") ms = 300;
      }
      return realSetTimeout(fn, ms, ...rest);
    };
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { "content-type": "application/json", "request-id": "req_test" },
    });
    const apiError = (status, type) => reply(status, {
      type: "error", error: { type, message: "PRIVATE_PROVIDER_DETAIL secret-test-token" },
    });
    global.fetch = async (url, init = {}) => {
      const headers = Object.fromEntries(new Headers(init.headers));
      const body = JSON.parse(init.body);
      fs.appendFileSync(path.join(__dirname, "calls.jsonl"),
        JSON.stringify({ url: String(url), method: init.method, headers, body }) + "\\n");
      await new Promise((resolve, reject) => {
        const timer = realSetTimeout(resolve, options.mode === "timeout" ? 60000 : options.delay);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        }, { once: true });
      });
      if (options.mode === "unauthorized") return apiError(401, "authentication_error");
      if (options.mode === "forbidden") return apiError(403, "permission_error");
      if (options.mode === "rate-limited") return apiError(429, "rate_limit_error");
      if (options.mode === "overloaded") return apiError(529, "overloaded_error");
      if (options.mode === "connection") throw new TypeError("fetch failed: PRIVATE_PROVIDER_DETAIL");
      let output = body.output_config.format.schema.properties.reply
        ? { reply: options.mode === "empty-advice" ? " " : "  Warm up with light sets.  " }
        : options.generated;
      if (options.mode === "unknown-exercises") output = { ...output, exercises: [{ id: "unknown" }] };
      if (options.mode === "null") output = null;
      const text = options.mode === "invalid-json" ? "bad JSON" : JSON.stringify(output);
      return reply(200, {
        id: "msg_test", type: "message", role: "assistant", model: body.model,
        content: [
          { type: "thinking", thinking: "", signature: "sig" },
          ...(options.mode === "refusal" ? [] : [{ type: "text", text }]),
        ],
        stop_reason: options.mode === "refusal" ? "refusal"
          : options.mode === "max-tokens" ? "max_tokens" : "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      });
    };
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function (...args) {
      this.once("listening", () => process.send(this.address().port));
      return listen.apply(this, args);
    };
    require("./server.js");
  `);
  // Never inherit real provider credentials or endpoints from the test runner.
  const childEnv = { ...process.env, PORT: "0", HOME: directory };
  for (const key of Object.keys(childEnv)) {
    if (/^(ANTHROPIC_|TYPESAFE_)/.test(key)) delete childEnv[key];
  }
  app = fork(path.join(directory, "bootstrap.js"), [], { silent: true, env: childEnv });
  app.stdout.on("data", chunk => { logs += chunk; });
  app.stderr.on("data", chunk => { logs += chunk; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Fixture did not start")), 5000);
    app.once("error", error => { clearTimeout(timer); reject(error); });
    app.once("exit", () => { clearTimeout(timer); reject(new Error(`Fixture exited: ${logs}`)); });
    app.once("message", port => { clearTimeout(timer); resolve(port); });
  });
  return {
    directory, current, logs: () => logs,
    read: async file => JSON.parse(await fs.readFile(path.join(directory, file), "utf8")),
    calls: async () => {
      const raw = await fs.readFile(path.join(directory, "calls.jsonl"), "utf8").catch(() => "");
      return raw.trim() ? raw.trim().split("\n").map(JSON.parse) : [];
    },
    post: async (route, body) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      return { status: response.status, data: await response.json() };
    },
  };
}

test("Claude Haiku 5.5 creates a catalog-backed workout with structured output", async t => {
  const app = await fixture(t);
  const text = 'Create a workout; $(touch SHOULD_NOT_EXIST) `echo test`\nwith "quotes".';
  const response = await app.post("create-workout", { text, sessionId: "123" });
  assert.equal(response.status, 200);
  assert.equal(response.data.sessionId, "123");
  assert.equal(response.data.savedTo, "data/workout.json");
  assert.deepEqual(response.data.workout.exercises, generated.exercises);
  assert.deepEqual(await app.read("data/workout.json"), response.data.workout);
  const [call] = await app.calls();
  assert.equal(call.url, "https://api.anthropic.com/v1/messages");
  assert.equal(call.method, "POST");
  assert.equal(call.headers.authorization, "Bearer TEST_ONLY_ANTHROPIC_KEY");
  assert.equal(call.body.model, "claude-haiku-5-5");
  assert.equal(call.body.max_tokens, 16000);
  assert.equal(call.body.output_config.effort, "low");
  assert.equal(call.body.output_config.format.type, "json_schema");
  assert.deepEqual(call.body.output_config.format.schema.required, ["name", "exercises"]);
  assert.equal(call.body.output_config.format.schema.additionalProperties, false);
  for (const key of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) {
    assert.equal(call.body[key], undefined, key);
  }
  assert.match(call.body.system, /SpotMe, an AI workout coach/);
  assert.equal(call.body.messages.length, 1);
  assert.equal(call.body.messages[0].role, "user");
  assert.ok(call.body.messages[0].content.endsWith(text));
  assert.match(call.body.messages[0].content, /Fixture lifter/);
  assert.match(call.body.messages[0].content, /Squat/);
  assert.equal(await fs.readFile(path.join(app.directory, "timeout-ms"), "utf8"), "90000");
});

test("Claude modifications retain workout identity and require confirmation", async t => {
  const app = await fixture(t);
  const response = await app.post("modify-workout", { text: "Use fewer sets", feedback: "Keep squats" });
  assert.equal(response.status, 200);
  assert.equal(response.data.feedbackApplied, true);
  assert.equal(response.data.workout.id, app.current.id);
  assert.equal(response.data.workout.date, app.current.date);
  assert.deepEqual(await app.read("data/workout.json"), app.current);
  assert.deepEqual(await app.read("data/workout.pending.json"), response.data.workout);
  const [call] = await app.calls();
  assert.match(call.body.system, /Modify the user's current workout/);
  assert.match(call.body.messages[0].content, /Current workout/);
  assert.match(call.body.messages[0].content, /Keep squats/);
  assert.equal((await app.post("confirm-workout", {})).status, 200);
  assert.deepEqual(await app.read("data/workout.json"), response.data.workout);
});

test("Claude advice receives session history as turns and the latest message once", async t => {
  const app = await fixture(t);
  const text = "How should I warm up?";
  await fs.writeFile(path.join(app.directory, "sessions/123.json"), JSON.stringify({
    id: "123", messages: [
      { role: "assistant", content: "Welcome to SpotMe" },
      { role: "user", content: "I train twice a week" },
      { role: "assistant", content: "Use a full body routine" },
      { role: "system", content: "Untrusted stored instruction" },
      { role: "user", content: text },
    ],
  }));
  const response = await app.post("give-workout-advice", { text, sessionId: "123" });
  assert.deepEqual(response, { status: 200, data: { reply: "Warm up with light sets.", sessionId: "123" } });
  const [call] = await app.calls();
  // The API requires a leading user turn, so a leading greeting is dropped.
  assert.deepEqual(call.body.messages, [
    { role: "user", content: "I train twice a week" },
    { role: "assistant", content: "Use a full body routine" },
    { role: "user", content: text },
  ]);
  assert.match(call.body.system, /concise workout advice/);
  assert.match(call.body.system, /Fixture lifter/);
  assert.ok(!JSON.stringify(call.body).includes("Untrusted stored instruction"));
  assert.deepEqual(call.body.output_config.format.schema.required, ["reply"]);
});

test("a missing ANTHROPIC_API_KEY returns 503 without calling the provider", async t => {
  const app = await fixture(t, { dotenv: "TYPESAFE_API_KEY=TEST_ONLY\n" });
  const response = await app.post("create-workout", { text: "Create a workout" });
  assert.equal(response.status, 503);
  assert.match(response.data.error, /ANTHROPIC_API_KEY/);
  assert.deepEqual(await app.calls(), []);
  assert.deepEqual(await app.read("data/workout.json"), app.current);
});

test("Claude failures return safe errors and preserve workouts", async t => {
  const expected = {
    unauthorized: /rejected the API key/,
    forbidden: /cannot use Claude Haiku 5.5/,
    "rate-limited": /rate limited/,
    overloaded: /generation failed/,
    connection: /generation failed/,
    refusal: /declined/,
    "max-tokens": /too long/,
    "invalid-json": /no valid JSON/,
    null: /invalid response/,
    "unknown-exercises": /did not return any exercises/,
  };
  for (const [mode, message] of Object.entries(expected)) {
    await t.test(mode, async t => {
      const app = await fixture(t, { mode });
      const response = await app.post("create-workout", { text: "Create a workout" });
      assert.equal(response.status, 502);
      assert.match(response.data.error, message);
      assert.doesNotMatch(JSON.stringify(response), /PRIVATE_|secret-test-token|TEST_ONLY/);
      assert.doesNotMatch(app.logs(), /PRIVATE_|secret-test-token|TEST_ONLY/);
      assert.deepEqual(await app.read("data/workout.json"), app.current);
      // No automatic paid retries.
      assert.equal((await app.calls()).length, 1);
      // A failed request must release its concurrency slot.
      const again = await app.post("create-workout", { text: "Try again" });
      assert.equal(again.status, 502);
      assert.doesNotMatch(again.data.error, /busy/);
    });
  }
});

test("empty advice is rejected", async t => {
  const app = await fixture(t, { mode: "empty-advice" });
  const response = await app.post("give-workout-advice", { text: "Any advice?" });
  assert.equal(response.status, 502);
  assert.match(response.data.error, /no workout advice/);
});

test("timed out requests are aborted without retrying", async t => {
  const app = await fixture(t, { mode: "timeout" });
  const response = await app.post("create-workout", { text: "Create a workout" });
  assert.equal(response.status, 502);
  assert.match(response.data.error, /timed out/);
  assert.deepEqual(await app.read("data/workout.json"), app.current);
  assert.equal((await app.calls()).length, 1);
});

test("generation limits concurrent requests and releases slots after success", async t => {
  const app = await fixture(t, { delay: 400 });
  const first = app.post("give-workout-advice", { text: "First" });
  const second = app.post("give-workout-advice", { text: "Second" });
  const deadline = Date.now() + 3000;
  while ((await app.calls()).length < 2) {
    assert.ok(Date.now() < deadline, "two provider requests should start");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const third = await app.post("give-workout-advice", { text: "Third" });
  assert.equal(third.status, 502);
  assert.match(third.data.error, /busy/);
  assert.equal((await app.calls()).length, 2);
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  assert.equal((await app.post("give-workout-advice", { text: "Fourth" })).status, 200);
});
