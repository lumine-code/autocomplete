const {
  getCompletionItemContext,
  getCompletionItemIdentity,
  normalizeItem,
} = require("./completion-item");
const { matchTextFor, queryFor } = require("./completion-matches");

// A preview has no edits, commands, commit characters or resolver.
const unavailable = () => false;

function eligible(item, provider, owns) {
  const context = getCompletionItemContext(item);
  return (
    context &&
    item.provider === provider &&
    item.text &&
    item.id == null &&
    item.iconHTML == null &&
    item.leftLabelHTML == null &&
    item.rightLabelHTML == null &&
    !item.displayTextDetail &&
    (!item.displayText || item.displayText === item.text) &&
    !item.snippet &&
    !item.ranges &&
    !item.textEdit &&
    !item.additionalTextEdits?.length &&
    !item.commitCharacters?.length &&
    owns(context.source)
  );
}

function previewWord(item, source, provider, prefix, requestContext, registrationSignal) {
  const word = normalizeItem(
    {
      text: item.text,
      type: item.type,
      sortText: item.sortText,
      displayText: item.displayText,
      leftLabel: item.leftLabel,
      rightLabel: item.rightLabel,
      filterText: item.filterText,
      className: item.className,
      preselect: item.preselect,
      _lspSession: item._lspSession,
    },
    { provider, prefix, requestContext, registrationSignal, isApplicable: unavailable },
  );
  const context = getCompletionItemContext(word);
  context.source = source;
  context.provisional = true;
  return word;
}

// An earlier prefix may have also matched a snippet. Its provider still
// gets a fresh request, but a word already ruled out by the same matcher
// need not hold up the remaining provider's preview.
function canNarrowList(manager, items, selected, prefix) {
  let query;
  for (const item of items) {
    if (item.provider === selected.provider) {
      // IDE can merge several servers under a single provider.
      if (item._lspSession !== selected._lspSession) return false;
      continue;
    }
    if (
      !item.provider?.filterSuggestions ||
      item.ranges ||
      item.textEdit ||
      item.replacementPrefix !== selected.replacementPrefix ||
      !prefix.startsWith(item.replacementPrefix) ||
      (query ??= queryFor(manager, prefix)).match(matchTextFor(item))
    )
      return false;
  }
  return true;
}

// An already visible provider may know how to narrow its original list
// without consulting syntax. The exact scope still decides which providers
// can publish and whether a confirmation can proceed.
function previewWhileParsing(manager, context, signal) {
  const list = manager.suggestionList;
  const selected = list.getSelectedItem();
  const { provider } = selected;
  const before = getCompletionItemContext(selected);
  const previous = before?.requestContext;
  const registrationSignal = before?.registrationSignal;
  const { editor, position } = context;
  if (
    !provider.filterSuggestions ||
    !registrationSignal ||
    registrationSignal.aborted ||
    previous?.editor !== editor ||
    previous.mode !== context.mode ||
    previous.pathRevision !== context.pathRevision ||
    previous.epoch !== context.epoch ||
    previous.position.row !== position.row ||
    manager.triggerCharacter ||
    editor.getCursorCount() !== 1
  )
    return;
  const start = previous.position.column - (selected.replacementPrefix?.length ?? 0);
  if (start < 0 || position.column <= start || position.column - start > 256) return;
  const active = AbortSignal.any([signal, registrationSignal]);
  const current = () =>
    !active.aborted &&
    manager.shouldDisplaySuggestions &&
    manager.isCompletionContextCurrent(context) &&
    list.isActive() &&
    provider.enabled !== false;
  lumine.views.updateDocument(() => {
    if (
      !current() ||
      list.getSelectedItem() !== selected ||
      list.hasExplicitSelection() ||
      list.items.length > 256
    )
      return;
    const prefix = context.buffer.getTextInRange([[position.row, start], position]);
    if (!/^[\p{L}\p{N}_]+$/u.test(prefix) || prefix === selected.replacementPrefix) return;
    if (!canNarrowList(manager, list.items, selected, prefix)) return;
    let response;
    try {
      response = provider.getSuggestionPreview({
        editor,
        bufferPosition: position,
        prefix,
        previous: before.source,
      });
    } catch {
      // A speculative read must never interrupt the real request.
      return;
    }
    const words = response?.items;
    if (
      !Array.isArray(words) ||
      !words.length ||
      words.length > 256 ||
      typeof response.owns !== "function"
    )
      return;
    const rows = [];
    for (const word of words) {
      // The visible word is also the identity used to confirm a preview.
      if (
        typeof word?.text !== "string" ||
        !word.text ||
        (word.displayText != null && word.displayText !== word.text)
      )
        return;
      rows.push(previewWord(word, word, provider, prefix, context, registrationSignal));
    }
    const items = manager.filterSuggestions(rows, { prefix });
    if (
      !items.length ||
      !current() ||
      list.getSelectedItem() !== selected ||
      list.hasExplicitSelection()
    )
      return;
    const preview = { items, provider, prefix, context, registrationSignal, owns: response.owns };
    manager.scopePreview = preview;
    active.addEventListener(
      "abort",
      () => {
        if (manager.scopePreview !== preview) return;
        manager.scopePreview = null;
        preview.choice?.ready.resolve(false);
      },
      { once: true },
    );
    manager.showSuggestionList(items, { prefix, isCurrentRequest: current });
  });
}

function previewWords(
  manager,
  provider,
  providerIndex,
  owns,
  options,
  requestContext,
  request,
  current,
) {
  const list = manager.suggestionList;
  const { prefix } = options;
  if (!prefix || !list.isActive() || list.hasExplicitSelection() || request.preview) return;
  const previous = list.displayedItems;
  if (!previous.length || previous.length > 256 || previous.length !== list.items.length) return;
  const preview = [];
  const seen = new Set();
  for (const item of previous) {
    if (!eligible(item, provider, owns) || seen.has(item.text)) return;
    seen.add(item.text);
    const before = getCompletionItemContext(item);
    const oldPrefix = item.replacementPrefix ?? "";
    if (prefix === oldPrefix) return;
    if (!prefix.startsWith(oldPrefix)) {
      // Backspace can reverse an earlier preview. Only re-highlight words
      // at this same anchor. The provider supplies any newly eligible rows.
      const prior = before.requestContext;
      if (
        !oldPrefix.startsWith(prefix) ||
        prior.editor !== requestContext.editor ||
        prior.position.row !== requestContext.position.row ||
        prior.position.column - oldPrefix.length !== requestContext.position.column - prefix.length
      )
        return;
    }
    // Preserve the server's default selection and the session used to
    // recognize an unchanged symbol. Never copy its actions or links.
    preview.push(
      previewWord(item, before.source, provider, prefix, requestContext, before.registrationSignal),
    );
  }
  const items = manager.filterSuggestions(preview, options);
  if (!items.length || !current() || previous !== list.displayedItems || !list.isActive()) return;
  request.preview = { items, providerIndex, owns };
  manager.showSuggestionList(items, { ...options, isCurrentRequest: current });
}

// Link only an unambiguous selection to the replacement list. This lets
// the normal selection and detail paths follow the new provider-owned item.
function matchSelection(list, preview, suggestions) {
  const item = list.getSelectedItem();
  if (!preview.items.includes(item) || (!preview.choice && !list.hasExplicitSelection())) return;
  let match;
  for (const row of suggestions) {
    if (row.provider !== item.provider || (row.displayText || row.text) !== item.text) continue;
    if (
      match ||
      row.type !== item.type ||
      row.replacementPrefix !== item.replacementPrefix ||
      !eligible(row, item.provider, preview.owns)
    )
      return;
    match = row;
  }
  if (!match) return;
  const identity = getCompletionItemIdentity(match);
  getCompletionItemContext(item).identity = identity;
  if (preview.choice?.item === item) {
    preview.choice.identity = identity;
    return match;
  }
}

async function confirmPreview(manager, preview, item) {
  const list = manager.suggestionList;
  if (preview.choice || list.getSelectedItem() !== item) return false;
  const { requestContext } = getCompletionItemContext(item);
  const choice = (preview.choice = { item, ready: Promise.withResolvers() });
  // Confirmation makes even the default choice explicit. A subsequent
  // movement revokes that intent, even if the user later returns to it.
  const moved = list.onDidChangeSelection(() => {
    if (preview.choice === choice && list.getSelectedItem() !== item) {
      preview.choice = null;
      choice.ready.resolve(false);
    }
  });
  try {
    if (!list.hasExplicitSelection()) list.setSelectedIndex(list.selectedIndex);
    if (!(await choice.ready.promise) || !manager.isCompletionContextCurrent(requestContext))
      return false;
  } finally {
    moved.dispose();
  }
  if (!list.isActive() || !choice.identity || preview.choice !== choice) return false;
  const selected = list.getSelectedItem();
  if (choice.direct && selected !== item) return false;
  const fresh = choice.direct ?? selected;
  if (
    getCompletionItemIdentity(fresh) !== choice.identity ||
    fresh.replacementPrefix !== item.replacementPrefix ||
    !eligible(fresh, item.provider, preview.owns)
  )
    return false;
  return manager.confirm(fresh);
}

module.exports = { previewWhileParsing, previewWords, matchSelection, confirmPreview };
