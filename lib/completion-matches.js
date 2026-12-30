// Matching belongs to the completion model, not the DOM renderer. Providers may
// reuse and mutate suggestion objects; every cache hit checks its query and text.
const { getCompletionItemContext } = require("./completion-item");
const matches = new WeakMap();
const queriesByOwner = new WeakMap();
const bufferWords = new WeakSet();

// Only the built-in buffer search supplies indices we can reproduce with
// the same matcher. Configured completions and other providers own theirs.
function bufferWord(match, type) {
  const word = { text: match.word, type, characterMatchIndices: match.matchIndices };
  bufferWords.add(word);
  return word;
}

function canPreviewMatches(item) {
  return (
    item.characterMatchIndices == null || bufferWords.has(getCompletionItemContext(item)?.source)
  );
}

function queryFor(owner, prefix) {
  let queries = queriesByOwner.get(owner);
  if (!queries) queriesByOwner.set(owner, (queries = new Map()));
  let query = queries.get(prefix);
  if (query) queries.delete(prefix);
  else query = lumine.tools.completionMatcher.createQuery(prefix);
  queries.set(prefix, query);
  if (queries.size > 8) queries.delete(queries.keys().next().value);
  return query;
}
const matchTextFor = (item) =>
  item.filterText || item.displayText || item.text || item.snippet || "";

function matchSuggestion(item, prefix, query = lumine.tools.completionMatcher.createQuery(prefix)) {
  const text = matchTextFor(item);
  const context = getCompletionItemContext(item);
  // The normalized copy and its replacement prefix are immutable. Reuse
  // its existing private record instead of another weak entry per result.
  if (context && prefix === item.replacementPrefix) {
    if (context.match === undefined) context.match = query.match(text);
    return context.match;
  }
  let entry = matches.get(item);
  if (entry?.text === text && entry.match === null && query.isRefinementOf(entry.prefix)) {
    entry.prefix = prefix;
    entry.label = entry.highlight = undefined;
    return null;
  }
  if (!entry || entry.prefix !== prefix || entry.text !== text) {
    entry = { prefix, text, match: query.match(text), label: undefined, highlight: undefined };
    matches.set(item, entry);
  }
  if (entry.match === undefined) entry.match = query.match(text);
  return entry.match;
}

function characterMatches(item, label, prefix, owner) {
  if (
    item.characterMatchIndices != null &&
    (prefix === item.replacementPrefix || !canPreviewMatches(item))
  )
    return item.characterMatchIndices;
  if (!label || !prefix) return [];
  const context = getCompletionItemContext(item);
  if (
    context?.match !== undefined &&
    prefix === item.replacementPrefix &&
    label === matchTextFor(item)
  )
    return context.match?.matchIndices ?? [];
  const cached = matches.get(item);
  if (cached?.prefix === prefix && cached.text === matchTextFor(item) && cached.label === label)
    return cached.highlight;
  let entry = cached;
  if (!entry || entry.prefix !== prefix || entry.text !== matchTextFor(item)) {
    entry = {
      prefix,
      text: matchTextFor(item),
      match: undefined,
      label: undefined,
      highlight: undefined,
    };
    matches.set(item, entry);
  }
  if (entry.label !== label) {
    entry.label = label;
    // filterText controls eligibility/rank; indices must address the displayed
    // label, including a snippet after its placeholders have been expanded.
    const match =
      label === entry.text && entry.match !== undefined
        ? entry.match
        : (owner
            ? queryFor(owner, prefix)
            : lumine.tools.completionMatcher.createQuery(prefix)
          ).match(label);
    if (label === entry.text) entry.match = match;
    entry.highlight = match?.matchIndices ?? [];
  }
  return entry.highlight;
}

module.exports = {
  bufferWord,
  canPreviewMatches,
  matchTextFor,
  matchSuggestion,
  characterMatches,
  queryFor,
};
