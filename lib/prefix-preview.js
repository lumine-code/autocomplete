const {
  getCompletionItemContext,
  getCompletionItemIdentity,
  normalizeItem,
} = require("./completion-item");

// While a provider refreshes a word list, rank only its already visible
// candidates. A preview has no edits, commands, commit characters or resolver.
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
      { provider, prefix, requestContext, isApplicable: unavailable },
    );
    const context = getCompletionItemContext(word);
    context.source = before.source;
    context.provisional = true;
    preview.push(word);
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
  if (preview.choice?.item === item) preview.choice.identity = identity;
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
  const fresh = list.getSelectedItem();
  if (
    getCompletionItemIdentity(fresh) !== choice.identity ||
    fresh.replacementPrefix !== item.replacementPrefix ||
    !eligible(fresh, item.provider, preview.owns)
  )
    return false;
  return manager.confirm(fresh);
}

module.exports = { previewWords, matchSelection, confirmPreview };
