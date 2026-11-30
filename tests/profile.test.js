const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("profile edits persist measurements, experience and units", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spotme-profile-test-"));
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await fs.rm(directory, { recursive: true, force: true });
  });
  const original = {
    name: "Test lifter", height: { cm: 175 }, weight: { kg: 75 },
    experienceLevel: "Intermediate", goals: ["Build muscle"],
    preferences: { units: "metric", notifications: true, equipmentAccess: ["Barbell"] },
  };
  const file = path.join(directory, "data/user.json");
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, JSON.stringify(original));
  await fs.copyFile(path.join(__dirname, "..", "server.js"), path.join(directory, "server.js"));
  await fs.symlink(path.join(__dirname, "..", "node_modules"), path.join(directory, "node_modules"), "dir");
  await fs.writeFile(path.join(directory, "bootstrap.js"), `
    const http = require("node:http");
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function (...args) {
      this.once("listening", () => process.send(this.address()));
      return listen.apply(this, args);
    };
    require("./server.js");
  `);
  child = fork(path.join(directory, "bootstrap.js"), [], { silent: true, env: { ...process.env, PORT: "0" } });
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Test server did not start")), 5000);
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Test server exited before startup")));
    child.once("message", address => { clearTimeout(timer); resolve(address); });
  });
  const url = `http://127.0.0.1:${address.port}`;
  async function edit(category, value, action = "set") {
    const response = await fetch(`${url}/api/profile`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category, action, value }),
    });
    return { status: response.status, ...await response.json() };
  }
  async function saved() {
    const response = await fetch(`${url}/data/user.json`);
    return response.json();
  }

  await t.test("height and weight changes keep unrelated preferences", async () => {
    assert.equal((await edit("height", 180)).user.height.cm, 180);
    assert.equal((await edit("weight", 81)).user.weight.kg, 81);
    const user = await saved();
    assert.equal(user.weight.kg / (user.height.cm / 100) ** 2, 25);
    assert.deepEqual(user.preferences, original.preferences);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), user);
  });

  await t.test("editing BMI updates weight using the saved height", async () => {
    const result = await edit("bmi", 22);
    assert.equal(result.status, 200);
    assert.equal(result.user.height.cm, 180);
    assert.ok(Math.abs(result.user.weight.kg - 71.28) < 1e-9);
    assert.equal((await saved()).weight.kg, result.user.weight.kg);
  });

  await t.test("experience and units persist without converting stored measurements", async () => {
    for (const level of ["Beginner", "Advanced", "Intermediate"]) {
      assert.equal((await edit("experienceLevel", level)).user.experienceLevel, level);
    }
    const before = await saved();
    for (const units of ["imperial", "metric"]) {
      const result = await edit("units", units);
      assert.equal(result.user.preferences.units, units);
      assert.deepEqual(result.user.height, before.height);
      assert.deepEqual(result.user.weight, before.weight);
    }
  });

  await t.test("invalid field values do not change the saved profile", async () => {
    const before = await fs.readFile(file, "utf8");
    const invalid = [
      ...["height", "weight", "bmi"].flatMap(category => [0, -1, "75", null, {}, 1e309].map(value => [category, value])),
      ["experienceLevel", "Expert"], ["units", "stones"], ["notifications", "true"],
      ["name", "Other lifter"], ["workoutDaysPerWeek", 4],
    ];
    for (const [category, value] of invalid) {
      assert.equal((await edit(category, value)).status, 400, `${category}: ${JSON.stringify(value)}`);
    }
    assert.equal((await edit("height", 180, "add")).status, 400);
    assert.equal(await fs.readFile(file, "utf8"), before);
  });

  await t.test("BMI requires a saved height", async () => {
    const user = await saved();
    delete user.height;
    await fs.writeFile(file, JSON.stringify(user));
    assert.equal((await edit("bmi", 23)).status, 400);
    assert.deepEqual(await saved(), user);
  });

  await t.test("existing list and notification controls still save", async () => {
    assert.deepEqual((await edit("goals", "Improve strength", "add")).user.goals, ["Build muscle", "Improve strength"]);
    assert.equal((await edit("goals", "improve strength", "add")).status, 409);
    assert.deepEqual((await edit("goals", "Improve strength", "remove")).user.goals, ["Build muscle"]);
    assert.equal((await edit("notifications", false)).user.preferences.notifications, false);
  });
});
