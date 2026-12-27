const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { CompositeDisposable, Disposable } = require("lumine");

describe("provider manager startup", () => {
  it("captures selector text without parsing until the first scope lookup", () => {
    const isolatedModule = { exports: {} };
    const parsed = [];
    vm.runInNewContext(
      fs.readFileSync(path.join(specDirectory, "../lib/provider-metadata.js"), "utf8"),
      {
        module: isolatedModule,
        AbortController,
        require(request) {
          assert.equal(request, "./scope-helpers");
          return {
            createSelectors(source) {
              parsed.push(source);
              return [source];
            },
            selectorsMatchScopeChain: (selectors, scope) => selectors.includes(scope),
          };
        },
      },
    );
    const provider = {
      scopeSelector: ".source.js",
      disableForScopeSelector: ".comment",
      enabled: false,
    };
    const metadata = new isolatedModule.exports(provider);
    provider.scopeSelector = ".source.css";
    provider.disableForScopeSelector = ".string";
    assert.equal(metadata.matchesScopeChain(".source.js"), false);
    assert.deepEqual(parsed, []);
    provider.enabled = true;
    assert.equal(metadata.matchesScopeChain(".source.js"), true);
    assert.equal(metadata.matchesScopeChain(".comment"), false);
    assert.equal(metadata.matchesScopeChain(".source.css"), false);
    assert.deepEqual(parsed, [".comment", ".source.js"]);
  });

  it("validates metadata synchronously when a provider is registered", () => {
    const isolatedModule = { exports: {} };
    let metadataLoads = 0;
    vm.runInNewContext(
      fs.readFileSync(path.join(specDirectory, "../lib/provider-manager.js"), "utf8"),
      {
        module: isolatedModule,
        require(request) {
          if (request === "./background-preparation")
            return require(request.replace("./", "../../lib/"));
          if (request === "lumine") return { CompositeDisposable, Disposable };
          if (request === "./provider-metadata") {
            metadataLoads++;
            return require("../../lib/provider-metadata");
          }
          throw new Error(`Unexpected provider bootstrap dependency: ${request}`);
        },
        lumine: {
          notifications: { addError() {} },
          config: {
            observe(_key, callback) {
              callback(false);
              return new Disposable();
            },
          },
        },
        console: { error() {} },
      },
    );
    const manager = new isolatedModule.exports();
    manager.initialize();
    manager.registerProvider({ scopeSelector: "source.js" });
    assert.equal(metadataLoads, 0);
    const provider = { scopeSelector: ".source.js", getSuggestions() {} };
    const registration = manager.registerProvider(provider);
    assert.equal(metadataLoads, 1);
    assert.equal(manager.isProviderRegistered(provider), true);
    assert.equal(manager.metadataForProvider(provider).scopeSelectors.length, 1);
    const unparseable = { scopeSelector: "()", getSuggestions() {} };
    manager.registerProvider(unparseable);
    assert.deepEqual(manager.metadataForProvider(unparseable).scopeSelectors, []);
    assert.equal(metadataLoads, 1);
    registration.dispose();
    assert.equal(manager.isProviderRegistered(provider), false);
    manager.dispose();
  });
});
