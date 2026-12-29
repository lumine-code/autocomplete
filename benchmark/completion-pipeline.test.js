const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");

// Set COMPLETION_PACKAGE to the checkout and COMPLETION_OUTPUT to a fresh JSON
// path. COMPLETION_STRESS=single or stream includes warmup GC and heap probes.
function observeMemory(t) {
  const { performance: clock, PerformanceObserver } = require("node:perf_hooks");
  const { getHeapStatistics } = require("node:v8");
  const gc = [];
  const collect = (events) => {
    for (const { startTime, duration, detail } of events)
      gc.push({ startTime, duration, kind: detail.kind });
  };
  const observer = new PerformanceObserver((list) => collect(list.getEntries()));
  observer.observe({ entryTypes: ["gc"] });
  t.after(() => observer.disconnect());
  return {
    gc,
    sample: () => ({ time: clock.now(), heap: getHeapStatistics().used_heap_size }),
    async finish() {
      // The final collection can precede the observer's own event loop turn.
      await new Promise((resolve) => setImmediate(resolve));
      collect(observer.takeRecords());
    },
  };
}

describe("Completion pipeline performance", () => {
  it(
    "measures real provider requests through first popup layout",
    { timeout: 180000 },
    async (t) => {
      const textGrammarPackage = await lumine.packages.activatePackage("language-text");
      await textGrammarPackage.resourceLoadPromise;
      const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
      const until = async (predicate) => {
        const deadline = performance.now() + 10000;
        while (!predicate()) {
          if (performance.now() > deadline) throw new Error("Completion readiness timed out");
          await tick();
        }
      };
      const median = (values) =>
        values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
      lumine.config.set("autocomplete.enableAutoActivation", false);
      lumine.config.set("autocomplete.enableAutoConfirmSingleSuggestion", false);
      const workspace = lumine.workspace.getElement();
      workspace.style.width = "1000px";
      workspace.style.height = "800px";
      globalThis.attachToDOM(workspace);
      const editor = await lumine.workspace.open();
      const element = lumine.views.getView(editor);
      element.focus();
      const stress = process.env.COMPLETION_STRESS;
      if (stress) assert.ok(["single", "stream"].includes(stress));
      const pack = await lumine.packages.activatePackage(
        stress ? fs.realpathSync(process.env.COMPLETION_PACKAGE) : "autocomplete",
      );
      assert.equal(fs.realpathSync(pack.path), fs.realpathSync(process.env.COMPLETION_PACKAGE));
      const manager = pack.mainModule.autocompleteManager;
      await until(() => manager?.ready && manager.editor === editor);
      const nativeRank = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
      const nativeHighlight = t.mock.method(lumine.tools.fuzzyMatcher, "match");
      const results = [];
      const memory = stress && observeMemory(t);
      const runs = stress
        ? [8, 200, 1000, 10000].map((count) => ({
            id: `provider-${count}-changing`,
            count,
            changing: true,
            samples: count === 10000 ? 60 : 16,
          }))
        : [
            { id: "words-6000", words: true },
            { id: "provider-1000-fresh", count: 1000 },
            { id: "provider-10000-fresh", count: 10000 },
            { id: "provider-1000-changing", count: 1000, changing: true },
            { id: "provider-10000-changing", count: 10000, changing: true },
          ];
      for (const scenario of runs) {
        lumine.config.set("autocomplete.enableBuiltinProvider", Boolean(scenario.words));
        let generation = 0;
        const lease = scenario.words
          ? null
          : lumine.packages.serviceHub.provide("autocomplete.provider", "1.0.0", {
              scopeSelector: "*",
              inclusionPriority: 10,
              suggestionPriority: 10,
              filterSuggestions: true,
              getSuggestions({ publishSuggestions }) {
                const items = Array.from({ length: scenario.count }, (_, i) => ({
                  text: `candidate_word_${scenario.changing ? generation : 0}_${i}`,
                }));
                if (stress === "stream") {
                  // A different first label keeps the interim DOM from
                  // satisfying the final publication's readiness check.
                  publishSuggestions(items.slice(scenario.count / 2));
                  return tick().then(() => items);
                }
                return items;
              },
            });
        const times = [],
          frames = [],
          calls = [],
          memorySamples = [];
        try {
          for (let sample = -3; sample < (scenario.samples ?? 9); sample++) {
            generation++;
            manager.cancelSuggestions();
            editor.setText(
              scenario.words
                ? "banana bandana ban_ana bandaid band bNa\n".repeat(6000) + "bna"
                : "caw",
            );
            editor.moveToBottom();
            editor.moveToEndOfLine();
            await editor.whenGrammarSettled();
            element.component.updateSync();
            nativeRank.mock.resetCalls();
            nativeHighlight.mock.resetCalls();
            const expectedCount = scenario.words ? 5 : scenario.count;
            let itemSubscription,
              interim = false;
            const itemsReady = new Promise((resolve) => {
              itemSubscription = manager.suggestionList.onDidChangeItems((items) => {
                if (items?.length === expectedCount / 2) interim = true;
                if (items?.length === expectedCount) resolve();
              });
            });
            let observer, checkReady, timeout;
            const domReady = new Promise((resolve, reject) => {
              checkReady = () => {
                const first = element.querySelector(".autocomplete li .word");
                if (
                  manager.suggestionList.items?.length === expectedCount &&
                  first?.textContent === manager.suggestionList.items[0].text &&
                  first.querySelector(".character-match")
                )
                  resolve();
              };
              observer = new MutationObserver(checkReady);
              observer.observe(element, { subtree: true, childList: true });
              timeout = setTimeout(() => reject(new Error("Popup DOM readiness timed out")), 10000);
            });
            const begin = memory && memory.sample();
            const start = performance.now();
            try {
              lumine.commands.dispatch(element, "autocomplete:activate");
              await Promise.race([itemsReady, domReady]);
              element.component.updateSync();
              checkReady();
              await domReady;
            } finally {
              itemSubscription.dispose();
              observer.disconnect();
              clearTimeout(timeout);
            }
            const complete = performance.now() - start;
            const dom = memory && memory.sample();
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            const presented = performance.now() - start;
            if (memory) memorySamples.push({ sample, begin, dom, end: memory.sample() });
            if (stress === "stream") assert.ok(interim, "expected an interim response");
            if (sample >= 0) {
              times.push(complete);
              frames.push(presented);
              calls.push({
                rank: nativeRank.mock.callCount(),
                highlight: nativeHighlight.mock.callCount(),
              });
            }
            assert.ok(editor.getText().endsWith(scenario.words ? "bna" : "caw"));
          }
        } finally {
          lease?.dispose();
          manager.cancelSuggestions();
        }
        results.push({
          id: scenario.id,
          complete: { median: median(times), samples: times },
          twoFrames: { median: median(frames), samples: frames },
          nativeCalls: calls,
          ...(memory && { memorySamples }),
        });
      }
      if (memory) await memory.finish();
      editor.destroy();
      fs.writeFileSync(
        process.env.COMPLETION_OUTPUT,
        JSON.stringify(
          {
            runtime: process.versions,
            samples: stress ? runs.map((run) => run.samples) : 9,
            ...(memory && { stress, gc: memory.gc }),
            warmups: 3,
            driverHash: crypto
              .createHash("sha256")
              .update(fs.readFileSync(__filename))
              .digest("hex"),
            results,
          },
          null,
          2,
        ),
      );
    },
  );
});
