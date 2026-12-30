# Autocomplete input measurements

Use the [development window setup](https://github.com/lumine-code/lumine/blob/master/docs/editor-interactions.md) with a fresh profile and the development package links. From the workspace root, set `LUMINE_RESOURCE_PATH` to the editor checkout, keep `LUMINE_DEV_MODE=1` and unset `CI`. Keep the window focused and close it with `drive.js quit` after both runs.

```powershell
.\lem.cmd perf --node autocomplete/benchmark/typing.js --home $scratch --port $port
.\lem.cmd perf --node autocomplete/benchmark/typing.js --home $scratch --port $port --geometry --intervals 12
```

Each pair types 24 letters after `scale` and holds Backspace for 24 deletions. The driver sends input on a fixed schedule, verifies the final text and waits for the last completion. Defaults are `--rows 12000 --order js,py,ipy --intervals 8,12,20`. Repeat in a fresh window with `--order ipy,js,py` to check first use separately. Use `--modes` to select a comma-separated subset.

| Mode      | Provider                                                                                     |
| --------- | -------------------------------------------------------------------------------------------- |
| `closed`  | Returns no matches. Automatic completion stays enabled.                                      |
| `short`   | Returns 12 words whose labels change with the prefix.                                        |
| `large`   | Returns the same 200 words as fresh objects.                                                 |
| `delayed` | Simulates a 50 ms server response with previews, a preselected second row and documentation. |

Each JSON line records one burst. Durations in `queue`, `input`, `popup`, `gaps` and `cadence` are milliseconds. Chromium's `LayoutDuration`, `RecalcStyleDuration` and `ScriptDuration` are seconds.

- `queue` measures event timestamp to keydown delivery. `input` measures delivery to the first matching visible editor layout. `popup` measures delivery to the first animation callback showing the expected label and that prefix or a later prefix in the burst. Inputs can share one update. Compare `layoutUpdates` and `popupUpdates` with the input count.
- For an open list, `settled` measures time from the final key until the model has the final prefix and both the syntax and provider requests have finished. Highlighting can precede this point. It does not authorize an insertion.
- `gaps` records animation callback intervals during editing. `missed` estimates skipped callbacks against the measured idle cadence. These samples do not establish physical display latency.
- Keep geometry runs separate. Check `blanks`, `jumps` and `wrongChoice` for unexpected visibility, anchor and selection or documentation changes. `spread` gives the ranges of left, top, width, height and word-column position in CSS pixels. A wider label can legitimately increase width.

The workspace lock coordinates participating `lem` commands. Check for independent runners before using the samples. Keep raw samples local.
