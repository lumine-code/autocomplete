# Autocomplete input measurements

The [30 December audit](audit-2026-12-30.md) covers cancellation, streamed documentation, real language servers and a comparison with Autocomplete and IDE disabled.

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
| `buffer`  | Uses the built-in provider with a matching function in the document. Opt in with `--modes`.  |
| `large`   | Returns the same 200 words as fresh objects.                                                 |
| `delayed` | Simulates a 50 ms server response with previews, a preselected second row and documentation. |

Each JSON line records one burst. Durations in `queue`, `input`, `popup`, `gaps` and `cadence` are milliseconds. Chromium's `LayoutDuration`, `RecalcStyleDuration` and `ScriptDuration` are seconds.

- `queue` measures event timestamp to keydown delivery. `input` measures delivery to the first matching visible editor layout. `popup` measures delivery to the first animation callback showing the expected label and that prefix or a later prefix in the burst. Inputs can share one update. Compare `layoutUpdates` and `popupUpdates` with the input count.
- For an open list, `settled` measures time from the final key until the model has the final prefix and both the syntax and provider requests have finished. Highlighting can precede this point. It does not authorize an insertion.
- `gaps` records animation callback intervals during editing. `missed` estimates skipped callbacks against the measured idle cadence. These samples do not establish physical display latency.
- Keep geometry runs separate. Check `blanks`, `jumps` and `wrongChoice` for unexpected visibility, anchor and selection or documentation changes. `spread` gives the ranges of left, top, width, height and word-column position in CSS pixels. A wider label can legitimately increase width.

The workspace lock coordinates participating `lem` commands. Check for independent runners before using the samples. Keep raw samples local.

## Windows comparison, 30 December 2026

The measured change was earlier highlighting of words already on screen. An incomplete provider still has to return an authoritative result before confirmation. The short provider changes every label after each edit, so the existing text cannot always show the next result. In this workload its Backspace median increased by 6.8 ms. The two workloads with stable labels showed a much faster response.

The baseline used Autocomplete `12fda56` and Core `e62e85c581`. The candidate used Autocomplete `04a3b0c` plus the two runtime changes from `e657fad`, and Core `b3281a4a7f`. Both ran on Windows x64, Node 24.24.0 and Electron 45.8.2, with the same installed dependencies, 253 active packages, One Day UI and syntax, a 525 × 1276 CSS pixel viewport, scale 1, soft wrap and worker syntax. The focused window's median idle interval was 6.07 ms.

The final timed comparison ran the candidate first, then the baseline, each in a fresh profile with `--order js,py,ipy,js --intervals 12,8,20`. Both used the same driver. A process monitor excluded a pair if another workload was detected during either sample. This left 84 of 96 matched bursts per revision. The first JavaScript visit is separate from the table. The first key took 36.43 ms to reach the editor layout on the baseline and 36.88 ms on the candidate.

The table covers the remaining 66 matched bursts, or 1,584 keys per revision. Each timing cell gives **median / p95 / maximum** in milliseconds.

| Provider    | Input     | Keys | Editor before        | Editor after        | Visible completion before | Visible completion after |
| ----------- | --------- | ---: | -------------------- | ------------------- | ------------------------- | ------------------------ |
| Closed      | Type      |  192 | 5.28 / 9.08 / 31.51  | 5.04 / 8.01 / 15.81 | —                         | —                        |
| Closed      | Backspace |  192 | 5.20 / 7.75 / 12.32  | 5.00 / 7.33 / 10.42 | —                         | —                        |
| 12 changing | Type      |  192 | 5.45 / 9.57 / 20.12  | 4.94 / 7.81 / 12.35 | 40.10 / 218.16 / 281.74   | 36.87 / 210.51 / 288.24  |
| 12 changing | Backspace |  192 | 5.30 / 8.20 / 9.91   | 5.47 / 8.82 / 11.81 | 40.70 / 240.06 / 305.97   | 47.46 / 244.53 / 296.63  |
| 200 stable  | Type      |  192 | 4.75 / 7.42 / 9.97   | 5.27 / 8.33 / 13.78 | 35.61 / 229.85 / 300.68   | 9.43 / 12.63 / 19.68     |
| 200 stable  | Backspace |  192 | 5.31 / 9.22 / 14.63  | 5.59 / 8.28 / 10.72 | 39.70 / 252.34 / 326.73   | 9.57 / 12.36 / 13.79     |
| 50 ms delay | Type      |  216 | 4.99 / 8.15 / 15.59  | 5.39 / 8.21 / 13.37 | 218.34 / 474.56 / 536.67  | 9.41 / 20.33 / 36.63     |
| 50 ms delay | Backspace |  216 | 5.35 / 10.10 / 15.41 | 5.42 / 8.13 / 10.07 | 238.42 / 476.72 / 552.05  | 9.49 / 23.68 / 34.75     |

Across the warm input bursts, editor layout times changed from 5.24 / 8.65 / 31.51 to 5.31 / 8.13 / 15.81 ms. Frame intervals changed from 6.07 / 6.13 / 30.35 to 6.07 / 6.12 / 18.19 ms, with 122 and 67 estimated missed callbacks respectively. In the delayed case the median time from the final key to a settled result was still 70.13 ms for typing and 76.36 ms for Backspace.

The separate geometry pass used `--geometry --intervals 12 --order py,ipy,js`. With delayed answers the baseline lost the expected selection or documentation in 128 of 369 sampled frames and the popup height varied by 28 px. The candidate had zero such frames out of 345 and a constant height. Across all 956 open-list candidate frames the popup stayed visible, the anchor stayed within one pixel of the line and the word column held its position. The changing labels widened the box by up to 58 px on both revisions.

## Built-in words and changing labels, 30 December 2026

Use `--modes short,buffer,closed` for the timed run. The optional `buffer` mode places one matching function in the preceding block and delegates to the built-in provider. All modes in that run use the same file. Omitting `buffer` keeps the original fixture and defaults.

Both revisions used Core `a8a68c9413`, the same driver and dependencies, and the Windows setup described above. Autocomplete `82628ce` ran first, followed by `bd12608`. Each ran in a fresh focused profile with `--order js,py,ipy,js --intervals 12,8,20`. No competing test was detected in any of the 72 matched bursts. The first JavaScript visit contributed 18 bursts, with first-key editor times of 31.57 ms before and 30.67 ms after.

The remaining 54 bursts gave 216 keys per row and revision. Values are **median / p95 / maximum** in milliseconds. The visible completion measures the first frame with the expected text and highlight. The provider can still be working at that point.

| Provider    | Input     | Editor before       | Editor after        | Visible completion before | Visible completion after |
| ----------- | --------- | ------------------- | ------------------- | ------------------------- | ------------------------ |
| Buffer word | Type      | 4.65 / 7.49 / 9.11  | 4.79 / 7.80 / 9.56  | 106.06 / 281.91 / 329.56  | 8.79 / 11.79 / 13.84     |
| Buffer word | Backspace | 4.69 / 7.62 / 10.42 | 4.78 / 7.50 / 8.96  | 83.48 / 247.84 / 309.76   | 8.90 / 11.75 / 13.73     |
| 12 changing | Type      | 4.40 / 7.22 / 9.89  | 4.82 / 7.47 / 8.76  | 33.87 / 190.09 / 220.87   | 33.02 / 169.43 / 214.88  |
| 12 changing | Backspace | 5.06 / 7.75 / 9.04  | 5.21 / 7.66 / 10.22 | 37.79 / 195.92 / 217.16   | 39.48 / 175.51 / 205.08  |
| Closed      | Type      | 4.58 / 7.23 / 8.56  | 4.58 / 7.51 / 11.39 | —                         | —                        |
| Closed      | Backspace | 4.41 / 7.28 / 8.08  | 4.72 / 7.37 / 9.05  | —                         | —                        |

For buffer words, visible updates rose from 28 to 178 while typing and from 31 to 177 during Backspace. Median time from the final key to a settled result fell from 39.69 to 17.79 ms and from 35.58 to 14.94 ms respectively. With 12 changing labels, Backspace required 512 layouts instead of 590. Its median visible delay rose by 1.69 ms even as p95 fell by 20.41 ms. A new label still depends on the provider returning it.

Across the warm bursts the callback interval was 6.07 / 6.12 / 12.17 ms before and 6.07 / 6.12 / 18.24 ms after. Estimated missed callbacks rose from 7 to 11. These measurements show a gain in highlighting existing words, with no clear gain in editor layout or frame cadence.

A separate `--geometry --intervals 12 --order py,ipy,js` pass found up to 31 px of sideways movement for buffer words before the change. The icon now uses the editor's displayed syntax when available. The left edge, width and word column stayed fixed across all 317 sampled buffer frames. Across 1,305 candidate frames including the changing, large and delayed lists, the checks found no blanks, anchor jumps or incorrect selection or documentation. Changing labels widened the list by up to 58 px on both revisions.

## Reversing word edits, 30 December 2026

Autocomplete keeps up to 32 individual word insertions while the list is open. An exact reversal can reuse the syntax scope previously returned for that document and caret. Every provider request still uses the current revision. A cancelled lookup leaves a gap in the history and returning to that step requires the worker.

Both variants used Core `0fb01d9059`, Autocomplete `011f94b` and the same installed dependencies. The candidate added only the patch from `746d154`, excluding the parallel provider filtering change in `5bbbb0f`. The two fresh windows used the same Windows setup and 253 packages as above. The idle interval was 6.07 ms. Run `--modes short,buffer,closed --order js,py,ipy,js --intervals 12,8,20` with each revision. Discard both halves of a comparison when another test or benchmark runs during either sample.

The initial baseline-first pass retained 62 of 72 burst pairs. Its warm median for changing labels on Backspace fell from 163.57 to 25.14 ms, but independent computations made the CPU load very different. Sampled processes used a median of 15.95 logical processors during baseline input and 6.15 during candidate input. Treat that pass separately.

The table uses the reverse order at lower load (4.48 and 3.86 logical processors respectively). This retained 64 of 72 pairs. The first JavaScript visit accounted for 14 pairs, with first-key editor times of 34.63 and 33.04 ms. The remaining 50 pairs cover 1,200 keys per revision. Values are **median / p95 / maximum** in milliseconds.

| Provider    | Input     | Keys | Editor before       | Editor after        | Visible completion before | Visible completion after |
| ----------- | --------- | ---: | ------------------- | ------------------- | ------------------------- | ------------------------ |
| 12 changing | Type      |  192 | 4.91 / 8.19 / 11.55 | 5.07 / 8.75 / 11.74 | 52.30 / 239.18 / 344.46   | 46.76 / 187.18 / 218.61  |
| 12 changing | Backspace |  192 | 5.70 / 8.48 / 9.21  | 5.38 / 8.13 / 10.78 | 82.39 / 293.48 / 337.14   | 25.22 / 152.42 / 183.04  |
| Buffer word | Type      |  216 | 4.99 / 7.63 / 12.21 | 5.10 / 7.74 / 9.62  | 8.81 / 11.66 / 18.21      | 8.93 / 11.81 / 13.99     |
| Buffer word | Backspace |  216 | 5.01 / 7.39 / 8.43  | 5.08 / 7.77 / 8.63  | 9.18 / 11.92 / 14.96      | 8.76 / 11.73 / 14.68     |
| Closed      | Type      |  192 | 4.66 / 7.25 / 8.56  | 5.17 / 7.91 / 14.00 | —                         | —                        |
| Closed      | Backspace |  192 | 4.48 / 7.05 / 7.68  | 4.77 / 7.47 / 8.78  | —                         | —                        |

For changing labels during Backspace, visible updates rose from 49 to 83. Median time from the final key to a settled result fell from 27.28 to 9.04 ms. The effect depended on typing speed. With 8 ms between keys, both revisions showed just three updates over three warm bursts. At 12 ms the count rose from 3 to 21, and at 20 ms from 43 to 59. In a separate diagnostic pass over 120 deletions, exact caret queries fell from 120 to 96 for changing labels and from 120 to 93 for buffer words.

Across all warm bursts the callback interval changed from 6.07 / 6.11 / 24.27 ms to 6.07 / 6.11 / 18.19 ms. Estimated missed callbacks rose from 36 to 43. The closed-list median editor time increased by 0.51 ms while typing and 0.29 ms on Backspace.

A separate `--geometry --intervals 12 --order py,ipy,js --modes short,buffer,large,delayed` pass covered 1,271 candidate frames. No sampled frame had a blank list, displaced anchor, incorrect selection or missing documentation. The word column stayed fixed. Changing labels widened the list by up to 58 px on both revisions. A run that lost focus was discarded and repeated.

## Closed input and missed frames, 30 December 2026

The earlier closed-list slowdown did not repeat consistently. With the new changes, median typing latency increased by 0.14 ms in one comparison and decreased by 0.05 ms in the other. The pooled Backspace median stayed at 4.66 ms. The two comparisons also differed in the number of missed animation callbacks. The count went from 18 to 21 in the first and from 19 to 11 in the second.

Both versions used Core `d8e96ba1ce`, Autocomplete `d1d08f8` and the same installed dependencies. The candidate added only the changes from `9f79157` to that baseline. Parallel popup styling and member preview changes were excluded. The setup was Windows x64, Electron 45.8.2, 253 active packages, One Day themes, 525 × 1276 CSS pixels, scale 1, soft wrap and worker syntax. Each focused window measured a 6.07 ms idle interval.

1. Run the baseline then the candidate with `--order js,py,ipy,js --modes short,buffer,closed --intervals 12,8,20`.
2. Run the candidate then the baseline with `--order py,ipy,js,py --modes closed,buffer,short --intervals 12,8,20`.

The workspace benchmark lock excluded participating test suites. A separate process monitor checked for other test and benchmark runners before and during each pair. Three attempts lost focus and were discarded. All 144 pairs in the completed comparisons passed the monitor and focus checks. Sampled process CPU use during warm input was similar, with medians of 4.09 and 4.11 logical processors.

The first visit in each window accounted for 36 bursts per revision. Those visits had 16 and 14 estimated missed callbacks and maximum gaps of 30.34 and 30.32 ms respectively. The table covers the other 108 bursts, or 2,592 keys per revision. Each row represents 432 keys. Editor times are **median / p95 / maximum** in milliseconds. The final column counts estimated missed callbacks before and after the patch.

| Provider    | Input     | Editor before       | Editor after        | Missed before → after |
| ----------- | --------- | ------------------- | ------------------- | --------------------: |
| Closed      | Type      | 4.59 / 7.38 / 13.08 | 4.65 / 7.33 / 13.24 |                 2 → 2 |
| Closed      | Backspace | 4.66 / 7.38 / 9.03  | 4.66 / 7.19 / 8.25  |                 2 → 0 |
| Buffer word | Type      | 4.78 / 7.58 / 10.46 | 4.82 / 7.53 / 10.33 |                 3 → 2 |
| Buffer word | Backspace | 4.79 / 7.48 / 8.83  | 4.88 / 7.56 / 9.18  |                 6 → 6 |
| 12 changing | Type      | 4.67 / 7.54 / 10.11 | 4.60 / 7.31 / 15.72 |                3 → 11 |
| 12 changing | Backspace | 5.17 / 8.04 / 20.29 | 5.13 / 7.70 / 8.88  |               21 → 11 |

Warm frame intervals were 6.07 / 6.11 / 24.31 ms before and 6.07 / 6.11 / 24.27 ms after. Estimated misses fell from 37 to 32 (0.66% to 0.57%). The largest remaining variation involved changing labels. At 8 ms between deletions, misses fell from 18 to 5. During typing, 8 of the candidate's 11 misses came from two bursts at 12 ms. Four fell in the first interval overlapping input. The first visible completion took 38.47 / 169.26 / 219.38 ms before and 38.78 / 159.06 / 209.35 ms after while typing. The corresponding Backspace times were 23.53 / 138.69 / 182.54 and 22.39 / 117.73 / 185.24 ms.

A separate instrumented pass used 12 and 20 ms intervals. Across 144 typed characters with the list closed, commit-character checks and reads of each of the two settings for activation delay and commit characters fell from 144 to zero. The test provider excluded lower priorities and returned no results. Sorting and duplicate removal each fell from 82 calls to zero. Automatic requests and cancellation notifications remained enabled.

Chromium tracing and package timing probes ran separately from the table. Of the candidate's 27 traced gaps longer than 1.5 idle intervals, 19 did not overlap row rendering or the popup's DOM measurement method. The longest gap (24.28 ms) overlapped 17.46 ms of major garbage collection. Only two gaps overlapped a recorded collection. The trace cannot assign all missed callbacks to a single cause or measure physical display latency.

The separate geometry check used `--order py,ipy,js --intervals 12 --modes short,buffer,large,delayed,closed --geometry`. No sampled frame showed an unexpected list, blank popup, displaced anchor, incorrect selection or missing documentation across 1,277 open and 304 closed candidate frames. The word column stayed fixed. Changing labels widened the popup by up to 58 px on both revisions.

## Typing as the popup opens, 30 December 2026

Use `--immediate` to arm the input observer in the first animation callback with an attached, ready selection after activation. The driver sends the first letter without the usual settling frames or a separate setup call. With the list closed it uses the next callback as the reference. The Backspace sequence still starts after the typing result settles.

- `openingMs` measures activation to the ready callback. `readyToKeyMs` measures the remaining delay to the first trusted keydown. Neither measures physical presentation.
- `earlyGaps` contains the intervals overlapping the first 60 ms from keydown, clipped to the same set of intervals as `gaps`. Count missed callbacks with the measured idle cadence as for `gaps`.
- In this mode only, Chromium's aggregate metrics for typing include preparation and opening. Keep comparisons within the same mode. The per-key timers still start at keydown.

The Windows comparison used Autocomplete `56d8e09` and `4ad8b10` with the same driver, Core `7635cd934a`, Node 24.24.0, Electron 45.8.2, 253 active packages, One Day themes, soft wrap, worker syntax, scale 1 and a 525 × 1276 CSS pixel viewport. Median idle cadence was 6.07 ms. Each focused window used 12,000 rows and `--immediate --intervals 12,8,20`.

1. Baseline then candidate with `--order js,py,ipy,js --modes short,closed`.
2. Candidate then baseline with `--order py,ipy,js,py --modes closed,short`.

The workspace lock excluded participating test runners. A process monitor also checked for independent tests and benchmarks. Discarding both versions of a typing and deletion pair on any detected overlap left 86 of 96 matched bursts. Independent calculations placed more load on the baseline. Its warm runs had 104 estimated misses versus 35 for the candidate, so the effect of this patch alone is uncertain.

The table uses a lower-load subset. I excluded the entire matched typing and deletion pair if sampled CPU use exceeded nine logical processors during either burst or within 1.25 seconds afterwards. This additional check was applied after observing load spikes. Of 70 retained bursts per version, 16 were first visits and 54 were warm (1,296 keys per version). Each editor timing is **median / p95 / maximum** in ms. The two count columns give before → after.

| List        | Input     | Keys | Editor before       | Editor after        | Missed in first 60 ms | Missed overall |
| ----------- | --------- | ---: | ------------------- | ------------------- | --------------------: | -------------: |
| 12 changing | Type      |  288 | 4.80 / 7.64 / 12.41 | 4.72 / 7.26 / 9.94  |                11 → 9 |         22 → 9 |
| 12 changing | Backspace |  288 | 5.35 / 7.96 / 11.13 | 5.13 / 7.99 / 10.09 |                 0 → 3 |         11 → 8 |
| Closed      | Type      |  360 | 4.85 / 7.78 / 10.75 | 4.77 / 7.60 / 11.15 |                 1 → 0 |          2 → 1 |
| Closed      | Backspace |  360 | 4.72 / 7.51 / 10.65 | 4.85 / 7.44 / 8.71  |                 0 → 0 |          2 → 2 |

For the changing list, median opening time moved from 22.87 to 22.66 ms. The first key arrived a median 3.41 and 3.26 ms after readiness. It reached visible editor layout in 5.53 and 5.22 ms, and the first visible matching completion in 21.60 and 21.54 ms. Typing misses fell from 11 to 5 in the first comparison and from 11 to 4 in the second. The first 60 ms accounted for 6 to 5 and 5 to 4 respectively.

Across all warm cases, the first 60 ms still accounted for 12 misses on each version. The total fell from 37 to 20 (15 to 14 and 22 to 6 across the two orders). Frame intervals moved from 6.07 / 6.12 / 18.24 to 6.07 / 6.11 / 12.16 ms. First visits had 25 and 17 misses, with maximum gaps of 42.45 and 42.46 ms. The small sample and residual load differences limit conclusions about the first key.

A separate instrumented pass measured one column fit in each of six dynamic openings on both versions. During typing, median row rendering fell from 0.41 to 0.31 ms and p95 from 0.72 to 0.48 ms over 52 and 69 renders respectively. No popup rows were rendered during closed input.

The separate geometry pass used `--immediate --geometry --order py,ipy,js --intervals 12 --modes short,buffer,large,delayed,closed`. Idle intervals changed during the baseline geometry run and ranged from 10.38 to 11.41 ms in the candidate window. These runs only check geometry. Across 734 open and 169 closed candidate frames there were no unexpected openings, blanks, anchor jumps, wrong selections or missing descriptions. The changing labels widened the list by up to 58 CSS pixels. The word column moved by at most 0.03125 CSS pixels.

## First 60 ms and closed-list Backspace, 30 December 2026

With `--immediate`, use `earlyMissed` to count estimated missing callbacks due in the first 60 ms after the first trusted keydown. The driver uses the idle interval to place each missed callback relative to `firstFrameOffsetMs`, the timestamp of the first frame in the measured interval minus keydown time. The previous `earlyGaps` array still contains whole intervals touching the window. A gap crossing the boundary can include missed callbacks outside it. These are animation callbacks, not physical presentation timestamps.

`pendingAtStart` records whether a scope or provider request was pending when the observer was armed. A request can settle between this sample and the first key. In a separate diagnostic run, five of nine closed deletion bursts on each version had an outstanding request at setup. At the first keydown it was still pending in zero baseline bursts and one candidate burst.

The Windows comparison used Core `5d900606a3` and Autocomplete `6cab359` versus `778e9b6`, with the same driver, dependencies and 253 active packages. All timed windows used 12,000 rows, worker syntax, soft wrap, One Day themes, a 525 × 1276 CSS pixel viewport, scale 1, Node 24.24.0 and Electron 45.8.2. Idle callbacks were about 6.07 ms apart. Run each comparison in two fresh focused profiles with `--immediate`.

| Run | First version | Order         | Intervals (ms) | Modes        | Early misses before → after | All misses before → after |
| --- | ------------- | ------------- | -------------- | ------------ | --------------------------: | ------------------------: |
| 1   | Baseline      | js,py,ipy,js  | 12,8,20        | short,closed |                      19 → 6 |                   57 → 18 |
| 2   | Candidate     | py,ipy,js,py  | 12,8,20        | closed,short |                       8 → 5 |                   17 → 11 |
| 3   | Candidate     | ipy,js,py,ipy | 8,20,12        | short,closed |                       5 → 6 |                   13 → 10 |
| 4   | Baseline      | js,ipy,py,js  | 20,12,8        | closed,short |                       7 → 5 |                   10 → 16 |

The workspace lock excluded participating test runners. A process monitor excluded both versions of each typing and deletion pair that overlapped independent tests or benchmarks. That left 188 of 192 matched bursts. The tables use the 140 warm bursts (3,360 keys per version). The 48 first-visit bursts had 37 versus 36 early misses, 62 versus 46 total misses and maximum gaps of 60.65 versus 48.52 ms.

Editor timings below give **median / p95 / maximum** in ms for 840 keys per row and version.

| List        | Input     | Editor before       | Editor after        | Early misses | All misses |
| ----------- | --------- | ------------------- | ------------------- | -----------: | ---------: |
| 12 changing | Type      | 4.71 / 7.51 / 13.41 | 4.66 / 7.34 / 8.94  |      25 → 10 |    40 → 21 |
| 12 changing | Backspace | 5.40 / 8.16 / 14.60 | 5.14 / 7.94 / 10.53 |       12 → 9 |    51 → 22 |
| Closed      | Type      | 4.77 / 7.48 / 9.34  | 4.64 / 7.27 / 10.06 |        1 → 2 |      1 → 3 |
| Closed      | Backspace | 4.78 / 7.50 / 11.05 | 4.66 / 7.38 / 10.55 |        1 → 1 |      5 → 9 |

The candidate had 22 early misses versus 39 and 55 total misses versus 97. The median and p95 frame intervals held at 6.07 and 6.11 ms. Run 1 contributed most of the difference. Across runs 2–4 the counts were 20 → 16 early and 40 → 37 overall. Excluding pairs with sampled CPU use over seven logical processors during either burst or in the next 1.25 seconds left 134 warm bursts with 38 → 21 early misses and 94 → 53 overall.

For closed Backspace the median varied by run. It changed from 5.30 to 4.75, 4.71 to 4.71, 4.47 to 4.75 and 4.74 to 4.54 ms. Restricting the comparison to the 26 bursts with the same initial pending state gave 4.69 → 4.72 ms at the median and 7.46 → 7.41 ms at p95. The small differences do not establish a consistent latency change.

One 36.38 ms IPython gap accounted for five of the candidate's nine closed Backspace misses. It started at 48.48 ms. Only the estimated callback at 54.55 ms fell in the first 60 ms. The longest baseline gap in this case was 12.18 ms. Separate Chromium traces cannot identify the cause of the timed outlier.

A separate closed-list repeat used 12 ms intervals, JavaScript followed by IPython, and ten typing and deletion pairs per file in each fresh profile. Two comparisons in opposite orders gave 480 deletions per language and version. IPython missed no callbacks on either version. Its median moved from 4.38 to 4.33 ms and p95 from 7.06 to 7.09 ms. The longest candidate gap was 6.15 ms. The JavaScript median moved from 4.66 to 4.76 ms and p95 from 7.40 to 7.43 ms, with three versus one missed callbacks.

In the instrumented pass, closed Backspace entered popup input processing and queried inline availability 216 times each before the patch and zero times during the candidate bursts. Both versions notified observers of cancellations. Median inline scheduling time dropped from 0.05 to 0.01 ms. No popup rows were rendered during closed input.

The separate `--geometry --immediate --order py,ipy,js --intervals 12 --modes short,buffer,large,delayed,closed` pass found no unexpected openings, blanks, anchor jumps, wrong selections or missing descriptions across 1,286 open and 298 closed candidate frames. Changing labels widened the list by up to 58 CSS pixels. The word column moved by at most 0.11 CSS pixels on both versions.
