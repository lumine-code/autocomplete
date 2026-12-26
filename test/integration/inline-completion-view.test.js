const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
beforeEach(require("../../spec/spec-helper").prepare);
const InlineCompletionView = require("../../lib/inline-completion-view");

describe("Inline completion ghost text", () => {
  let editor, element, view;
  beforeEach(async () => {
    const pack = await lumine.packages.activatePackage("autocomplete");
    await pack.resourceLoadPromise;
    editor = lumine.workspace.buildTextEditor({ autoHeight: false, softWrapped: false });
    element = editor.getElement();
    element.style.width = "600px";
    element.style.height = "140px";
    globalThis.attachToDOM(element);
    element.setUpdatedSynchronously(true);
    view = new InlineCompletionView(editor);
  });

  afterEach(() => {
    view.destroy();
    editor.destroy();
    element.remove();
  });

  function rendered(selector, pseudo) {
    element.component.updateSync();
    const node = element.querySelector(selector);
    assert.notEqual(node, null);
    return node && (pseudo ? window.getComputedStyle(node, pseudo) : node);
  }

  function suffixCoordinates() {
    for (const line of element.querySelectorAll(".line")) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const offset = node.textContent.indexOf("Z");
        if (offset < 0) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const { left, top, width } = range.getBoundingClientRect();
        return { left, top, width };
      }
    }
    throw new Error("The editor did not render the suffix glyph.");
  }

  function renderedGeometry() {
    element.component.updateSync();
    const position = (selector) => {
      const { left, top } = element.querySelector(selector).getBoundingClientRect();
      return { left, top };
    };
    return {
      cursor: position(".cursor"),
      input: position(".hidden-input"),
      suffix: suffixCoordinates(),
    };
  }

  it("renders at an empty line and at end of line without editing the buffer", () => {
    const start = element.pixelPositionForBufferPosition([0, 0]);
    assert.equal(view.show({ position: [0, 0], text: 'say("hello")' }), true);
    const empty = rendered(".autocomplete-inline-ghost-empty", "::before");
    assert.ok(empty.content.includes('say(\\"hello\\")'));
    assert.equal(empty.pointerEvents, "none");
    assert.deepEqual(element.pixelPositionForBufferPosition([0, 0]), start);
    assert.equal(editor.getText(), "");
    editor.setText("say");
    assert.equal(view.isShowing(), false);
    const end = element.pixelPositionForBufferPosition([0, 3]);
    assert.equal(view.show({ position: [0, 3], text: "(hello)" }), true);
    assert.ok(rendered(".autocomplete-inline-ghost-end", "::after").content.includes("(hello)"));
    assert.deepEqual(element.pixelPositionForBufferPosition([0, 3]), end);
    assert.equal(editor.getText(), "say");
  });

  it("keeps the caret and native input at a midline preview while moving the suffix", () => {
    const source = "abcZtail";
    const anchor = [0, 3];
    editor.setText(source);
    editor.setCursorBufferPosition(anchor);
    element.focus();
    const before = renderedGeometry();
    assert.deepEqual(before.input, before.cursor);
    assert.ok(before.suffix.width > 0);

    assert.equal(view.show({ position: anchor, text: " a long inline preview " }), true);
    const preview = renderedGeometry();
    assert.ok(preview.suffix.left > before.suffix.left + 10);
    assert.equal(preview.suffix.top, before.suffix.top);
    assert.deepEqual(preview.cursor, before.cursor);
    assert.deepEqual(preview.input, before.input);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), anchor);
    assert.equal(editor.getText(), source);

    view.clear();
    assert.deepEqual(renderedGeometry(), before);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), anchor);
  });

  it("keeps a later caret aligned with its real text when the preview anchor comes first", () => {
    const caret = [0, 5];
    editor.setText("abcZtail");
    editor.setCursorBufferPosition(caret);
    element.focus();
    const before = renderedGeometry();

    assert.equal(view.show({ position: [0, 3], text: " a long inline preview " }), true);
    const preview = renderedGeometry();
    const suffixShift = preview.suffix.left - before.suffix.left;
    const cursorShift = preview.cursor.left - before.cursor.left;
    assert.ok(suffixShift > 10);
    // The editor rounds caret coordinates, while DOM text ranges have fractional pixels.
    assert.ok(Math.abs(cursorShift - suffixShift) <= 1);
    assert.equal(preview.cursor.top, before.cursor.top);
    assert.deepEqual(preview.input, preview.cursor);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), caret);
  });

  it("keeps the caret and native input before a ghost at the start of a wrapped row", () => {
    editor.update({ softWrapped: true, softWrapMaxColumn: 10 });
    editor.setText("abcdefghijZtail");
    const anchor = [0, 10];
    editor.setCursorBufferPosition(anchor);
    element.focus();
    const before = renderedGeometry();
    assert.deepEqual(editor.getCursorScreenPosition().toArray(), [1, 0]);
    assert.deepEqual(before.input, before.cursor);

    assert.equal(view.show({ position: anchor, text: " ghost " }), true);
    const preview = renderedGeometry();
    assert.notEqual(element.querySelector(".autocomplete-inline-ghost-before"), null);
    assert.ok(preview.suffix.left > before.suffix.left + 10);
    assert.equal(preview.suffix.top, before.suffix.top);
    assert.deepEqual(preview.cursor, before.cursor);
    assert.deepEqual(preview.input, before.input);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), anchor);

    view.clear();
    assert.deepEqual(renderedGeometry(), before);
  });

  it("adds a bounded multiline block and keeps subsequent source text readable", () => {
    editor.setText("first\nreal next line");
    element.component.updateSync();
    const nextBefore = element.pixelPositionForBufferPosition([1, 0]).top;
    const group = [" first ghost", "  <literal>", ...Array.from({ length: 14 }, () => "more")];
    assert.equal(view.show({ position: [0, 5], text: group.join("\r\n") }), true);
    const continuation = rendered(".autocomplete-inline-continuation");
    assert.equal(continuation.textContent.split("\n").length, 11);
    assert.ok(continuation.textContent.includes("  <literal>"));
    assert.equal(continuation.textContent.endsWith("…"), true);
    assert.equal(continuation.querySelector("literal"), null);
    assert.equal(continuation.getAttribute("aria-hidden"), "true");
    assert.equal(window.getComputedStyle(continuation).pointerEvents, "none");
    assert.ok(element.pixelPositionForBufferPosition([1, 0]).top > nextBefore);
    assert.equal(editor.getText(), "first\nreal next line");
    view.clear();
    element.component.updateSync();
    assert.equal(element.querySelector(".autocomplete-inline-continuation"), null);
    assert.equal(element.pixelPositionForBufferPosition([1, 0]).top, nextBefore);
  });

  it("marks replaced source without hiding it, including a deletion-only preview", () => {
    editor.setText("keep remove keep");
    const replacementRange = [
      [0, 5],
      [0, 11],
    ];
    assert.equal(view.show({ position: [0, 5], text: "new", replacementRange }), true);
    const replacement = rendered(".autocomplete-inline-replacement");
    assert.equal(replacement.textContent, "remove");
    assert.equal(window.getComputedStyle(replacement).textDecorationLine, "line-through");
    assert.ok(rendered(".autocomplete-inline-ghost-after", "::after").content.includes("new"));
    assert.equal(view.show({ position: [0, 5], text: "", replacementRange }), true);
    assert.equal(rendered(".autocomplete-inline-replacement").textContent, "remove");
    assert.equal(element.querySelector(".autocomplete-inline-ghost-after"), null);
    assert.equal(editor.getText(), "keep remove keep");
  });

  it("withdraws a folded or detached anchor and releases its decorations", () => {
    editor.setText("first\nsecond\nthird");
    assert.equal(view.show({ position: [1, 6], text: " ghost\nextra row" }), true);
    editor.foldBufferRowRange(0, 1);
    element.component.updateSync();
    assert.equal(view.isShowing(), false);
    assert.equal(view.show({ position: [1, 6], text: " hidden ghost" }), false);
    editor.unfoldAll();
    element.component.updateSync();
    assert.equal(view.show({ position: [0, 0], text: "ghost" }), true);
    assert.ok(rendered(".autocomplete-inline-ghost-before", "::before").content.includes("ghost"));
    element.remove();
    assert.equal(view.isShowing(), false);
    assert.equal(
      editor
        .getDecorations()
        .some((decoration) => decoration.getProperties().class?.startsWith("autocomplete-inline-")),
      false,
    );
  });
});
