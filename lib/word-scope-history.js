const { source } = require("./change-text");

// Each step represents the entire document immediately before one insertion.
// Only its exact inverse can recover that state. Do not retain suggestions,
// request closures, or the change objects (which can own buffer snapshots).
const LIMIT = 32;

function available(mode) {
  return (
    !mode.error &&
    mode.syntaxConfigurationPending === false &&
    mode.syntaxAvailability?.available !== false
  );
}

module.exports = class WordScopeHistory {
  constructor({ mode, epoch, cursor, pathRevision }) {
    this.mode = mode;
    this.epoch = epoch;
    this.cursor = cursor;
    this.pathRevision = pathRevision;
    this.steps = [];
  }

  matches({ mode, epoch, cursor, pathRevision, revision, position }) {
    return (
      mode === this.mode &&
      epoch === this.epoch &&
      cursor === this.cursor &&
      pathRevision === this.pathRevision &&
      revision === this.revision &&
      position.isEqual(this.position)
    );
  }

  static record(history, context, scope) {
    const { editor, mode, revision, position } = context;
    if (
      !available(mode) ||
      context.epoch == null ||
      !mode.getSyntaxRequestEpoch ||
      editor.getCursorCount() !== 1 ||
      !Array.isArray(scope?.scopes) ||
      !Object.isFrozen(scope) ||
      !Object.isFrozen(scope.scopes)
    )
      return null;
    if (!history?.matches(context)) history = new WordScopeHistory(context);
    history.revision = revision;
    history.position = position;
    history.scope = scope;
    history.reversed = false;
    return history;
  }

  // Keep the steps even when a rapid edit cancelled an intermediate read.
  // A missing scope on that step simply requires a normal worker request.
  advance({ kind, changes, beforeRevision, afterRevision }) {
    if (
      beforeRevision !== this.revision ||
      afterRevision !== beforeRevision + 1 ||
      changes.length !== 1 ||
      !available(this.mode)
    )
      return false;
    const [edit] = changes;
    const { oldRange, newRange } = edit;
    if (!oldRange.end.isEqual(this.position) || !oldRange.start.isEqual(newRange.start))
      return false;
    const inserting = kind === "insert";
    const added = inserting ? newRange : oldRange;
    const empty = inserting ? oldRange : newRange;
    if (!empty.isEmpty() || !added.isSingleLine() || added.end.column !== added.start.column + 1)
      return false;
    const text = source(edit, inserting ? "newText" : "oldText");
    const character = typeof text === "string" ? text : text.slice(0, 1);
    if (!/^[a-zA-Z0-9_]$/.test(character)) return false;
    if (inserting) {
      if (this.steps.length === LIMIT) this.steps.shift();
      this.steps.push({ character, scope: this.scope });
      this.scope = null;
    } else {
      const step = this.steps.pop();
      if (kind !== "delete" || step?.character !== character) return false;
      this.scope = step.scope;
    }
    this.position = newRange.end;
    this.revision = afterRevision;
    this.reversed = !inserting;
    return true;
  }

  restoredScope(context) {
    if (this.reversed && this.scope && this.matches(context) && available(this.mode))
      return this.scope;
  }
};
