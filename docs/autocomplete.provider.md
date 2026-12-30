# autocomplete.provider

A source of completion suggestions for the autocomplete popup: which scopes it applies to, and a `getSuggestions` function returning the candidates at a buffer position.

|             |                                                                     |
| ----------- | ------------------------------------------------------------------- |
| Version     | `1.0.0`                                                             |
| Provided by | `provideAutocomplete()` returning one provider, or an array of them |
| Consumed by | `consumeAutocomplete(provider)`                                     |
| Owner       | `autocomplete`                                                      |

To turn a language server into a completion source, register an adapter with `ide` instead of implementing this service directly — `ide` already provides `autocomplete.provider` on every adapter's behalf.

## Contract

The following TypeScript-style block describes the service in full.

```ts
import { Point, Range, ScopeDescriptor, TextEditor } from "lumine";

/**
 * A {@link Range} or any object that can be accepted by {@link
 * Range.prototype.fromObject}.
 */
type RangeCompatible =
  | Range
  | [Point, Point]
  | [[number, number], [number, number]]
  | [{ row: number; column: number }, { row: number; column: number }];

/**
 * Describes a range of a buffer and the text to insert into it. This is one
 * possible insertion strategy among several for a suggestion.
 *
 * Like a Language Server Protocol `Range`, but with an editor {@link Range}.
 *
 * Language-server tooling names the same field `oldRange` rather than `range`.
 * Both are accepted.
 */
type TextEdit = {
  newText: string;
} & ({ range: RangeCompatible } | { oldRange: RangeCompatible });

/**
 * Known types of suggestions; these have predefined styles when rendered.
 * The list covers the whole Language Server Protocol `CompletionItemKind`
 * vocabulary, spelled in kebab-case, plus the grammar-flavoured types that
 * predate it.
 */
type SuggestionType =
  // Language Server Protocol kinds.
  | "text"
  | "method"
  | "function"
  | "constructor"
  | "field"
  | "variable"
  | "class"
  | "interface"
  | "module"
  | "property"
  | "unit"
  | "value"
  | "enum"
  | "keyword"
  | "snippet"
  | "color"
  | "file"
  | "reference"
  | "folder"
  | "enum-member"
  | "constant"
  | "struct"
  | "event"
  | "operator"
  | "type-parameter"
  // Types older than the protocol, still emitted by grammar-based providers.
  | "attribute"
  | "builtin"
  | "import"
  | "mixin"
  | "package"
  | "pseudo-selector"
  | "require"
  | "selector"
  | "tag"
  | "type";

/**
 * A single suggestion as returned by `getSuggestions` or
 * `getSuggestionDetailsOnSelect`.
 */
type Suggestion = {
  /** Stable identity within this provider's request. Optional. Reuse it for the same item in cumulative updates. */
  id?: string | number;

  /**
   * Set on an individual result when its insertion is final and resolving
   * details can only change its presentation. Autocomplete can show the
   * list before documentation arrives and cancel the lookup on confirmation
   * to insert immediately. Leave unset if resolution
   * can change text, ranges, snippets, imports or post-insertion actions.
   */
  detailsAreInformational?: boolean;

  // A suggestion can be inserted one of several ways: as plain text, as a
  // snippet, or as a `TextEdit`. One of these three properties is therefore
  // required; the others are optional.
  //
  // Of these three, later properties win out over earlier ones. For example,
  // `textEdit` will be preferred over both `snippet` and `text` if it is
  // present.

  /**
   * The text to be inserted. Will be used if `snippet` is absent.
   */
  text?: string;

  /**
   * A snippet to insert upon suggestion selection.
   */
  snippet?: string;

  /**
   * Text edit to make when the item is chosen. Use this when you want to be
   * specific about which range of the buffer is replaced. When present, this
   * will be used as the insertion strategy instead of the default behavior.
   *
   * If a suggestion needs to make several edits upon insertion, the rest can
   * be specified via `additionalTextEdits`.
   *
   */
  textEdit?: TextEdit;

  /**
   * The text to show in the menu for this suggestion. Optional; falls back to
   * `snippet`, then `text`, then the replacement text of a standalone
   * `textEdit`. A standalone deletion can supply the name of the action.
   */
  displayText?: string;

  /**
   * A dimmed detail rendered immediately after the displayed text, in the
   * same cell — typically a signature such as `(a: number): string`. Always
   * treated as plain text.
   */
  displayTextDetail?: string;

  /**
   * A list of `Range`s to replace when inserting the text. Each `Range`present
   * in this list will result in one insertion of the suggestion's textor
   * snippet.
   *
   * Can insert the autocompletion's text/snippet into one specific range or
   * multiple. Use this when you know the exact range of the current buffer
   * that should be replaced with the given text.
   *
   * Has no effect if `textEdit` is specified.
   */
  ranges?: Range[];

  /**
   * Text before the cursor that should be replaced as part of the insertion of
   * this suggestion. Optional; if omitted, the prefix before the cursor will
   * be used. Has no effect if `textEdit` or `ranges` is specified.
   */
  replacementPrefix?: string;

  /**
   * What the typed prefix is scored against, when that is not the text the
   * user reads. Falls back to `displayText`, then `text`, then `snippet`.
   *
   * Only consulted when the provider sets `filterSuggestions`.
   */
  filterText?: string;

  /**
   * The provider's own relevance ordering, compared as an opaque string —
   * the Language Server Protocol field of the same name. It breaks ties
   * between suggestions that answer the typed prefix equally well; it
   * never outranks the prefix itself.
   */
  sortText?: string;

  /**
   * Nominates this suggestion as the one to start on rather than the first
   * in the list. It remains the *default* selection, so confirming it with
   * a key bound to confirm-if-non-default still passes the key through.
   *
   * The first preselected suggestion wins if several are marked.
   */
  preselect?: boolean;

  /**
   * How inserted text should be indented, following LSP `InsertTextMode`:
   * `1` inserts it exactly as written, `2` re-indents it to match the line
   * it lands on.
   *
   * Only meaningful for an insertion spanning several lines. A snippet is
   * re-indented by default, so pass `1` to keep a body the provider has
   * already laid out; plain text is left alone by default, so pass `2` to
   * have it adjusted.
   */
  insertTextMode?: 1 | 2;

  /**
   * A "type" for this suggestion. Used to classify suggestions and distinguish
   * them visually. The types of {@link SuggestionType} are preferred (and have
   * predefined styles), but you can use an arbitrary string if none of those
   * types suffice.
   */
  type?: SuggestionType | string;

  /**
   * Text edits to make when the item is chosen — in addition to the main item.
   *
   * These are typically optional edits, such as an automatic `import`
   * statement that's inserted when a suggestion warrants it.
   *
   * When present, these edits are made in all code paths, regardless of the
   * original insertion strategy.
   *
   */
  additionalTextEdits?: TextEdit[];

  /**
   * A label to display before the suggestion. This can indicate useful
   * information like a method return type. Both text and HTML variants are
   * supported; `leftLabelHTML` takes precedence over `leftLabel` when both are
   * present.
   */
  leftLabel?: string;
  leftLabelHTML?: string;

  /**
   * A label to display after the suggestion. This can indicate useful
   * information like a type annotation. Both text and HTML variants are
   * supported; `rightLabelHTML` takes precedence over `rightLabel` when both
   * are present.
   */
  rightLabel?: string;
  rightLabelHTML?: string;

  /**
   * Class name to add to the suggestion's row in the HTML. Allows for further
   * styling customization, if needed.
   */
  className?: string;

  /**
   * An override to allow you to specify your own icon. Should follow Octicon
   * conventions; e.g., `"<i class="icon-move-right"></i>"`. Optional.
   */
  iconHTML?: string;

  /**
   * A docstring summary or short description of the suggestion. When
   * specified, it will be displayed at the bottom of the suggestions list.
   * Optional.
   */
  description?: string;

  /**
   * The same summary written in Markdown. Takes precedence over
   * `description` when both are present: it is rendered and sanitized, and
   * formulas in `$...$`, `$$...$$` and fenced `math` blocks render as SVG
   * for the visible selection. Other fences use syntax highlighting.
   */
  descriptionMarkdown?: string;

  /**
   * Optionally renders a Markdown code fence containing a descriptive
   * signature rather than valid source. Return a fresh element with no
   * resources needing disposal, or null for the normal grammar renderer.
   * Failed callbacks fall back too; stale results after selection changes
   * or dismissal are discarded.
   */
  descriptionCodeBlockRenderer?(block: {
    text: string;
    language: string | undefined;
    scopeName: string;
  }): HTMLElement | null | Promise<HTMLElement | null>;

  /**
   * A url to the documentation or more information about this suggestion. When
   * specified, a `More…` link will be displayed in the description area.
   */
  descriptionMoreURL?: string;

  /**
   * A list of indices where the characters in the prefix appear in this
   * suggestion's text.
   * @type {Object}
   */
  characterMatchIndices?: number[];

  /**
   * Single characters that accept this suggestion when typed while it is
   * highlighted. The character is inserted after the suggestion, so typing
   * `(` on a highlighted `console` yields `console(`.
   *
   * Honoured only when the `autocomplete.commitCharacters` setting is on,
   * which it is not by default. For a snippet suggestion the character
   * lands wherever the expansion left the cursor, which is its first tab
   * stop rather than the end of the inserted text.
   */
  commitCharacters?: string[];
} & ({ text: string } | { snippet: string } | { textEdit: TextEdit });

/**
 * The provider object that you should make available to `autocomplete`.
 * This should be the return value of whatever method you specified in your
 * `providedServices` metadata.
 */
type ServiceProvider = {
  /**
   * Scope selector for which this provider should be active. Multiple values
   * can be given separated by commas. Required: a provider without one is
   * rejected at registration.
   */
  scopeSelector: string;
  /**
   * Explicit `false` excludes this provider from the request before scope
   * matching and ranking. May be a getter; read again on each request so a
   * runtime provider can become available when its connection is ready.
   */
  enabled?: boolean;
  /**
   * Scope selector for which this provider should be inactive, even if the
   * scope otherwise matches `scopeSelector`. Multiple values can be given
   * separated by commas. Optional.
   */
  disableForScopeSelector?: string;

  /**
   * Whether this provider survives another provider's `excludeLowerPriority`.
   * Higher numbers beat lower numbers. It has no effect on ordering — that is
   * `suggestionPriority` alone. Defaults to 0, at which any provider setting
   * `excludeLowerPriority` drops yours from the list entirely, so declare one.
   */
  inclusionPriority: number;

  /**
   * When `true`, this provider excludes options from providers with a lower
   * priority from even appearing in the menu.
   */
  excludeLowerPriority: boolean;

  /**
   * Where this provider's suggestions sit in the list, relative to every other
   * provider answering the same request. Higher numbers come first. This is
   * the only thing that decides the position of your block — see "Ranking"
   * below, and pick the value from the ladder there rather than inventing one.
   * Defaults to 1, which is below every general-purpose provider.
   */
  suggestionPriority: number;

  /**
   * When `true`, `autocomplete` expects to receive many suggestions and
   * will filter the list based on what's already been typed in the token. When
   * `false`, you assert that whatever you deliver to `autocomplete` has
   * already been filtered.
   */
  filterSuggestions: boolean;

  /**
   * Single characters that should open the suggestion list when typed, even
   * where autocomplete would otherwise leave it closed — most importantly when
   * the user has turned off suggestions on keystroke. Optional.
   *
   * Read on every keystroke rather than held onto, so a provider whose set
   * grows or shrinks at runtime — a language server that has just finished
   * starting, say — can expose it as a getter.
   */
  triggerCharacters?: Set<string>;

  /**
   * Optional synchronous preview for an open list of plain words while
   * Autocomplete waits for the current syntax scope. Requires filterSuggestions.
   * Use only a verified local result. Return null if the context has changed,
   * the prefix is ambiguous or the original list cannot be refined safely.
   * `previous` is the provider's selected source, possibly from an earlier
   * preview. The prefix uses its original word boundary until syntax settles.
   *
   * Return at most 256 display candidates. Autocomplete ranks these words
   * without invoking detail or insertion callbacks. Confirmation waits for
   * a unique matching item from getSuggestions for which owns returns true.
   */
  getSuggestionPreview?(meta: {
    editor: TextEditor;
    bufferPosition: Point;
    prefix: string;
    previous: Suggestion;
  }): { items: Suggestion[]; owns: (source: Suggestion) => boolean } | null;

  /**
   * Retrieves suggestions for a given editor at a given point. Can consult
   * other metadata. Can go async.
   */
  getSuggestions(meta: {
    /** The current text editor. */
    editor: TextEditor;
    /** The position of the cursor. */
    bufferPosition: Point;
    /**
     * The scope descriptor at the given buffer position.
     */
    scopeDescriptor: ScopeDescriptor;
    /**
     * The prefix that the user has typed before the cursor. Typically
     * represents all word-like characters between the cursor and the last
     * non-word character.
     */
    prefix: string;
    /**
     * While the request is pending, aborted when a newer request replaces it, a suggestion is confirmed, the popup is cancelled,
     * the editor changes, or autocomplete is disposed. Providers may pass it
     * to cancellable work. An obsolete result is never ranked or displayed.
     * After providers and popup publication finish, cancellation ownership
     * ends. Later actions must not rely on this signal being aborted.
     */
    signal: AbortSignal;
    /**
     * Replaces this provider's current results during a pending request.
     * Pass the whole list published so far. Leave the returned promise
     * pending while additional results are expected. A final array replaces
     * the last update. Returning null or undefined keeps it.
     */
    publishSuggestions(suggestions: Suggestion[]): void;
    /**
     * While refreshing an incomplete result, update an open list of plain
     * words as the prefix grows or shrinks. After Backspace the preview uses
     * only the visible candidates until fresh results restore further matches.
     * The predicate must identify suggestions
     * from the same source in both the previous list and its replacement.
     * This optional preview requires filterSuggestions. It never authorizes
     * an edit. Confirmation waits for a unique matching word in the next
     * publication and uses its current details. Always return fresh results.
     */
    refineSuggestions?(owns: (suggestion: Suggestion) => boolean): void;
    /**
     * Whether the user activated this menu manually or had it appear
     * automatically while typing.
     */
    activatedManually: boolean;
    /**
     * Why suggestions are being asked for, numbered as LSP's
     * `CompletionTriggerKind`: `1` when the list was invoked — typed into,
     * or asked for by hand — and `2` when one of this provider's
     * `triggerCharacters` was typed.
     *
     * `3`, a re-request of a list the provider itself marked incomplete, is
     * never raised here: only the provider knows a list was incomplete, so it
     * is the side that reports that kind onwards.
     */
    triggerKind: 1 | 2;
    /**
     * The character that fired the trigger when `triggerKind` is `2`, and
     * `null` otherwise. Saves re-reading the buffer to work out which one it
     * was.
     */
    triggerCharacter: string | null;
  }): Suggestion[] | null | undefined | Promise<Suggestion[] | null | undefined>;

  /**
   * Fills in further details on this suggestion when it is highlighted in the
   * menu. Optional.
   *
   * A language server can use this method to send `completionItem/resolve` and
   * return an updated suggestion with the new data.
   */
  getSuggestionDetailsOnSelect?(
    suggestion: Suggestion,
    context: { signal: AbortSignal },
  ): Partial<Suggestion> | null | Promise<Partial<Suggestion> | null>;

  /**
   * Invoked after a chosen suggestion successfully changes the editor. Optional.
   */
  onDidInsertSuggestion?(meta: {
    /** The current text editor. */
    editor: TextEditor;
    /** The position of the cursor when the suggestion was chosen. */
    triggerPosition: Point;
    /** The normalized suggestion that was chosen, including resolved detail. */
    suggestion: Suggestion;
  }): void;

  /**
   * Called when your provider needs to be cleaned up. Optional.
   */
  dispose?(): void;
};
```

## Registration

In your `package.json`, add:

```json
"providedServices": {
  "autocomplete.provider": {
    "versions": {
      "1.0.0": "provideAutocomplete"
    }
  }
}
```

Name the method `provideAutocomplete`: the convention across the workspace is `provide`/`consume` plus the PascalCased service name, with a trailing `provider` segment dropped.

Then, in your main package export, define a method of the same name:

```js
module.exports = {
  activate() {
    // existing activation code
  }

  provideAutocomplete() {
    // Return a value that conforms to the `ServiceProvider` interface
    // described above…
    return new Provider()

    // …or return multiple such providers as an array.
    return [new Provider(), new OtherProvider()]
  }
}
```

## Minimal example

```js
module.exports = {
  provideAutocomplete() {
    return {
      scopeSelector: ".source.js",
      getSuggestions({ prefix }) {
        if (prefix.length < 2) return [];
        return MY_KEYWORDS.filter((word) => word.startsWith(prefix)).map((word) => ({
          text: word,
          type: "keyword",
          description: `the ${word} keyword`,
        }));
      },
    };
  },
};
```

## Ranking

Providers are selected once for each request, including `excludeLowerPriority`, before any results are shown. Ready providers can populate the popup while others are pending; each update merges their blocks in the same priority order. An explicit user selection survives later updates, including deduplication and the visible item limit. Resolving a suggestion does not modify the provider's result array. Manual single-result auto-confirmation is considered only after all providers finish and only if the user has not selected an entry from the partial list.

**Each provider's suggestions are a block, and `suggestionPriority` alone decides where that block sits.** Providers are sorted by `suggestionPriority` descending — `scopeSelector` specificity breaks a tie, and nothing else enters into it — and each provider's results are then concatenated in that order. Scoring happens strictly _inside_ a block: a provider that sets `filterSuggestions` has its own items ranked by how well they match what was typed, but that ranking never crosses a block boundary. So an exact match from a low-priority provider still sits below a loose one from a high-priority provider, and a provider that leaves `suggestionPriority` unset takes the default of 1 and lands beneath every general-purpose provider in the ecosystem — including in the language it is the expert on.

Completion filtering uses the same JavaScript scoring kernel as buffer-word completion. Whole-word matches take priority over literal prefixes, case-insensitive prefixes and other subsequences, in that order; `sortText`, match score and original order break ties within a tier. This deliberately replaces the previous general-purpose path matcher, so some subsequence ordering and highlight paths differ. Queries longer than 256 UTF-16 units yield no filtered matches.

Autocomplete owns cached match results, including lazy UTF-16 highlight indices. It copies a provider's suggestions for the request and leaves provider-owned objects unchanged. A cumulative update can reuse an unchanged object or give a new object the same `id` to update an existing row. Detail resolution receives the original provider object and a cancellation signal for that selection. `filterText` controls ranking while highlights address the displayed label, including rendered snippet text. Explicit `characterMatchIndices` must address that label for the current request.

One provider's failure leaves healthy providers' suggestions available. If a provider already published a valid partial list, that list remains available. Disposing its registration cancels its ongoing work and retires its suggestions. Deduplication keeps items with distinct edits or provider actions and can still hide an equivalent fallback word.

Pick the value from this ladder, by what the provider _knows_ rather than by how much you want to see it:

| value | tier            | the claim                                                                                               | examples                                                                              |
| ----- | --------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 100   | special case    | answers a different question entirely, and only in a situation nothing else speaks to                   | `spell-check`, which offers corrections only for a word already flagged as misspelled |
| 5     | live runtime    | inspected an actual running process, so it knows what really exists rather than what the source implies | `jupyter-repl`, completing against the live kernel namespace                          |
| 4     | domain expert   | authoritative for one language or domain, from knowledge specific to it                                 | `autocomplete-lumine`, `autocomplete-sofistik`, `color-inline`                        |
| 3     | trigger-gated   | crosses languages, but answers only when a specific syntactic trigger matched                           | `fuzzy-files`, which fires only once a path prefix is on the line                     |
| 2     | general purpose | broadly useful, always on, no single domain                                                             | `ide` (language servers), `snippets`                                                  |
| 0     | fallback        | no knowledge of the language at all                                                                     | the built-in provider, completing words already in the buffer                         |

Two rules keep the ladder honest. **A tier above 2 has to be earned by narrowness, not by ambition** — every provider at 3 or above returns nothing at all in the situations it does not own, so it costs the tiers below it nothing; a provider that answers most requests belongs at 2 however good its answers are. And **being outranked is not being hidden**: a lower block still appears, just further down, so reach for `excludeLowerPriority` only when the other suggestions would be actively wrong.

## Behavior

`autocomplete` guesses at the “prefix” — that is, the range of characters before the cursor that might be part of whatever suggestion you will insert.

Acceptance uses the buffer revision captured for the selected item. Explicit text edits target the primary cursor. A compatible single-line plain text edit can also apply at another cursor if the corresponding range contains identical text and does not overlap other edits. Additional edits run once at their original locations. The editor validates the full plan before one atomic change. Additional zero-width insertions can share a boundary with a replacement, and overlapping edits decline the entire plan.

For some languages, you may need to override this by specifying a `replacementPrefix` value for each suggestion:

```js
let provider = {
  scopeSelector: ".source.js",
  getSuggestions({ editor, bufferPosition }) {
    let prefix = this.getPrefix(editor, bufferPosition);
  },

  getPrefix(editor, bufferPosition) {
    // Whatever your prefix regex might be.
    let regex = /[\w0-9_-]+$/;

    // Get the text for the line up to the triggered buffer position.
    let line = (line = editor.getTextInRange([[bufferPosition.row, 0], bufferPosition]));

    // Match the regex to the line, and return the match (if any).
    return line.match(regex)?.[0] ?? "";
  },
};
```

## Teardown

`consumeAutocomplete` returns a disposable aggregate that unregisters the supplied providers when the service connection is removed. A provider's optional `dispose()` releases its subscriptions, workers and caches; calling it also removes its registration. The autocomplete manager disposes registered providers during its own teardown, so a provider must tolerate disposal and later registration while its owning package remains active. Keep resources shared with the package's other features under that package's lifecycle.

## Versioning

`1.0.0` provided, `^1.0.0` consumed. A change that breaks this shape gets a new service name rather than a new major version, and both sides move in the same release.
