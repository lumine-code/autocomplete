const { parse, Selector } = require("@lumine-code/selector-kit");

const EscapeCharacterRegex = /[-!"#$%&'*+,/:;=?@|^~()<>{}[\]]/g;

// Filtering providers and comparing their specificity use the same path.
// Retain just that path. Unregistered providers can release their selectors.
let current;

function matchesScopeOrAncestor(selector, scopes) {
  if (!scopes.length) return false;
  if (selector.matches(scopes)) return true;
  // Only shorten a private copy. Other selectors need the full path.
  const ancestors = scopes.slice(0, -1);
  while (ancestors.length) {
    if (selector.matches(ancestors)) return true;
    ancestors.pop();
  }
  return false;
}

const selectorForScopeChain = (selectors, scopeChain) => {
  if (!selectors.length) return null;
  if (!current || current.scopeChain !== scopeChain) {
    const escaped = scopeChain.replace(EscapeCharacterRegex, "\\$&");
    current = { scopeChain, scopes: Array.from(parse(escaped)[0] ?? []), matches: new WeakMap() };
  }
  const { scopes, matches } = current;
  for (const selector of selectors) {
    let match = matches.get(selector);
    if (match === undefined) {
      match = matchesScopeOrAncestor(selector, scopes);
      matches.set(selector, match);
    }
    if (match) return selector;
  }
  return null;
};

const selectorsMatchScopeChain = (selectors, scopeChain) => {
  return selectorForScopeChain(selectors, scopeChain) != null;
};

const buildScopeChainString = (scopes) => {
  return `.${scopes.join(" .")}`;
};

module.exports = {
  createSelectors: (source) => Selector.create(source),
  selectorsMatchScopeChain,
  selectorForScopeChain,
  buildScopeChainString,
};
