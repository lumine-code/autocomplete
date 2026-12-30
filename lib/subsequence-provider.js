const { CompositeDisposable } = require("lumine");
const { bufferWord, matchSuggestion, matchTextFor, queryFor } = require("./completion-matches");
const ProviderConfig = require("./provider-config");
const getAdditionalWordCharacters = require("./get-additional-word-characters");
const TYPE_LOOKUP_BUDGET_MS = 8;

module.exports = class SubsequenceProvider {
  constructor(options = {}) {
    this.defaults();

    this.subscriptions = new CompositeDisposable();
    this.watchedBuffers = new Map();

    if (options.lumineConfig) {
      this.lumineConfig = options.lumineConfig;
    }

    if (options.lumineTextEditors) {
      this.lumineTextEditors = options.lumineTextEditors;
    }

    this.providerConfig = new ProviderConfig({
      lumineConfig: this.lumineConfig,
    });

    // make this.X available where X is the autocomplete.X setting
    const settings = [
      "autocomplete.enableExtendedUnicodeSupport", // TODO
      "autocomplete.minimumWordLength",
      "autocomplete.includeCompletionsFromAllBuffers",
      "autocomplete.useLocalityBonus",
      "autocomplete.strictMatching",
    ];
    settings.forEach((property) => {
      this.subscriptions.add(
        this.lumineConfig.observe(property, (val) => {
          this[property.split(".")[1]] = val;
        }),
      );
    });

    // Watch every registered editor — pane items and the editors packages
    // register (notebook cells, panel inputs) alike — so their buffers can
    // serve as completion sources.
    this.subscriptions.add(
      this.lumineTextEditors.observe((e) => {
        this.watchBuffer(e);
      }),
      this.lumineTextEditors.onDidRemoveEditor((e) => {
        this.unwatchBuffer(e);
      }),
    );
  }

  inspect() {
    return `SubsequenceProvider {apiVersion: ${this.apiVersion}}`;
  }

  defaults() {
    this.lumineConfig = lumine.config;
    this.lumineTextEditors = lumine.textEditors;

    this.possibleWordCharacters = "/\\()\"':,.;<>~!@#$%^&*|+=[]{}`?_-…".split("");
    this.enableExtendedUnicodeSupport = false;
    this.maxSuggestions = 20;
    this.maxResultsPerBuffer = 20;
    this.maxSearchRowDelta = 3000;

    this.labels = ["workspace-center", "default", "subsequence-provider"];
    this.scopeSelector = "*";
    this.inclusionPriority = 0;
    this.suggestionPriority = 0;
  }

  dispose() {
    this.disposed = true;
    this.subscriptions.dispose();
    this.watchedBuffers.clear();
  }

  watchBuffer(editor) {
    if (this.disposed || editor.isDestroyed()) return;
    // Only document content participates in the source pool. Inputs and
    // viewers may host completion UI, but their text must not leak into other
    // editors' suggestions.
    const role = this.lumineTextEditors.roleFor(editor);
    if (role !== "document" && role !== "fragment") return;
    const buffer = editor.getBuffer();

    let source = this.watchedBuffers.get(buffer);
    if (!source) {
      source = {
        editors: new Set(),
        subscription: buffer.onDidDestroy(() => this.releaseSource(buffer, source)),
      };
      this.watchedBuffers.set(buffer, source);
      this.subscriptions.add(source.subscription);
    }
    source.editors.add(editor);
  }

  unwatchBuffer(editor) {
    const buffer = editor.getBuffer();
    const source = this.watchedBuffers.get(buffer);
    if (source?.editors.delete(editor) && !source.editors.size) this.releaseSource(buffer, source);
  }

  releaseSource(buffer, source) {
    if (this.watchedBuffers.get(buffer) !== source) return;
    this.watchedBuffers.delete(buffer);
    this.subscriptions.remove(source.subscription);
    source.subscription.dispose();
  }

  editorForBuffer(buffer, requester) {
    // The local search window belongs to the requesting cursor. Another
    // split of the same buffer can be thousands of lines away.
    if (buffer === requester.getBuffer()) return requester;
    return this.watchedBuffers.get(buffer)?.editors.values().next().value;
  }

  configSuggestionsToSubsequenceMatches(suggestions, prefix) {
    if (!suggestions || suggestions.length === 0) {
      return Promise.resolve([]);
    }

    const query = queryFor(this, prefix);
    const matches = [];
    for (const suggestion of suggestions) {
      const match = matchSuggestion(suggestion, prefix, query);
      if (match)
        matches.push({
          word: matchTextFor(suggestion),
          score: match.score,
          configSuggestion: suggestion,
        });
    }
    return Promise.resolve(matches.sort(compareMatches).slice(0, this.maxResultsPerBuffer));
  }

  clampedRange(maxDelta, cursorRow, maxRow) {
    const clampedMinRow = Math.max(0, cursorRow - maxDelta);
    const clampedMaxRow = Math.min(maxRow, cursorRow + maxDelta);
    const actualMinRowDelta = cursorRow - clampedMinRow;
    const actualMaxRowDelta = clampedMaxRow - cursorRow;

    return {
      start: {
        row: clampedMinRow - maxDelta + actualMaxRowDelta,
        column: 0,
      },
      end: {
        row: clampedMaxRow + maxDelta - actualMinRowDelta,
        column: 0,
      },
    };
  }

  async bufferToSubsequenceMatches(
    prefix,
    additionalWordCharacters,
    currentEditor,
    buffer,
    signal,
  ) {
    // Non-workspace editors (search fields, watch expressions) aren't tracked
    // in watchedBuffers; their own buffer is searched via the requesting editor.
    const source = this.watchedBuffers.get(buffer);
    const editor = this.editorForBuffer(buffer, currentEditor);
    if (!editor || signal?.aborted) return [];
    const grammar = editor.getGrammar?.();
    if (grammar === lumine.grammars.nullGrammar) return [];
    const revision = buffer.getTextRevision();
    const position = editor.getCursorBufferPosition();
    const searchRange = this.clampedRange(
      this.maxSearchRowDelta,
      position.row,
      buffer.getEndPosition().row,
    );
    // An unchanged remote search window with no matching subsequence cannot
    // gain a match as the query grows. Keep only the last miss per source.
    const remote = editor !== currentEditor;
    const miss = remote && source.miss;
    if (
      miss &&
      miss.revision === revision &&
      miss.grammar === grammar &&
      miss.additionalWordCharacters === additionalWordCharacters &&
      miss.start === searchRange.start.row &&
      miss.end === searchRange.end.row &&
      queryFor(this, prefix).isRefinementOf(miss.prefix)
    )
      return [];
    const controller = new AbortController();
    const grammarSubscription = editor.onDidChangeGrammar(() => controller.abort());
    try {
      const matches = await buffer.findWordCandidates(prefix, {
        extraWordCharacters: additionalWordCharacters,
        maxCount: this.maxResultsPerBuffer,
        range: searchRange,
        position: editor === currentEditor ? position : undefined,
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      });
      if (
        this.disposed ||
        signal?.aborted ||
        controller.signal.aborted ||
        this.watchedBuffers.get(buffer) !== source ||
        buffer.getTextRevision() !== revision
      )
        return [];
      // Only a completed, unfiltered search proves absence. Cancellation
      // also returns an empty array, and filtering discards exact words.
      if (remote && matches?.length === 0 && this.maxResultsPerBuffer > 0) {
        source.miss = {
          revision,
          grammar,
          additionalWordCharacters,
          start: searchRange.start.row,
          end: searchRange.end.row,
          prefix,
        };
      }
      return matches;
    } finally {
      grammarSubscription.dispose();
    }
  }

  /*
  Section: Suggesting Completions
  */

  getSuggestions({ editor, bufferPosition: _bufferPosition, prefix, scopeDescriptor, signal }) {
    if (editor.getGrammar?.() === lumine.grammars.nullGrammar) return;
    if (!prefix || this.disposed || editor.isDestroyed() || signal?.aborted) {
      return;
    }

    if (prefix.trim().length < this.minimumWordLength) {
      return;
    }

    // Get buffers to search for completions. Only a document editor is
    // self-contained; fragments (notebook cells, watch expressions), inputs
    // (search fields), and unregistered editors hold just a piece of what the
    // user works on, so they complete from all open sources as well.
    const currentEditorBuffer = editor.getBuffer();
    const searchAllBuffers =
      this.includeCompletionsFromAllBuffers ||
      this.lumineTextEditors.roleFor(editor) !== "document";
    // Keep source identities until all asynchronous candidates and their
    // types have arrived. Reopening the same buffer creates a new source.
    const sources = new Map();
    if (searchAllBuffers) {
      for (const [buffer, source] of this.watchedBuffers) {
        sources.set(buffer, {
          source,
          editor: this.editorForBuffer(buffer, editor),
          revision: buffer.getTextRevision(),
          mode: buffer.getLanguageMode(),
        });
      }
    }
    const buffers = [...sources.keys()];
    if (!sources.has(currentEditorBuffer)) buffers.push(currentEditorBuffer);
    const currentSource = (buffer) => {
      if (buffer === currentEditorBuffer) return true;
      const snapshot = sources.get(buffer);
      return (
        this.watchedBuffers.get(buffer) === snapshot.source &&
        snapshot.source.editors.has(snapshot.editor) &&
        buffer.getTextRevision() === snapshot.revision &&
        buffer.getLanguageMode() === snapshot.mode
      );
    };

    const additionalWordCharacters = getAdditionalWordCharacters(scopeDescriptor);

    const configSuggestions = this.providerConfig.getSuggestionsForScopeDescriptor(scopeDescriptor);

    const configMatches = this.configSuggestionsToSubsequenceMatches(configSuggestions, prefix);

    const types = new Map();
    const editorForMatch = (match) => this.editorForBuffer(match.buffer, editor);
    const displayedType = (source, match) =>
      this.providerConfig.scopeDescriptorToType(
        source.scopeDescriptorForBufferPosition(match.position),
      );

    const matchToSuggestion = (match) =>
      match.configSuggestion || bufferWord(match, types.get(match));

    const bufferResultsToSuggestions = async (matchesByBuffer) => {
      if (this.disposed || signal?.aborted || editor.isDestroyed()) return [];
      const relevantMatches = [];
      let matchedWords = new Set();
      let match;

      for (let k = 0; k < matchesByBuffer.length; k++) {
        // The findWordsWithSubsequence method will return `null`
        // if the async work was cancelled due to the buffer being
        // mutated since it was enqueued. We return `null` in this
        // case because `getSuggestions` will be called again anyway.
        const buffer = buffers[k];
        if (buffer && !currentSource(buffer)) continue;
        if (!matchesByBuffer[k]) return null;
        for (let l = 0; l < matchesByBuffer[k].length; l++) {
          match = matchesByBuffer[k][l];

          if (match.word === prefix) continue;
          if (matchedWords.has(match.word)) continue;
          if (this.strictMatching && match.word.indexOf(prefix) !== 0) continue;

          let matchIsUnderCursor = false;
          if (buffer === currentEditorBuffer && match.score > 0) {
            matchIsUnderCursor = match.containsPosition;

            if (this.useLocalityBonus) {
              match.score += Math.floor(11 / (1 + 0.04 * match.distance));
            }
          }

          if (matchIsUnderCursor) continue;

          match.buffer = buffer;

          relevantMatches.push(match);
          matchedWords.add(match.word);
        }
      }

      const selected = relevantMatches.sort(compareMatches).slice(0, this.maxSuggestions);
      const batches = new Map();
      for (const match of selected) {
        if (match.configSuggestion) continue;
        const source = editorForMatch(match),
          mode = match.buffer.getLanguageMode();
        if (!source || (mode.asynchronousSyntax && mode.error)) continue;
        // The icon is purely visual. A known type in the editor's current
        // presentation need not wait for a second trip to the syntax worker.
        // Eligibility and edits still use the exact scope at the caret.
        const type = displayedType(source, match);
        types.set(match, type ?? (mode.asynchronousSyntax ? "" : null));
        if (type || !mode.asynchronousSyntax || mode.publicationPending) continue;
        if (!batches.has(source)) batches.set(source, []);
        batches.get(source).push(match);
      }
      // Types are optional decoration. Never hold word matches behind a cold
      // or busy parser in another buffer; query only selected candidates.
      if (batches.size) {
        const budget = AbortSignal.timeout(TYPE_LOOKUP_BUDGET_MS);
        const lookupSignal = signal ? AbortSignal.any([signal, budget]) : budget;
        await Promise.all(
          [...batches].map(async ([source, matches]) => {
            const scopes = await source.getScopeDescriptorsForBufferPositions(
              matches.map((match) => match.position),
              { signal: lookupSignal },
            );
            if (scopes)
              for (let index = 0; index < matches.length; index++)
                types.set(matches[index], this.providerConfig.scopeDescriptorToType(scopes[index]));
          }),
        );
      }
      if (this.disposed || signal?.aborted || editor.isDestroyed()) return [];
      return selected
        .filter((match) => !match.buffer || currentSource(match.buffer))
        .map(matchToSuggestion);
    };

    return Promise.all(
      buffers
        .map((buffer) =>
          this.bufferToSubsequenceMatches(prefix, additionalWordCharacters, editor, buffer, signal),
        )
        .concat(configMatches),
    ).then(bufferResultsToSuggestions);
  }
};

const compareMatches = (a, b) => {
  if (a.score - b.score === 0) {
    return a.word.length - b.word.length;
  }
  return b.score - a.score;
};
