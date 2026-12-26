const { typeText } = require("./editor-input");
function prepare(t) {
  t.mock.method(lumine.views, "readDocument", (fn) => fn());
  t.mock.method(lumine.views, "updateDocument", (fn) => fn());
  lumine.config.set("autocomplete.minimumWordLength", 1);
  lumine.config.set("autocomplete.suggestionListFollows", "Word");
  lumine.config.set("autocomplete.useCoreMovementCommands", true);
  lumine.config.set("autocomplete.includeCompletionsFromAllBuffers", false);
}

// Use a function spy so resetting the timer APIs also removes the spy.
// A method spy would restore the retired mock clearTimeout at test teardown.
function watchActivationTimers(t) {
  const clock = t.mock.timers;
  clock.enable({ apis: ["setTimeout"] });
  window.clearTimeout = t.mock.fn(window.clearTimeout);
  return clock;
}

function waitForAutocomplete(editor) {
  const editorView = lumine.views.getView(editor);

  return conditionPromise(() => {
    const overlay = editorView.querySelector(".autocomplete");
    return (
      overlay?.isConnected &&
      getComputedStyle(overlay).visibility === "visible" &&
      overlay.querySelectorAll("li").length > 0
    );
  });
}

function waitForAutocompleteToDisappear(editor) {
  const editorView = lumine.views.getView(editor);

  return conditionPromise(() => editorView.querySelectorAll(".autocomplete li").length === 0);
}

let triggerAutocompletion = (editor, moveCursor = true, char = "f") => {
  if (moveCursor) {
    editor.moveToBottom();
    editor.moveToBeginningOfLine();
  }
  typeText(editor, char);
};

async function waitForDeferredSuggestions(editorView, totalSuggestions) {
  await conditionPromise(() =>
    editorView.querySelector(
      ".autocomplete autocomplete-suggestion-list .suggestion-list-scroller",
    ),
  );

  const scroller = editorView.querySelector(
    ".autocomplete autocomplete-suggestion-list .suggestion-list-scroller",
  );
  scroller.scrollTo(0, 100);

  await conditionPromise(
    () => editorView.querySelectorAll(".autocomplete li").length === totalSuggestions,
  );
  scroller.scrollTo(0, 0);
}

let buildIMECompositionEvent = (event, { data, target } = {}) => {
  event = new CustomEvent(event, { bubbles: true });
  event.data = data;
  Object.defineProperty(event, "target", {
    get() {
      return target;
    },
  });
  return event;
};

let buildTextInputEvent = ({ data, target }) => {
  let event = new CustomEvent("textInput", { bubbles: true });
  event.data = data;
  Object.defineProperty(event, "target", {
    get() {
      return target;
    },
  });
  return event;
};

async function conditionPromise(condition) {
  const startTime = Date.now();

  while (true) {
    await timeoutPromise(100);

    if (await condition()) {
      return;
    }

    if (Date.now() - startTime > 5000) {
      throw new Error("Timed out waiting on condition");
    }
  }
}

function timeoutPromise(timeout) {
  return new Promise(function (resolve) {
    setTimeout(resolve, timeout);
  });
}

module.exports = {
  prepare,
  watchActivationTimers,
  conditionPromise,
  timeoutPromise,
  triggerAutocompletion,
  waitForAutocomplete,
  waitForAutocompleteToDisappear,
  buildIMECompositionEvent,
  buildTextInputEvent,
  waitForDeferredSuggestions,
};
