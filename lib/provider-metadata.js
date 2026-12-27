let scopeHelpers;
const getScopeHelpers = () => (scopeHelpers ||= require("./scope-helpers"));

module.exports = class ProviderMetadata {
  constructor(provider) {
    this.provider = provider;
    this.controller = new AbortController();
    this.signal = this.controller.signal;

    // Keep the registration snapshot even if a provider mutates later. The
    // selector parser can wait for an editor that actually needs a match.
    this.scopeSelector = provider.scopeSelector;
    this.disableForScopeSelector = provider.disableForScopeSelector;
  }

  get scopeSelectors() {
    return (this._scopeSelectors ??= getScopeHelpers().createSelectors(this.scopeSelector));
  }

  get disableForScopeSelectors() {
    if (this.disableForScopeSelector == null) return undefined;
    return (this._disableForScopeSelectors ??= getScopeHelpers().createSelectors(
      this.disableForScopeSelector,
    ));
  }

  getLabels() {
    // The default label will let the provider be used for
    // the main text editors of the workspace.
    return this.provider.labels || ["workspace-center"];
  }

  matchesScopeChain(scopeChain) {
    if (this.provider.enabled === false) return false;

    const { selectorsMatchScopeChain } = getScopeHelpers();

    if (this.disableForScopeSelectors != null) {
      if (selectorsMatchScopeChain(this.disableForScopeSelectors, scopeChain)) {
        return false;
      }
    }

    if (selectorsMatchScopeChain(this.scopeSelectors, scopeChain)) {
      return true;
    } else {
      return false;
    }
  }

  getSpecificity(scopeChain) {
    const { selectorForScopeChain } = getScopeHelpers();
    const selector = selectorForScopeChain(this.scopeSelectors, scopeChain);
    if (selector) {
      return selector.getSpecificity();
    } else {
      return 0;
    }
  }
};
