"use strict";

// Run against a fresh dev window opened by Lumine's script/drive.js.
// lem perf --node autocomplete/benchmark/typing.js --home <home> --port <port>
// Run --geometry separately. Its layout reads affect the measured intervals.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { parseArgs } = require("node:util");

const suffix = "abcdefgh".repeat(3);
const scopes = { js: "source.js", py: "source.python", ipy: "source.python.ipy" };
const modes = ["closed", "short", "large", "delayed"];

function fixture(ext, rows, bufferWords) {
  const blocks = Array.from({ length: rows / 4 }, (_, i) =>
    ext === "js"
      ? `function compute${i}(x) {\n  const scale = Math.abs(x * 2);\n  return scale / ${i + 1};\n}`
      : `def compute_${i}(x):\n    scale = abs(x * 2)\n    return scale / ${i + 1}\n`,
  );
  if (bufferWords) {
    // Leave the measured line intact and put a real buffer word next to it.
    const previous = rows / 8 - 1;
    blocks[previous] = blocks[previous].replace(/compute_?\d+/, "scale" + suffix + "Option0");
  }
  return blocks.join("\n");
}

// Serialized into the isolated renderer. Keep setup and geometry checks
// outside the timed interval, and leave the production scheduler in charge.
async function install(home, file, scope, rows, typed, geometry, immediate) {
  const check = (ok, reason) => {
    if (!ok) throw new Error(reason);
  };
  check(
    process.env.LUMINE_HOME === home && process.env.LUMINE_DISABLE_WINDOW_STATE_PERSISTENCE === "1",
    "Expected an isolated drive window",
  );
  const open = lumine.workspace.getTextEditors();
  check(
    !window.completionProbe &&
      open.every((e) => !e.getPath() && e.isEmpty() && e.getFileState() === "unmodified"),
    "Expected an empty workspace",
  );
  const pkg = lumine.packages.getActivePackage("autocomplete");
  check(
    pkg && lumine.config.get("autocomplete.suggestionListFollows") === "Word",
    "Enable Autocomplete with the word anchor",
  );
  check(
    lumine.config.get("autocomplete.enableAutoActivation") &&
      !lumine.config.get("autocomplete.backspaceTriggersAutocomplete") &&
      lumine.config.get("autocomplete.autoActivationDelay") === 0,
    "Use the default activation settings",
  );
  const api = pkg.mainModule.provideAutocompleteSuggestionList();
  const list = pkg.mainModule.autocompleteManager.suggestionList;
  const editor = await lumine.workspace.open(file, { opener: "text-editor", pending: false });
  const el = editor.getElement(),
    view = el.component;
  const frame = () => new Promise(requestAnimationFrame);
  const now = () => performance.now();
  const until = async (fn, reason) => {
    const deadline = now() + 5000;
    while (!fn()) {
      check(now() < deadline, reason);
      await frame();
    }
  };
  const focused = () =>
    document.hasFocus() &&
    document.visibilityState === "visible" &&
    document.activeElement === view.getHiddenInput() &&
    lumine.workspace.getActiveTextEditor() === editor;
  let mode,
    calls = 0,
    stop = () => {},
    registration,
    finish,
    opening,
    initial,
    row,
    column;
  const active = () => mode !== "closed";
  const session = {};
  const option = (i) => "scale" + typed + "Option" + i;
  const makeItems = (prefix) =>
    Array.from({ length: mode === "large" ? 200 : 12 }, (_, i) => ({
      text: mode === "short" ? prefix + "Option" + i : option(i),
      type: "variable",
      replacementPrefix: prefix,
      preselect: mode === "delayed" && i === 1,
      _lspSession: mode === "delayed" ? session : undefined,
    }));
  function configure(next) {
    registration?.dispose();
    mode = next;
    const provider = {
      scopeSelector: "*",
      inclusionPriority: 100000,
      excludeLowerPriority: true,
      filterSuggestions: mode === "delayed",
      getSuggestions(options) {
        calls++;
        if (!active()) return [];
        if (mode === "buffer")
          return pkg.mainModule.autocompleteManager.providerManager.defaultProvider.getSuggestions(
            options,
          );
        const { prefix, signal, refineSuggestions, activatedManually } = options;
        if (mode !== "delayed" || activatedManually) return makeItems(prefix);
        // Model an incomplete word response with a 50 ms server round trip.
        refineSuggestions((item) => item._lspSession === session);
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve(makeItems(prefix)), 50);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve([]);
            },
            { once: true },
          );
        });
      },
    };
    if (mode === "delayed")
      provider.getSuggestionDetailsOnSelect = (item) => ({
        ...item,
        description: "Selected symbol",
      });
    registration = pkg.mainModule.consumeAutocomplete(provider);
  }
  async function prepare(next) {
    stop();
    api.cancel(editor);
    configure(next);
    check(editor.getText() === initial, "Text left over from previous pair");
    editor.setCursorBufferPosition([row, column]);
    editor.scrollToCursorPosition({ mode: "center" });
    await frame();
    await frame();
    const start = now();
    if (active()) {
      await api.activate(editor);
      if (!immediate) await until(() => list.isActive() && popupReady(), "Popup did not open");
    }
    if (immediate) {
      const deadline = now() + 5000;
      let timestamp;
      do {
        timestamp = await frame();
        check(now() < deadline, "Popup did not open");
      } while (active() && !(list.isActive() && popupReady()));
      opening = { start, timestamp, ready: now() };
    } else {
      await frame();
      await frame();
    }
    check(focused(), "Lost focus before " + mode);
    check(list.isActive() === active(), "Unexpected popup state before " + mode);
    if (immediate) await begin(false);
  }
  function popupReady() {
    const popup = list._suggestionListElement;
    return (
      popup?.selectedLi?.isConnected &&
      !popup.element.hasAttribute("data-initializing") &&
      !popup.element.hasAttribute("data-render-pending")
    );
  }
  async function begin(deleting) {
    const manager = pkg.mainModule.autocompleteManager;
    const pendingAtStart = !!(manager.suggestionAbortController || manager.suggestionRequest);
    const startColumn = column + (deleting ? typed.length : 0);
    const original = editor.lineTextForBufferRow(row);
    const inputs = [],
      queue = [],
      layouts = [],
      frames = [],
      presented = [],
      boxes = [];
    const popup = list._suggestionListElement;
    const overlay = popup?.element.closest("lumine-overlay");
    const selected = popup?.selectedLi;
    const expectedChoice = mode === "delayed" ? 1 : 0;
    let raf,
      missing = 0,
      lostFocus = 0,
      blanks = 0,
      jumps = 0,
      layoutUpdates = 0,
      popupUpdates = 0,
      wrongChoice = 0;
    const keydown = (e) => {
      if (!e.isTrusted || (deleting ? e.key !== "Backspace" : !/^[a-h]$/.test(e.key))) return;
      inputs.push(now());
      queue.push(inputs.at(-1) - e.timeStamp);
      if (el.classList.contains("autocomplete-active") !== active()) blanks++;
    };
    const layout = el.onDidLayoutVisibleLines(() => {
      const pos = editor.getCursorBufferPosition();
      const n = deleting ? startColumn - pos.column : pos.column - startColumn;
      if (pos.row !== row || n <= layouts.length || n > inputs.length) return;
      const expected =
        original.slice(0, column) +
        typed.slice(0, deleting ? typed.length - n : n) +
        original.slice(startColumn);
      const screenRow = editor.getCursorScreenPosition().row;
      if (
        editor.lineTextForBufferRow(row) !== expected ||
        screenRow < view.getFirstVisibleRow() ||
        screenRow > view.getLastVisibleRow() ||
        view.lineComponentForRow(screenRow)?.element.textContent !==
          editor.screenLineForScreenRow(screenRow).lineText
      )
        return;
      const time = now();
      layoutUpdates++;
      while (layouts.length < n) layouts.push(time);
    });
    function sample(t) {
      frames.push(t);
      if (!focused()) lostFocus++;
      if (
        view.getFirstVisibleRow() < view.mountedTileStartRow ||
        view.getLastVisibleRow() >= view.mountedTileEndRow
      )
        missing++;
      if (active()) {
        if (!popupReady() || !overlay?.isConnected) blanks++;
        else {
          const word = popup.selectedLi.querySelector(".word");
          const prefix = word?.querySelector(".character-match")?.textContent ?? "";
          const n = deleting ? 5 + typed.length - prefix.length : prefix.length - 5;
          if (
            n > presented.length &&
            n <= inputs.length &&
            word?.textContent ===
              (mode === "short" ? prefix + "Option0" : option(expectedChoice)) &&
            prefix === "scale" + typed.slice(0, deleting ? typed.length - n : n)
          ) {
            const at = now();
            popupUpdates++;
            while (presented.length < n) presented.push(at);
          }
          if (geometry) {
            const rect = popup.element.getBoundingClientRect();
            const anchor = view
              .lineComponentForRow(editor.getCursorScreenPosition().row)
              ?.element.getBoundingClientRect();
            const box = overlay.getBoundingClientRect(),
              above = overlay.dataset.overlayPosition === "above";
            const gap = above ? anchor?.top - box.bottom : box.top - anchor?.bottom;
            if (
              !overlay.checkVisibility({ visibilityProperty: true }) ||
              !rect.height ||
              !rect.width
            )
              blanks++;
            if (!(Math.abs(gap) <= 1)) jumps++;
            if (
              popup.selectedLi !== selected ||
              list.selectedIndex !== expectedChoice ||
              popup.ol.querySelectorAll("li.selected").length !== 1 ||
              el.getInputElement().getAttribute("aria-activedescendant") !== popup.selectedLi.id ||
              (mode === "delayed" && popup.descriptionContainer.style.display === "none")
            )
              wrongChoice++;
            boxes.push([
              rect.left,
              rect.top,
              rect.width,
              rect.height,
              popup.selectedLi.querySelector(".word-container").getBoundingClientRect().left,
            ]);
          }
        }
      } else if (list.isActive()) blanks++;
      raf = requestAnimationFrame(sample);
    }
    calls = 0;
    window.addEventListener("keydown", keydown, true);
    if (immediate && !deleting) sample(opening.timestamp);
    else raf = requestAnimationFrame(sample);
    stop = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", keydown, true);
      layout.dispose();
      stop = () => {};
    };
    finish = async () => {
      await editor.whenPendingTextInputSettled();
      check(inputs.length === typed.length, "Unexpected trusted key count: " + inputs.length);
      await until(() => layouts.length === typed.length, "Missing layout for final key");
      // The visible prefix can precede both syntax and provider results.
      // Wait independently for the current model before reversing input.
      if (active())
        await until(
          () =>
            presented.length === typed.length &&
            list.getSelectedItem()?.replacementPrefix === "scale" + (deleting ? "" : typed) &&
            !manager.suggestionAbortController &&
            !manager.suggestionRequest,
          "Missing final suggestion",
        );
      const settled = now() - inputs.at(-1);
      await frame();
      await frame();
      stop();
      check(focused() && !lostFocus && !missing, "Lost focus or editor rows");
      if (active())
        check(
          list.getSelectedItem()?.replacementPrefix === "scale" + (deleting ? "" : typed),
          "Stale completion",
        );
      const at = editor.getBuffer().characterIndexForPosition({ row, column });
      check(
        editor.getText() ===
          (deleting ? initial : initial.slice(0, at) + typed + initial.slice(at)),
        "Unexpected final text",
      );
      const gaps = [];
      const earlyGaps = [];
      let firstFrameOffsetMs;
      for (let i = 1; i < frames.length; i++)
        if (frames[i] >= inputs[0] && frames[i - 1] <= layouts.at(-1)) {
          firstFrameOffsetMs ??= frames[i - 1] - inputs[0];
          const gap = frames[i] - frames[i - 1];
          gaps.push(gap);
          if (immediate && frames[i - 1] < inputs[0] + 60) earlyGaps.push(gap);
        }
      return {
        op: deleting ? "backspace" : "typing",
        mode,
        calls,
        pendingAtStart,
        settled,
        layoutUpdates,
        popupUpdates,
        frames: frames.length,
        blanks,
        jumps,
        wrongChoice,
        spread: boxes.length
          ? boxes[0].map(
              (_, i) => Math.max(...boxes.map((v) => v[i])) - Math.min(...boxes.map((v) => v[i])),
            )
          : [],
        input: layouts.map((t, i) => t - inputs[i]),
        queue,
        popup: presented.map((t, i) => t - inputs[i]),
        ...(immediate && {
          earlyGaps,
          firstFrameOffsetMs,
          openingMs: deleting || !active() ? null : opening.ready - opening.start,
          readyToKeyMs: deleting ? null : inputs[0] - opening.ready,
        }),
        gaps,
      };
    };
    if (!immediate || deleting) await frame();
  }
  window.completionProbe = {
    prepare,
    begin,
    finish: () => finish(),
    close() {
      stop();
      api.cancel(editor);
      registration?.dispose();
      editor.destroy();
      delete window.completionProbe;
    },
  };
  el.focus();
  check(
    (await editor.whenGrammarSettled()) &&
      editor.getGrammar().scopeName === scope &&
      editor.getLineCount() === rows,
    "Unexpected grammar or row count",
  );
  initial = editor.getText();
  row = rows / 2 + 1;
  column = editor.lineTextForBufferRow(row).indexOf("scale") + 5;
  check(column >= 5, "Missing test word");
  await new Promise((resolve) => setTimeout(resolve, 700));
  check(focused(), "Window not focused");
  const idle = [];
  let last = await frame();
  for (let i = 0; i < 40; i++) {
    const t = await frame();
    idle.push(t - last);
    last = t;
  }
  return {
    scope,
    rows,
    geometry,
    cadence: idle.sort((a, b) => a - b)[19],
    electron: process.versions.electron,
    packages: lumine.packages.getActivePackages().length,
    theme: lumine.themes.getActiveThemeNames(),
    viewport: [el.getWidth(), el.getHeight()],
    wrap: editor.isSoftWrapped(),
    scale: devicePixelRatio,
    focused: focused(),
    dev: lumine.window.isDevMode(),
    worker: !!editor.getBuffer().getLanguageMode().asynchronousSyntax,
    location: pkg.path,
  };
}

async function play(client, deleting, interval, immediate) {
  const key = (type, o) => client.send("Input.dispatchKeyEvent", { type, ...o });
  const back = { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 };
  const pending = [...suffix].map(async (text, i) => {
    if (!immediate || i !== 0) await delay(i * interval);
    if (deleting) return key("rawKeyDown", { ...back, autoRepeat: i > 0 });
    const letter = {
      key: text,
      code: "Key" + text.toUpperCase(),
      windowsVirtualKeyCode: text.toUpperCase().charCodeAt(0),
    };
    return Promise.all([key("keyDown", { ...letter, text }), key("keyUp", letter)]);
  });
  try {
    await Promise.all(pending);
  } finally {
    if (deleting) await key("keyUp", back);
  }
}

// A long interval can straddle keydown or the end of the first 60 ms.
// Locate each estimated missing callback relative to the first key.
function countEarlyMisses(gaps, firstFrameOffsetMs, cadence) {
  if (!(cadence > 0) || !Number.isFinite(cadence)) throw Error("Invalid callback cadence");
  let start = firstFrameOffsetMs;
  let missed = 0;
  for (const gap of gaps) {
    const steps = Math.round(gap / cadence);
    for (let i = 1; i < steps; i++) {
      const expected = start + i * cadence;
      if (expected >= 0 && expected < 60) missed++;
    }
    start += gap;
  }
  return missed;
}

async function main() {
  const { values } = parseArgs({
    options: {
      home: { type: "string" },
      port: { type: "string" },
      order: { type: "string", default: "js,py,ipy" },
      rows: { type: "string", default: "12000" },
      intervals: { type: "string", default: "8,12,20" },
      modes: { type: "string", default: modes.join(",") },
      geometry: { type: "boolean", default: false },
      immediate: { type: "boolean", default: false },
    },
  });
  const port = Number(values.port),
    rows = Number(values.rows),
    order = values.order.split(","),
    intervals = values.intervals.split(",").map(Number),
    trials = values.modes.split(",");
  if (
    !values.home ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isInteger(rows) ||
    rows % 8 ||
    rows < 480 ||
    rows > 200000 ||
    order.some((ext) => !Object.hasOwn(scopes, ext)) ||
    trials.some((mode) => mode !== "buffer" && !modes.includes(mode)) ||
    intervals.some((i) => !Number.isInteger(i) || i < 1 || i > 1000)
  )
    throw Error("Check --home, --port, --rows, --order, --modes and --intervals");
  const home = path.resolve(values.home);
  const core = process.env.LUMINE_RESOURCE_PATH;
  if (!core) throw Error("Set LUMINE_RESOURCE_PATH to the Lumine checkout");
  const { connect } = require(path.join(core, "script", "drive"));
  const client = await connect({ port, requireLoadedPage: true });
  const call = (name, ...args) =>
    client.evaluate("window.completionProbe." + name + "(..." + JSON.stringify(args) + ")");
  const metrics = async () =>
    Object.fromEntries(
      (await client.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
    );
  try {
    await client.send("Performance.enable");
    for (const ext of order) {
      const file = path.join(home, "typing-" + randomUUID() + "." + ext);
      fs.writeFileSync(file, fixture(ext, rows, trials.includes("buffer")), { flag: "wx" });
      try {
        const meta = await client.evaluate(
          "(" +
            install +
            ")(..." +
            JSON.stringify([
              home,
              file,
              scopes[ext],
              rows,
              suffix,
              values.geometry,
              values.immediate,
            ]) +
            ")",
        );
        for (const interval of intervals)
          for (const mode of trials) {
            // In immediate mode the renderer arms the input observer in the
            // ready callback. Avoid two CDP round trips before the first key.
            const openingMetrics = values.immediate ? await metrics() : null;
            await call("prepare", mode);
            for (const deleting of [false, true]) {
              const immediate = values.immediate && !deleting;
              if (!immediate) await call("begin", deleting);
              const before = immediate ? openingMetrics : await metrics();
              const start = Date.now();
              await play(client, deleting, interval, immediate);
              const result = await call("finish");
              const end = Date.now();
              const after = await metrics();
              for (const k of [
                "LayoutCount",
                "RecalcStyleCount",
                "LayoutDuration",
                "RecalcStyleDuration",
                "ScriptDuration",
              ])
                result[k] = after[k] - before[k];
              result.missed = result.gaps.reduce(
                (sum, gap) => sum + Math.max(0, Math.round(gap / meta.cadence) - 1),
                0,
              );
              if (values.immediate)
                result.earlyMissed = countEarlyMisses(
                  result.earlyGaps,
                  result.firstFrameOffsetMs,
                  meta.cadence,
                );
              const { location, ...settings } = meta;
              if (
                fs.realpathSync.native(location) !==
                fs.realpathSync.native(path.join(home, "packages-dev", "autocomplete"))
              )
                throw Error("Expected the linked development package");
              console.log(JSON.stringify({ ...settings, start, end, interval, ...result }));
            }
          }
      } finally {
        try {
          await client.evaluate("window.completionProbe?.close()");
        } finally {
          fs.rmSync(file, { force: true });
        }
      }
    }
  } finally {
    client.close();
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { countEarlyMisses };
