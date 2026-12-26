const { it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { openWithProvider } = require("../../spec/manager-fixture");
const { triggerAutocompletion, waitForAutocomplete } = require("../../spec/spec-helper");

let editor, editorView, provider;
beforeEach(async (t) => {
  ({ editor, editorView, provider } = await openWithProvider(t));
});

async function renderSuggestion(fields) {
  provider.getSuggestions = () => [{ text: "ok", ...fields }];
  triggerAutocompletion(editor);
  await waitForAutocomplete(editor);
  return editorView.querySelector(".autocomplete li");
}

it("leaves all label and icon slots empty when none are specified", async () => {
  const item = await renderSuggestion({});
  for (const selector of [".icon-container", ".left-label", ".right-label"])
    assert.equal(item.querySelector(selector).childNodes.length, 0);
});

for (const [title, fields, selector, text] of [
  ["displays the first letter of an unknown type", { type: "omg" }, ".icon", "o"],
  ["uses the default snippet icon", { type: "snippet" }, ".icon i.icon-move-right"],
  ["renders a supplied icon", { iconHTML: '<i class="omg"></i>' }, ".icon .omg"],
  [
    "falls back to the type icon for a non-string icon",
    { iconHTML: true, type: "something" },
    ".icon",
    "s",
  ],
]) {
  it(title, async () => {
    const item = await renderSuggestion(fields);
    const icon = item.querySelector(".icon-container " + selector);
    assert.ok(icon instanceof HTMLElement);
    if (text !== undefined) assert.equal(icon.textContent, text);
  });
}

for (const [title, fields] of [
  ["leaves the icon empty for an empty type", { type: "" }],
  ["suppresses the type icon if explicitly disabled", { iconHTML: false, type: "something" }],
  ["leaves the icon empty for an invalid icon without a type", { iconHTML: true }],
]) {
  it(title, async () => {
    const item = await renderSuggestion(fields);
    assert.equal(item.querySelector(".icon-container").childNodes.length, 0);
  });
}

for (const side of ["left", "right"]) {
  const html = '<i class="something">sometext</i>';
  it("shows a " + side + " label literally", async () => {
    const item = await renderSuggestion({ [side + "Label"]: html });
    assert.equal(item.querySelector("." + side + "-label").textContent, html);
  });
  it("renders markup in a " + side + " HTML label", async () => {
    const item = await renderSuggestion({ [side + "LabelHTML"]: html });
    assert.equal(item.querySelector("." + side + "-label .something").textContent, "sometext");
  });
}
