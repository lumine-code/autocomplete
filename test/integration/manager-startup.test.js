const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { CompositeDisposable, Disposable } = require("lumine");

describe("the autocomplete manager bootstrap", () => {
  it("registers synchronously and loads completion work outside the first request", async () => {
    const isolatedModule = { exports: {} };
    const commands = [];
    const configListeners = new Set();
    let runtimeLoads = 0;
    let receiver;
    class ProviderManager {
      prepare() {}
      initialize() {}
      dispose() {}
      onDidRemoveProvider() {
        return new Disposable();
      }
    }
    class SuggestionList {
      initialize() {}
      onDidConfirm() {
        return new Disposable();
      }
      onDidCancel() {
        return new Disposable();
      }
      onDidSelect() {
        return new Disposable();
      }
      changeItems() {}
      hide() {}
      dispose() {}
    }
    vm.runInNewContext(
      fs.readFileSync(path.join(specDirectory, "../lib/autocomplete-manager.js"), "utf8"),
      {
        module: isolatedModule,
        setTimeout,
        clearTimeout,
        require(request) {
          if (
            [
              "./background-preparation",
              "./change-text",
              "./completion-matches",
              "./get-additional-word-characters",
              "./unicode-helpers",
              "./snippet-parser",
              "./suggestion-list-element",
              "./suggestion-list-runtime",
            ].includes(request)
          )
            return require(request.replace("./", "../../lib/"));
          if (request === "lumine") return { CompositeDisposable, Disposable };
          if (request === "./provider-manager") return ProviderManager;
          if (request === "./suggestion-list") return SuggestionList;
          if (request === "./completion-runtime") {
            runtimeLoads++;
            return {
              findSuggestions() {
                receiver = this;
                return "requested";
              },
              mergeSuggestionsFromProviders: require("../../lib/completion-runtime")
                .mergeSuggestionsFromProviders,
            };
          }
          throw new Error(`Unexpected manager bootstrap dependency: ${request}`);
        },
        lumine: {
          grammars: { nullGrammar: { scopeName: "text.plain.null-grammar" } },
          config: {
            onDidChangeConfiguration(callback) {
              configListeners.add(callback);
              return new Disposable(() => configListeners.delete(callback));
            },
            observe(key, callback) {
              callback(key === "autocomplete.suppressActivationForEditorClasses" ? [] : false);
              return new Disposable();
            },
          },
          commands: {
            add(_selector, descriptors) {
              commands.push(...Object.keys(descriptors));
              return new Disposable();
            },
          },
          workspace: {
            observeTextEditors() {
              return new Disposable();
            },
            observePanes() {
              return new Disposable();
            },
          },
        },
      },
    );
    let manager = new isolatedModule.exports();
    manager.initialize();
    manager.findSuggestions();
    manager.confirm();
    assert.ok(commands.includes("autocomplete:activate"));
    assert.equal(runtimeLoads, 0);
    manager.didChangeBuffer({ origin: "reload" });
    manager.dispose();
    assert.equal(configListeners.size, 0);
    assert.equal(runtimeLoads, 0);
    manager = new isolatedModule.exports();
    manager.initialize();
    const mode = {};
    const buffer = {
      getLanguageMode: () => mode,
      getTextRevision: () => 0,
      getPathRevision: () => 0,
    };
    const cursor = { getBufferPosition: () => ({ isEqual: () => true }) };
    manager.editor = {
      getBuffer: () => buffer,
      getGrammar: () => ({ scopeName: "text.plain" }),
      getLastCursor: () => cursor,
      captureSelectionState: () => () => true,
      isReadOnly: () => false,
      isDestroyed: () => false,
    };
    manager.buffer = buffer;
    const publicRequest = manager.findSuggestions;
    const pending = manager.findSuggestions(true);
    assert.equal(runtimeLoads, 0);
    assert.equal(await pending, "requested");
    assert.equal(runtimeLoads, 1);
    assert.equal(receiver, manager);
    assert.equal(manager.findSuggestions, publicRequest);
    const unboundMerge = manager.mergeSuggestionsFromProviders;
    const suggestion = { text: "value" };
    assert.deepEqual(unboundMerge([null, [suggestion], []]), [suggestion]);
    manager.dispose();
    assert.equal(configListeners.size, 0);
  });
});
