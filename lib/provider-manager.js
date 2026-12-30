const { CompositeDisposable, Disposable } = require("lumine");
let ProviderMetadata;

let scopeHelpers;
const selectorsMatchScopeChain = (...args) =>
  (scopeHelpers ||= require("./scope-helpers")).selectorsMatchScopeChain(...args);

// Registration needs only metadata. Watching an editor prepares the buffer
// pool in the background; an immediate request joins that same preparation.
function createBuiltinProvider() {
  let disposed = false;
  let preparation;
  const prepare = (urgent) => {
    if (disposed) return Promise.resolve(null);
    preparation ??= new (require("./background-preparation"))([
      () => require("./completion-matches"),
      () => require("./provider-config"),
      () => require("./get-additional-word-characters"),
      () => require("./subsequence-provider"),
      () => new (require("./subsequence-provider"))(),
    ]);
    return preparation.prepare(urgent);
  };
  return {
    labels: ["workspace-center", "default", "subsequence-provider"],
    scopeSelector: "*",
    inclusionPriority: 0,
    suggestionPriority: 0,
    prepare,
    getSuggestions(options) {
      if (disposed || options.signal?.aborted) return [];
      if (preparation?.value) return preparation.value.getSuggestions(options);
      return prepare(true).then((implementation) => {
        if (!implementation || disposed || options.signal?.aborted) return [];
        return implementation.getSuggestions(options);
      });
    },
    dispose() {
      disposed = true;
      preparation?.dispose();
      preparation?.value?.dispose();
    },
  };
}

module.exports = class ProviderManager {
  constructor() {
    this.defaultProvider = null;
    this.defaultProviderRegistration = null;
    this.providers = new Map();
    this.registrations = new Map();
    this.removalListeners = new Set();
    this.subscriptions = null;
    this.globalBlacklist = null;
    this.applicableProviders = this.applicableProviders.bind(this);
    this.toggleDefaultProvider = this.toggleDefaultProvider.bind(this);
    this.setGlobalBlacklist = this.setGlobalBlacklist.bind(this);
    this.metadataForProvider = this.metadataForProvider.bind(this);
    this.addProvider = this.addProvider.bind(this);
    this.removeProvider = this.removeProvider.bind(this);
    this.registerProvider = this.registerProvider.bind(this);
  }

  initialize() {
    this.subscriptions = new CompositeDisposable();
    this.globalBlacklist = new CompositeDisposable();
    this.subscriptions.add(this.globalBlacklist);

    this.subscriptions.add(
      lumine.config.observe("autocomplete.enableBuiltinProvider", (value) =>
        this.toggleDefaultProvider(value),
      ),
    );
    this.subscriptions.add(
      lumine.config.observe("autocomplete.scopeBlacklist", (value) =>
        this.setGlobalBlacklist(value),
      ),
    );
  }

  dispose() {
    this.removalListeners.clear();
    this.toggleDefaultProvider(false);
    for (const { controller } of this.registrations.values()) controller.abort();
    if (this.subscriptions && this.subscriptions.dispose) {
      this.subscriptions.dispose();
    }
    this.registrations.clear();
    this.subscriptions = null;
    this.globalBlacklist = null;
    this.providers = null;
  }

  applicableProviders(labels, scopeDescriptor) {
    let providers = this.getProvidersForLabels(labels);
    providers = this.filterProvidersByScopeDescriptor(providers, scopeDescriptor);
    // The cutoff depends on all matching providers, independent of order.
    // Avoid calculating specificity for providers that cannot participate.
    providers = this.filterProvidersByExcludeLowerPriority(providers);
    if (providers.length > 1) providers = this.sortProviders(providers, scopeDescriptor);
    return this.removeMetadata(providers);
  }

  hasTriggerCharacter(labels, character) {
    return this.getProvidersForLabels(labels ?? []).some(
      ({ provider }) =>
        provider.enabled !== false && provider.triggerCharacters?.has?.(character) === true,
    );
  }

  getProvidersForLabels(labels) {
    // Registration adds each provider once per label. Snapshot the array
    // before consulting provider getters, which can change registrations.
    if (labels.length === 1) return this.providers.get(labels[0])?.slice() ?? [];
    let result = new Set();
    for (let label of labels) {
      if (this.providers.has(label)) {
        this.providers.get(label).forEach(result.add.bind(result));
      }
    }
    return Array.from(result);
  }

  filterProvidersByScopeDescriptor(providers, scopeDescriptor) {
    const scopeChain = scopeChainForScopeDescriptor(scopeDescriptor);
    if (!scopeChain) {
      return [];
    }
    if (
      this.globalBlacklistSelectors != null &&
      selectorsMatchScopeChain(this.globalBlacklistSelectors, scopeChain)
    ) {
      return [];
    }

    // A provider suppresses the built-in one through `excludeLowerPriority`
    // with an `inclusionPriority` above its zero — the documented route, and
    // the only one there has ever been an implementation for.
    return providers.filter((providerMetadata) => providerMetadata.matchesScopeChain(scopeChain));
  }

  sortProviders(providers, scopeDescriptor) {
    const scopeChain = scopeChainForScopeDescriptor(scopeDescriptor);
    // Array.prototype.sort is stable (ES2019); slice() keeps this non-mutating.
    return providers.slice().sort((providerA, providerB) => {
      const priorityA =
        providerA.provider.suggestionPriority != null ? providerA.provider.suggestionPriority : 1;
      const priorityB =
        providerB.provider.suggestionPriority != null ? providerB.provider.suggestionPriority : 1;
      let difference = priorityB - priorityA;
      if (difference === 0) {
        const specificityA = providerA.getSpecificity(scopeChain);
        const specificityB = providerB.getSpecificity(scopeChain);
        difference = specificityB - specificityA;
      }
      return difference;
    });
  }

  filterProvidersByExcludeLowerPriority(providers) {
    let lowestAllowedPriority = 0;
    for (let i = 0; i < providers.length; i++) {
      const providerMetadata = providers[i];
      const { provider } = providerMetadata;
      if (provider.excludeLowerPriority) {
        lowestAllowedPriority = Math.max(
          lowestAllowedPriority,
          provider.inclusionPriority != null ? provider.inclusionPriority : 0,
        );
      }
    }
    return providers.filter(
      (providerMetadata) =>
        (providerMetadata.provider.inclusionPriority != null
          ? providerMetadata.provider.inclusionPriority
          : 0) >= lowestAllowedPriority,
    );
  }

  removeMetadata(providers) {
    return providers.map((providerMetadata) => providerMetadata.provider);
  }

  toggleDefaultProvider(enabled) {
    if (enabled == null) return;

    if (enabled) {
      if (this.defaultProvider != null || this.defaultProviderRegistration != null) return;
      this.defaultProvider = createBuiltinProvider();
      this.defaultProviderRegistration = this.registerProvider(this.defaultProvider);
      if (this.preparationRequested) this.prepare()?.catch(console.error);
    } else {
      if (this.defaultProviderRegistration) this.defaultProviderRegistration.dispose();
      if (this.defaultProvider) this.defaultProvider.dispose();
      this.defaultProviderRegistration = null;
      this.defaultProvider = null;
    }
  }

  prepare(urgent) {
    this.preparationRequested = true;
    return this.defaultProvider?.prepare(urgent);
  }

  setGlobalBlacklist(globalBlacklist) {
    this.globalBlacklistSelectors = null;
    if (globalBlacklist && globalBlacklist.length) {
      this.globalBlacklistSelectors = require("@lumine-code/selector-kit").Selector.create(
        globalBlacklist,
      );
    }
  }

  isValidProvider(provider) {
    return provider != null && this.providerValidationErrors(provider).length === 0;
  }

  // Returns a human-readable list of contract violations, naming the legacy
  // field when a provider still uses the pre-5.0 API so the fix is obvious.
  providerValidationErrors(provider) {
    const errors = [];
    if (typeof provider.getSuggestions !== "function") {
      errors.push("`getSuggestions` must be a function");
    }
    if (typeof provider.scopeSelector !== "string" || !provider.scopeSelector.length) {
      if (typeof provider.selector === "string") {
        errors.push("`selector` is no longer supported; rename it to `scopeSelector`");
      } else {
        errors.push("`scopeSelector` must be a non-empty string");
      }
    }
    if (provider.disableForSelector != null && provider.disableForScopeSelector == null) {
      errors.push(
        "`disableForSelector` is no longer supported; rename it to `disableForScopeSelector`",
      );
    }
    return errors;
  }

  metadataForProvider(provider) {
    return this.registrations.get(provider) ?? null;
  }

  onDidRemoveProvider(callback) {
    this.removalListeners.add(callback);
    return new Disposable(() => this.removalListeners.delete(callback));
  }

  isProviderRegistered(provider) {
    return this.metadataForProvider(provider) != null;
  }

  addProvider(provider) {
    if (this.isProviderRegistered(provider)) {
      return;
    }
    ProviderMetadata ||= require("./provider-metadata");
    const providerMetadata = new ProviderMetadata(provider);
    this.registrations.set(provider, providerMetadata);
    for (const label of new Set(providerMetadata.getLabels())) {
      if (!this.providers.has(label)) {
        this.providers.set(label, []);
      }
      this.providers.get(label).push(providerMetadata);
    }
    if (typeof provider.dispose === "function") this.subscriptions.add(provider);
    return providerMetadata;
  }

  removeProvider(provider) {
    const registration = this.registrations.get(provider);
    if (!registration) return;
    this.registrations.delete(provider);
    for (const [label, providers] of this.providers) {
      const index = providers.indexOf(registration);
      if (index !== -1) providers.splice(index, 1);
      if (!providers.length) this.providers.delete(label);
    }
    this.subscriptions?.remove(provider);
    registration.restoreDispose?.();
    registration.controller.abort();
    for (const callback of this.removalListeners) callback(provider);
  }

  registerProvider(provider) {
    if (provider == null) {
      return;
    }

    const validationErrors = this.providerValidationErrors(provider);
    if (validationErrors.length > 0) {
      const name = provider.constructor?.name || "Object";
      lumine.notifications.addError("Invalid autocomplete provider rejected", {
        description:
          "A package registered an autocomplete provider that does not satisfy " +
          "the `autocomplete.provider` service contract.",
        detail: `Provider: ${name}\n\n${validationErrors.join("\n")}`,
        detailCollapsed: true,
        persistent: true,
      });
      console.error(`Invalid autocomplete provider ${name}`, validationErrors, provider);
      return new Disposable();
    }

    if (this.isProviderRegistered(provider)) {
      return;
    }

    const registration = this.addProvider(provider);
    const disposable = new Disposable(() => {
      if (this.metadataForProvider(provider) === registration) this.removeProvider(provider);
    });

    // When the provider is disposed, remove its registration
    const originalDispose = provider.dispose;
    if (typeof originalDispose === "function") {
      const ownDispose = Object.getOwnPropertyDescriptor(provider, "dispose");
      const dispose = () => {
        try {
          return originalDispose.call(provider);
        } finally {
          disposable.dispose();
        }
      };
      if (Reflect.set(provider, "dispose", dispose)) {
        registration.restoreDispose = () => {
          if (provider.dispose !== dispose) return;
          if (ownDispose) Object.defineProperty(provider, "dispose", ownDispose);
          else delete provider.dispose;
        };
      }
    }

    return disposable;
  }
};

const scopeChainForScopeDescriptor = (scopeDescriptor) => {
  // TODO: most of this is temp code to understand #308
  const type = typeof scopeDescriptor;
  let hasScopeChain = false;
  if (type === "object" && scopeDescriptor && scopeDescriptor.getScopeChain) {
    hasScopeChain = true;
  }
  if (type === "string") {
    return scopeDescriptor;
  } else if (type === "object" && hasScopeChain) {
    const scopeChain = scopeDescriptor.getScopeChain();
    if (scopeChain != null && scopeChain.replace == null) {
      const json = JSON.stringify(scopeDescriptor);
      throw new Error(`01: ScopeChain is not correct type: ${type}; ${json}`);
    }
    return scopeChain;
  } else {
    const json = JSON.stringify(scopeDescriptor);
    throw new Error(`02: ScopeChain is not correct type: ${type}; ${json}`);
  }
};

// Provider registration, eligibility and cancellation are synchronous. Create
// the edit and preview machinery only for a request with an eligible editor.
const AUTOMATIC_DELAY_MS = 180;
module.exports.InlineProviders = class InlineProviders {
  constructor(manager) {
    this.manager = manager;
    this.providers = new Map();
    this.generation = 0;
    this.setting = lumine.config.observe("autocomplete.inlineCompletions", (enabled) => {
      this.enabled = enabled;
      this.cancel();
      lumine.commands.invalidateAvailability();
    });
  }

  register(provider) {
    if (typeof provider?.getInlineCompletions !== "function")
      throw new TypeError("An inline completion provider must implement getInlineCompletions.");
    let registration = this.providers.get(provider);
    if (!registration) {
      registration = { provider, owners: 1 };
      registration.subscription = provider.onDidInvalidateInlineCompletions?.(() => {
        if (this.providers.get(provider) !== registration) return;
        if (!this.runtime?.entry || this.runtime.entry.registration === registration) this.cancel();
        lumine.commands.invalidateAvailability();
      });
      this.providers.set(provider, registration);
      lumine.commands.invalidateAvailability();
    } else registration.owners++;
    return new Disposable(() => {
      if (--registration.owners || this.providers.get(provider) !== registration) return;
      this.providers.delete(provider);
      // Retire queued fallbacks before a provider's cleanup can throw or re-enter.
      const { subscription } = registration;
      registration.provider = registration.subscription = null;
      if (!this.providers.size || this.runtime?.entry?.registration === registration) this.cancel();
      try {
        subscription?.dispose();
      } finally {
        lumine.commands.invalidateAvailability();
      }
    });
  }

  isEligibleEditor(editor) {
    return (
      this.enabled &&
      this.providers.size > 0 &&
      !!editor &&
      this.manager.watchedEditors.has(editor) &&
      !editor.isDestroyed() &&
      !editor.isMini() &&
      !editor.isReadOnly() &&
      editor.getGrammar() !== lumine.grammars.nullGrammar &&
      editor.getCursorCount() === 1 &&
      editor.getLastSelection()?.isEmpty()
    );
  }

  canRequest(editor) {
    return (
      this.isEligibleEditor(editor) &&
      this.providers
        .keys()
        .some((provider) => provider.canProvideInlineCompletions?.(editor) !== false)
    );
  }

  schedule(editor) {
    if (this.cancelling || !this.retire() || !this.isEligibleEditor(editor)) return;
    // Session and capability checks belong to the pause, not every key.
    // A provider can invalidate the pending timer inside its own check.
    const timer = setTimeout(async () => {
      if (this.timer !== timer) return;
      try {
        if (
          this.manager.editor !== editor ||
          this.manager.suggestionList.isActive() ||
          !this.canRequest(editor) ||
          this.timer !== timer
        )
          return;
        this.timer = null;
        await this.request(editor, "automatic");
      } catch (error) {
        console.error("Unable to show inline completion", error);
      } finally {
        if (this.timer === timer) this.timer = null;
      }
    }, AUTOMATIC_DELAY_MS);
    this.timer = timer;
  }

  async request(editor, triggerKind) {
    if (
      this.cancelling ||
      !this.retire() ||
      !this.isEligibleEditor(editor) ||
      this.manager.editor !== editor ||
      this.manager.suggestionList.isActive() ||
      this.manager.shouldSuppressActivationForEditorClasses() ||
      this.manager.isCurrentFileBlackListed()
    )
      return false;
    if (!this.runtime) {
      const InlineCompletionManager = require("./inline-completion-manager");
      this.runtime = new InlineCompletionManager(this);
    }
    return this.runtime.request(editor, triggerKind);
  }

  canAccept(editor) {
    return this.runtime?.canAccept(editor) ?? false;
  }

  canCycle(editor) {
    return this.runtime?.canCycle(editor) ?? false;
  }

  hasRequest(editor) {
    return this.runtime?.hasRequest(editor) ?? false;
  }

  accept(editor) {
    return this.runtime?.accept(editor) ?? false;
  }

  cycle(editor) {
    return this.runtime?.cycle(editor) ?? false;
  }

  retire() {
    // Aborting a provider can synchronously start a newer request or timer.
    const generation = ++this.generation;
    if (this.timer != null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.runtime?.cancel();
    return this.generation === generation;
  }

  cancel() {
    if (this.cancelling) return;
    // Dismissal must also reject attempts to restart from an abort listener.
    this.cancelling = true;
    try {
      this.retire();
    } finally {
      this.cancelling = false;
    }
  }

  dispose() {
    this.setting.dispose();
    this.enabled = false;
    this.cancel();
    for (const { subscription } of this.providers.values()) subscription?.dispose();
    this.providers.clear();
  }
};
