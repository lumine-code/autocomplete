# autocomplete.suggestion-list

Request or dismiss the suggestion list for a specific watched editor.

|             |                                     |
| ----------- | ----------------------------------- |
| Version     | `1.0.0`                             |
| Provided by | `provideAutocompleteSuggestionList` |
| Consumed by | `consumeAutocompleteSuggestionList` |
| Owner       | `autocomplete`                      |

## Registration

Declare the service in `package.json`.

```json
{
  "consumedServices": {
    "autocomplete.suggestion-list": {
      "versions": { "^1.0.0": "consumeAutocompleteSuggestionList" }
    }
  }
}
```

## Contract

| Method                       | Behavior                                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activate(editor, options?)` | Request manual completion in the given `TextEditor`. The operation may complete asynchronously while editor input, syntax or providers are pending. |
| `cancel(editor)`             | Synchronously dismiss the list and cancel its pending request or confirmation when it belongs to the given `TextEditor`.                            |

| Option        | Behavior                                                                                                                                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `suggestions` | An optional array of items in the [suggestion format](autocomplete.provider.md) for a one-time request. When supplied, the array defines the list. An empty array dismisses the list. Omit it to query the usual providers. |

## Minimal example

```js
const { Disposable } = require("lumine");

module.exports = {
  consumeAutocompleteSuggestionList(service) {
    const registration = { service };
    (this.suggestionLists ??= []).push(registration);
    return new Disposable(() => {
      const index = this.suggestionLists.indexOf(registration);
      if (index >= 0) this.suggestionLists.splice(index, 1);
    });
  },

  requestSuggestions(editor) {
    return this.suggestionLists?.at(-1)?.service.activate(editor);
  },
};
```

## Behavior

The requested editor is the target even when focus is elsewhere. Workspace editors are watched automatically. Embedded editors can use [autocomplete.watch-editor](autocomplete.watch-editor.md) to register. Activation requires a watched, editable editor with a grammar. The ordinary manual completion setting can confirm a sole item immediately, including when the caller supplied that item.

## Teardown

Release the service reference when its registration is disposed. Autocomplete cancels its pending operations on deactivation.

## Versioning

Provide `1.0.0` and consume `^1.0.0`.
