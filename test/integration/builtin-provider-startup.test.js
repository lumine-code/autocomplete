const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { CompositeDisposable, Disposable } = require("lumine");

describe("the built-in completion provider bootstrap", () => {
  let manager, constructed, suggestions, preparationLoads;

  beforeEach(() => {
    constructed = 0;
    preparationLoads = 0;
    suggestions = ["word"];
    const isolatedModule = { exports: {} };
    vm.runInNewContext(
      fs.readFileSync(path.join(specDirectory, "../lib/provider-manager.js"), "utf8"),
      {
        module: isolatedModule,
        lumine: {
          config: {
            observe(key, callback) {
              callback(key === "autocomplete.enableBuiltinProvider" ? true : []);
              return new Disposable();
            },
          },
        },
        require: (request) => {
          if (request === "./background-preparation") preparationLoads++;
          if (request === "lumine") return { CompositeDisposable, Disposable };
          if (request === "./subsequence-provider") {
            return class {
              constructor() {
                constructed++;
              }
              getSuggestions() {
                return suggestions;
              }
              dispose() {}
            };
          }
          return require(
            request.startsWith(".") ? path.join(specDirectory, "../lib", request) : request,
          );
        },
      },
    );
    manager = new isolatedModule.exports();
    manager.initialize();
  });

  afterEach(() => manager.dispose());

  it("registers metadata and retires an unused provider without building its buffer pool", () => {
    assert.equal(manager.defaultProvider.scopeSelector, "*");
    assert.equal(manager.isProviderRegistered(manager.defaultProvider), true);
    manager.toggleDefaultProvider(false);
    assert.equal(constructed, 0);
    assert.equal(preparationLoads, 0);
  });

  it("builds the buffer pool once outside the first request and keeps warm requests synchronous", async () => {
    assert.equal(constructed, 0);
    const pending = manager.defaultProvider.getSuggestions({});
    assert.equal(constructed, 0);
    assert.equal(await pending, suggestions);
    assert.equal(preparationLoads, 1);
    assert.equal(manager.defaultProvider.getSuggestions({}), suggestions);
    assert.equal(constructed, 1);
  });
  it("does not answer an aborted cold request", async () => {
    const controller = new AbortController();
    const pending = manager.defaultProvider.getSuggestions({ signal: controller.signal });
    controller.abort();
    assert.deepEqual(structuredClone(await pending), []);
  });
  it("cancels cold construction on disable and uses the new generation on re-enable", async () => {
    const old = manager.defaultProvider;
    const pending = old.getSuggestions({});
    manager.toggleDefaultProvider(false);
    assert.deepEqual(structuredClone(await pending), []);
    assert.equal(constructed, 0);
    manager.toggleDefaultProvider(true);
    assert.equal(await manager.defaultProvider.getSuggestions({}), suggestions);
    assert.deepEqual(structuredClone(old.getSuggestions({})), []);
    assert.equal(constructed, 1);
  });
});
