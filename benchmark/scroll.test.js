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
      await conditionPromise(() => !view.extraItems && !view.wheelScroll.active);
      await frame();
      const { scrollTop, clientHeight } = view.scroller;
      const { itemHeight } = view.uiProps;
      const first = Math.floor(scrollTop / itemHeight);
      const end = Math.min(count, Math.ceil((scrollTop + clientHeight) / itemHeight));
      const top = view.scroller.getBoundingClientRect().top + view.scroller.clientTop;
      assert.equal(list.displayedItems.length, count);
      assert.ok(scrollTop > 0 && end > first);
      for (let index = first; index < end; index++) {
        const row = view.rowAt(index);
        assert.ok(row?.isConnected, `missing visible suggestion ${index}`);
        assert.equal(row.dataset.index, String(index));
        const offset = row.getBoundingClientRect().top - top;
        assert.ok(Math.abs(offset - (index * itemHeight - scrollTop)) <= 1);
      }
      const mounted = view.ol.querySelectorAll('[role="option"]').length;
      if (count > 200) {
        // Synthetic events use the JS wheel path. Its active window keeps two
        // screens on either side, plus a partial row and the pinned selection.
        const screen = Math.ceil(clientHeight / itemHeight);
        assert.ok(mounted <= 5 * screen + 2, `mounted ${mounted} rows for a ${screen}-row port`);
        assert.ok(view.rowAt(0)?.isConnected);
        assert.equal(view.rowAt(0).getAttribute("aria-selected"), "true");
      } else assert.equal(mounted, count);
      intervals.sort((a, b) => a - b);
      console.log(
        "AUTOCOMPLETE_SCROLL=" +
          JSON.stringify({
            count,
            mounted,
            visible: end - first,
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
