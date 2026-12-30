const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
beforeEach(require("../../spec/spec-helper").prepare);
const path = require("path");

describe("completion theme ownership", () => {
  let stylesheet;
  let host;
  let icon;

  beforeEach(() => {
    stylesheet = lumine.themes.requireStylesheet(
      path.join(specDirectory, "..", "styles", "main.css"),
    );
    host = document.createElement("div");
    host.className = "theme-one-day-ui";
    host.innerHTML =
      '<autocomplete-suggestion-list class="select-list popover-list"><div class="suggestion-list-scroller"><ol class="list-group" role="listbox"><li role="option"><span class="icon-container"><i class="icon class"><span class="icon-letter">C</span></i></span></li></ol></div></autocomplete-suggestion-list>';
    icon = host.querySelector(".icon");
    globalThis.attachToDOM(host);
  });

  afterEach(() => {
    host.remove();
    stylesheet.dispose();
  });

  it("limits the table layout and arrow highlight to actual completion rows", () => {
    const overlay = document.createElement("lumine-overlay");
    overlay.className = "autocomplete";
    overlay.style.cssText =
      "--overlay-background-color: rgb(10,20,30); --background-color-selected: rgb(60,70,80)";
    const popup = host.firstElementChild;
    const row = popup.querySelector("li");
    popup.insertAdjacentHTML(
      "beforeend",
      '<div class="suggestion-description"><ol class="list-group"><li class="selected">Note</li></ol></div>',
    );
    overlay.append(popup);
    host.append(overlay);
    assert.equal(getComputedStyle(row).display, "table-row");
    assert.equal(getComputedStyle(row, "::after").content, "none");
    assert.notEqual(
      getComputedStyle(popup.querySelector(".suggestion-description li")).display,
      "table-row",
    );
    for (const [position, edge] of [
      ["below", "borderBottomColor"],
      ["above", "borderTopColor"],
    ]) {
      overlay.dataset.overlayPosition = position;
      assert.equal(getComputedStyle(overlay, "::after")[edge], "rgb(10, 20, 30)");
      row.classList.add("selected");
      assert.equal(getComputedStyle(overlay, "::after")[edge], "rgb(60, 70, 80)");
      row.classList.remove("selected");
    }
  });

  it("moves the arrow without passing the changing offsets to every suggestion", () => {
    const overlay = document.createElement("lumine-overlay");
    overlay.className = "autocomplete";
    overlay.style.width = "400px";
    overlay.append(host.querySelector("autocomplete-suggestion-list"));
    host.append(overlay);
    overlay.style.setProperty("--overlay-margin-left", "10px");
    for (const offset of [60, 110]) {
      overlay.style.setProperty("--overlay-anchor-offset", offset + "px");
      for (const arrow of ["::before", "::after"])
        assert.equal(getComputedStyle(overlay, arrow).left, offset + 10 - 6 + "px");
      for (const name of ["--overlay-anchor-offset", "--overlay-margin-left"])
        assert.equal(getComputedStyle(icon).getPropertyValue(name), "");
    }
  });

  it("keeps every selected completion label on the opaque selection foreground", () => {
    host.style.setProperty("--text-color-selected", "rgb(20, 40, 60)");
    const row = host.querySelector("li");
    row.classList.add("selected");
    row.innerHTML = ["word", "word-detail", "left-label", "right-label", "snippet-completion"]
      .map((name) => `<span class="${name}">Label</span>`)
      .join("");
    for (const label of row.children)
      assert.equal(getComputedStyle(label).color, "rgb(20, 40, 60)");
  });

  function backgroundPixel() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.fillStyle = getComputedStyle(icon).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  }

  it("keeps a pale syntax glyph on an opaque syntax badge under a light UI theme", () => {
    host.style.cssText =
      "--overlay-background-color: rgb(250,250,250); --syntax-background-color: rgb(10,20,30); --syntax-color-class: rgb(220,230,240);";
    assert.equal(getComputedStyle(icon).color, "rgb(220, 230, 240)");
    const backing = backgroundPixel();
    assert.equal(backing[3], 255);
    assert.ok(backing[0] < 100);
    assert.ok(backing[1] < 100);
    assert.ok(backing[2] < 100);
    host.style.setProperty("--overlay-background-color", "rgb(100,110,120)");
    assert.deepEqual(backgroundPixel(), backing);
  });

  it("follows the syntax foreground and background under the opposite UI pair", () => {
    host.className = "theme-one-night-ui";
    host.style.cssText =
      "--overlay-background-color: rgb(10,20,30); --syntax-background-color: rgb(240,245,250); --syntax-color-class: rgb(20,30,40);";
    assert.equal(getComputedStyle(icon).color, "rgb(20, 30, 40)");
    const backing = backgroundPixel();
    assert.equal(backing[3], 255);
    assert.ok(backing[0] > 190);
    assert.ok(backing[1] > 190);
    assert.ok(backing[2] > 190);
    host.style.setProperty("--syntax-color-class", "rgb(40,180,90)");
    assert.equal(getComputedStyle(icon).color, "rgb(40, 180, 90)");
    assert.notDeepEqual(backgroundPixel(), backing);
    const recolored = backgroundPixel();
    host.style.setProperty("--syntax-background-color", "rgb(200,210,220)");
    assert.notDeepEqual(backgroundPixel(), recolored);
  });

  it("uses the documentation overlay color independently of the suggestion list and code", () => {
    host.style.cssText =
      "--overlay-background-color: rgb(250,250,250); --overlay-documentation-background-color: rgb(210,220,230); --syntax-background-color: rgb(10,20,30);";
    const list = host.querySelector("autocomplete-suggestion-list");
    const description = document.createElement("div");
    description.className = "suggestion-description";
    description.innerHTML =
      '<div class="suggestion-description-content markdown-description"><pre>example</pre></div>';
    list.appendChild(description);
    const code = description.querySelector("pre");

    assert.equal(getComputedStyle(list).backgroundColor, "rgb(250, 250, 250)");
    assert.equal(getComputedStyle(description).backgroundColor, "rgb(210, 220, 230)");
    assert.equal(getComputedStyle(code).backgroundColor, "rgb(10, 20, 30)");

    host.style.setProperty("--overlay-documentation-background-color", "rgb(90,100,110)");
    assert.equal(getComputedStyle(description).backgroundColor, "rgb(90, 100, 110)");
    assert.equal(getComputedStyle(list).backgroundColor, "rgb(250, 250, 250)");
    assert.equal(getComputedStyle(code).backgroundColor, "rgb(10, 20, 30)");
  });
});
