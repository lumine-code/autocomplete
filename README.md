# autocomplete

Display possible completions while you type.

Fork of [pulsar-edit/pulsar](https://github.com/pulsar-edit/pulsar) (`packages/autocomplete-plus`).

## Features

- **Suggestion list**: shows matches as you type, with a configurable activation delay.
- **Inline completions**: displays an available provider's suggestion as faint text in the editor and supports accepting, dismissing, or cycling through proposals.
- **Built-in provider**: completes words from the current buffer or all open buffers out of the box.
- **Provider support**: consumes external autocomplete providers so any package can contribute suggestions.
- **Snippet expansion**: expands snippet-based suggestions when a snippets service is available.
- **Fuzzy or strict matching**: match suggestions loosely with smart scoring or require an exact prefix.
- **Filtering controls**: skip suggestions for blacklisted files, scopes, and editor classes.

Automatic suggestions follow short typing gestures rather than bulk paste or replacement operations. Provider prefixes contain complete words up to 4096 UTF-16 units; a longer word produces an empty prefix, never a truncated replacement target. Providers may still resolve an explicit request from its document position.

![Complete a partially typed symbol from the current buffer.](.github/demo.png)

## Installation

To install `autocomplete` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/autocomplete`.

## Commands

Commands available in `lumine-text-editor`:

- `autocomplete:cancel`: dismiss the suggestion list and cancel pending suggestions,
- `autocomplete:navigate-to-description-more-link`: open the "more" link of the selected suggestion's description externally.

Commands available in `lumine-text-editor:not([readonly])` for editors watched by Autocomplete:

- `autocomplete:activate`: manually show the suggestion list for the current word.

Commands available in `lumine-text-editor.autocomplete-active:not([readonly])`:

- `autocomplete:confirm`: insert the selected suggestion,
- `autocomplete:confirm-if-non-default`: insert the suggestion only if it is not the default selection.

Inline completion commands for editable documents watched by Autocomplete.

- `autocomplete:request-inline-completion` requests a preview at the cursor.
- `autocomplete:accept-inline-completion` applies the displayed proposal.
- `autocomplete:cancel-inline-completion` dismisses the preview or cancels a pending request.
- `autocomplete:next-inline-completion` cycles to the next proposal when the provider returns several.

## Usage

See the [Autocomplete guide](docs/usage.md) for providers, matching, confirmation, documentation and snippets.

## Services

- [`autocomplete.suggestion-list`](docs/autocomplete.suggestion-list.md): provided to request or dismiss suggestions in a specific watched editor.
- [`autocomplete.watch-editor`](docs/autocomplete.watch-editor.md): provided to let other packages register an editor to be watched for autocompletion along with the set of providers to use for it.
- [`autocomplete.provider`](docs/autocomplete.provider.md): consumed to register external suggestion providers that contribute completions.
- [`autocomplete.inline-provider`](docs/autocomplete.inline-provider.md): consumed to request inline completions and notify providers when an edit is accepted.
- `snippets`: consumed to expand snippet-based suggestions when confirmed.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
