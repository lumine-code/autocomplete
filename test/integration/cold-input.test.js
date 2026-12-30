const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

describe("typing before completion is prepared", () => {
  let editor, manager, finish, runtime;
  beforeEach(() => {
    runtime = { findSuggestions: mock.fn() };
    let row = 1,
      column = 0,
      text = "",
      revision = 0;
    const position = () => ({
      row,
      column,
      isEqual(other) {
        return this.row === other.row && this.column === other.column;
      },
    });
    const mode = {};
    const buffer = {
      getLanguageMode: () => mode,
      getTextRevision: () => revision,
      getPathRevision: () => 0,
    };
    const cursor = { getBufferPosition: position };
    editor = {
      getLastCursor: () => cursor,
      getBuffer: () => buffer,
      getGrammar: () => ({}),
      captureSelectionState() {
        const capturedRow = row;
        const capturedColumn = column;
        return () => row === capturedRow && column === capturedColumn;
      },
      isReadOnly: () => false,
      isDestroyed: () => false,
      insertText(value) {
        text += value;
        column += value.length;
        manager.didSettleTextInput({
          kind: "insert",
          text: value,
          beforeRevision: revision,
          afterRevision: ++revision,
          changes: [{ oldText: "", newText: value }],
        });
      },
      lineTextForBufferRow: () => text,
      setCursorBufferPosition(point) {
        [row, column] = point;
      },
      destroy() {},
    };
    const isolatedModule = { exports: {} };
    class Preparation {
      constructor(steps) {
        this.promise = new Promise((resolve) => {
          finish = () => {
            for (const step of steps) this.value = step();
            resolve(this.value);
          };
          this.resolve = resolve;
        });
      }
      prepare() {
        return this.promise;
      }
      dispose() {
        finish = () => {};
        this.resolve(null);
      }
    }
    vm.runInNewContext(
      fs.readFileSync(path.join(specDirectory, "../lib/autocomplete-manager.js"), "utf8"),
      {
        module: isolatedModule,
        lumine: { grammars: lumine.grammars, workspace: { isTextEditor: () => false } },
        setTimeout,
        clearTimeout,
        console,
        require(request) {
          if (request === "./background-preparation") return Preparation;
          if (request === "./provider-manager")
            return class {
              prepare() {}
            };
          if (request === "./suggestion-list")
            return class {
              changeItems() {}
              isActive() {
                return false;
              }
              hide() {}
            };
          if (request === "./completion-runtime") return runtime;
          if (request.startsWith("./")) return {};
          return require(request);
        },
      },
    );
    manager = new isolatedModule.exports();
    manager.editor = editor;
    manager.buffer = buffer;
    mock.method(manager, "processTextInput", () => {});
  });
  afterEach(() => {
    manager.dispose();
    editor.destroy();
  });
  const complete = async () => {
    finish();
    await Promise.resolve();
    await Promise.resolve();
  };

  it("retires closed Backspace without starting popup preparation", () => {
    const prepare = mock.method(manager, "prepareCompletion");
    const capture = mock.method(manager, "captureCompletionContext");
    const changed = mock.method(manager.suggestionList, "changeItems");
    manager.autoActivationEnabled = true;
    manager.backspaceTriggersAutocomplete = false;
    manager.didSettleTextInput({ kind: "delete", afterRevision: 0 });
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(capture.mock.callCount(), 0);
    assert.equal(changed.mock.callCount(), 1);
    assert.equal(changed.mock.calls[0].arguments[0], null);
    assert.equal(manager.shouldDisplaySuggestions, false);
  });

  it("inserts immediately and processes only the latest typed prefix", async () => {
    editor.insertText("a");
    editor.insertText("p");
    assert.equal(editor.lineTextForBufferRow(1), "ap");
    assert.equal(manager.processTextInput.mock.callCount(), 0);
    await complete();
    assert.equal(manager.processTextInput.mock.callCount(), 1);
  });

  it("does not reopen completion after cancellation", async () => {
    editor.insertText("a");
    manager.cancelSuggestions();
    await complete();
    assert.equal(manager.processTextInput.mock.callCount(), 0);
  });

  it("does not reopen completion after losing focus", async () => {
    editor.insertText("a");
    manager.updateCurrentEditor(null);
    await complete();
    assert.equal(manager.processTextInput.mock.callCount(), 0);
  });

  it("does not request the old prefix after moving the cursor", async () => {
    editor.insertText("a");
    editor.setCursorBufferPosition([0, 0]);
    await complete();
    assert.equal(manager.processTextInput.mock.callCount(), 0);
  });

  it("cancels cold work when the package is disposed", async () => {
    editor.insertText("a");
    manager.dispose();
    await complete();
    assert.equal(manager.processTextInput.mock.callCount(), 0);
  });

  it("invalidates a cold manual request immediately when the text changes", async () => {
    const pending = manager.findSuggestions(true);
    editor.insertText("a");
    await complete();
    await pending;
    assert.equal(runtime.findSuggestions.mock.callCount(), 0);
    assert.equal(manager.processTextInput.mock.callCount(), 1);
  });
});
