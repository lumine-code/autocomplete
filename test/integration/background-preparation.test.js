const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

describe("background completion preparation", () => {
  let Preparation, tasks, now;
  beforeEach(() => {
    tasks = new Map();
    now = 0;
    let next = 0;
    const isolatedModule = { exports: {} };
    vm.runInNewContext(
      fs.readFileSync(path.join(specDirectory, "../lib/background-preparation.js"), "utf8"),
      {
        module: isolatedModule,
        require(request) {
          if (request !== "node:timers") throw new Error(request);
          return {
            setTimeout(callback) {
              tasks.set(++next, callback);
              return next;
            },
            clearTimeout(id) {
              tasks.delete(id);
            },
          };
        },
        performance: { now: () => now },
        requestIdleCallback(callback, options) {
          assert.equal(options.timeout, 100);
          tasks.set(++next, callback);
          return next;
        },
        cancelIdleCallback(id) {
          tasks.delete(id);
        },
      },
    );
    Preparation = isolatedModule.exports;
  });
  const step = (deadline) => {
    const [id, callback] = tasks.entries().next().value;
    tasks.delete(id);
    callback(deadline);
  };

  it("shares preparation and yields between parts without blocking the caller", async () => {
    const calls = [];
    const preparation = new Preparation([
      () => calls.push("load"),
      () => {
        calls.push("construct");
        return "ready";
      },
    ]);
    const first = preparation.prepare();
    assert.equal(preparation.prepare(), first);
    assert.deepEqual(calls, []);
    step();
    assert.deepEqual(calls, ["load"]);
    assert.equal(preparation.value, null);
    step();
    assert.equal(await first, "ready");
    assert.equal(preparation.value, "ready");
    assert.equal(tasks.size, 0);
  });

  it("cancels queued construction and settles waiting requests on disposal", async () => {
    let constructed = false;
    const preparation = new Preparation([
      () => {},
      () => {
        constructed = true;
      },
    ]);
    const pending = preparation.prepare();
    step();
    preparation.dispose();
    assert.equal(tasks.size, 0);
    assert.equal(await pending, null);
    assert.equal(await preparation.prepare(), null);
    assert.equal(constructed, false);
  });

  it("reports failure and retries only the failed part", async () => {
    let loads = 0,
      attempts = 0;
    const preparation = new Preparation([
      () => loads++,
      () => {
        if (++attempts === 1) throw new Error("load failed");
        return "ready";
      },
    ]);
    const failure = preparation.prepare().catch((error) => error.message);
    step();
    step();
    assert.equal(await failure, "load failed");
    const retry = preparation.prepare();
    step();
    assert.equal(await retry, "ready");
    assert.equal(loads, 1);
  });

  it("batches cheap loads but yields once its own allowance is spent", async () => {
    const calls = [];
    const preparation = new Preparation([
      () => {
        calls.push(1);
        now += 2;
      },
      () => {
        calls.push(2);
        now += 2;
      },
      () => {
        calls.push(3);
        return "ready";
      },
    ]);
    const pending = preparation.prepare();
    step({ timeRemaining: () => 50 });
    assert.deepEqual(calls, [1, 2]);
    step({ timeRemaining: () => 50 });
    assert.equal(await pending, "ready");
    assert.deepEqual(calls, [1, 2, 3]);
  });

  it("promotes idle preparation for real input without running loaders synchronously", async () => {
    const calls = [];
    const preparation = new Preparation([() => calls.push(1), () => "ready"]);
    const pending = preparation.prepare();
    const idleId = tasks.keys().next().value;
    assert.equal(preparation.prepare(true), pending);
    assert.equal(tasks.has(idleId), false);
    assert.equal(tasks.size, 1);
    const taskId = tasks.keys().next().value;
    preparation.prepare(true);
    assert.equal(tasks.has(taskId), true);
    assert.deepEqual(calls, []);
    step();
    assert.deepEqual(calls, [1]);
    assert.equal(preparation.value, null);
    step();
    assert.equal(await pending, "ready");
  });
});
