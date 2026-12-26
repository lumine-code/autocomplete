const { it } = require("node:test");
const assert = require("node:assert/strict");
const SuggestionList = require("../lib/suggestion-list");

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

it("reports deferred suggestion batches during a wheel burst", { timeout: 30000 }, async (t) => {
  const stylesheet = lumine.themes.requireStylesheet(require.resolve("../styles/main.css"));
  const list = new SuggestionList();
  list.initialize();
  const view = list.suggestionListElement;
  const host = document.createElement("div");
  host.className = "autocomplete";
  host.appendChild(view.element);
  globalThis.attachToDOM(host);
  const added = new Map();
  const render = view.renderItem.bind(view);
  t.mock.method(view, "renderItem", (...args) => {
    const timestamp = document.timeline.currentTime;
    added.set(timestamp, (added.get(timestamp) || 0) + 1);
    return render(...args);
  });
  try {
    for (const count of [200, 1000]) {
      lumine.config.set("autocomplete.maxSuggestions", count);
      list.changeItems(
        Array.from({ length: count }, (_, i) => ({
          text: "Suggestion" + i,
          type: "function",
          leftLabel: "public",
          rightLabel: "Function" + i,
        })),
      );
      await conditionPromise(
        () => (view.extraItems || view.viewport) && view.uiProps?.itemHeight > 0,
      );
      await frame();
      added.clear();
      const intervals = [];
      let previous = await frame();
      for (let i = 0; i < 25; i++) {
        view.scroller.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 100, cancelable: true, bubbles: true }),
        );
        const now = await frame();
        intervals.push(now - previous);
        previous = now;
      }
      await conditionPromise(() => !view.extraItems);
      const mounted = view.ol.querySelectorAll('[role="option"]').length;
      if (count > 200) assert.ok(mounted > 0 && mounted < 50);
      else assert.equal(mounted, count);
      assert.ok(view.scroller.scrollTop > 0);
      intervals.sort((a, b) => a - b);
      console.log(
        "AUTOCOMPLETE_SCROLL=" +
          JSON.stringify({
            count,
            mounted,
            frames: intervals.length,
            maxAdded: Math.max(...added.values()),
            p95: intervals[Math.ceil(intervals.length * 0.95) - 1],
            p99: intervals[Math.ceil(intervals.length * 0.99) - 1],
            over20ms: intervals.filter((ms) => ms > 20).length,
          }),
      );
    }
  } finally {
    list.dispose();
    host.remove();
    stylesheet.dispose();
  }
});
