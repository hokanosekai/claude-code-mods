# better-line

One status line above the prompt in Claude Code: repo and branch, model and effort, context, 5-hour and 7-day plan usage with reset countdowns, session cost.

```
⎇ dotfiles · main*   opus 5.5 · medium   ctx ▅▁▁▁ 14%   5h ▄▁▁▁ 10% ↻2h45   7d ███▄ 86% ↻1d20   $0.30
```

Tested with Claude Code 2.1.339 through the engine's test kit (`claude plugin test`, clock and session mocked).

## Requirements

- Claude Code 2.1.339 or later (the mod API can change between releases).
- A terminal or desktop surface that draws the `AbovePrompt` band.
- `git` repository for the repo segment; a Claude subscription for the 5h and 7d segments.

## Install

```
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install better-line@hokanosekai-mods
```

For local development, run this from the repository root to load the plugin directory for one session:

```sh
claude --plugin-dir ./mods/better-line
```

## Segments

| Segment | Source | Hidden when |
|---|---|---|
| `⎇ repo · branch`, `*` when files are modified | `$.vcs.detect`, `$.vcs.diff` | outside a repository, or the call fails |
| `model · effort` | `$.session.model()`, `turn.step` | no model; the effort is left out while unknown |
| `ctx` bar and percent | `session.measure`, `$.session.usage()` | no reading yet |
| `5h` bar, percent, `⚠` time to the limit, `↻` countdown | `$.session.usage()` rate limits | no subscription, or the window is past its reset; the `⚠` part shows only with a projection (see below) |
| `7d` bar, percent, `↻` countdown | same | same |
| `$` session cost | `$.session.usage()` | zero or unknown |

The context bar is green under 50 %, yellow under 80 %, red beyond. The 5h and 7d bars turn yellow at 75 % and red at 90 %. Countdowns read `45m`, `2h45`, `1d20`. The cost is an estimate, not the bill.

### Time to the 5h limit

`5h ▄▁▁▁ 62% ⚠1h10 ↻2h45` reads: at the recent pace the window reaches 100 % in 1h10, before it resets in 2h45. The pace is the slope of the 5h percent over the readings of the last 30 minutes (taken at each turn end and measurement); it needs at least 5 minutes of history and a rising percent, and there is no fallback to a window average. The `⚠` part shows only when the projected time falls before the reset. It is yellow, red under 30 minutes. A new reset time or a lower percent starts the history over.

A detached head shows the short revision in place of the branch. The dirty marker counts untracked files; where the engine refuses the diff (sandbox, linked worktree), the repo shows without `*`.

### Effort

Claude Code has no `$.session.effort()`. The only place a mod can read the effort of the main conversation is the `effort` field of `turn.step`, so the level appears after the first model request of a session. Before that, and on a model that takes no effort setting, the line shows the model alone. A subagent's requests are ignored.

## Narrow terminals

When the line does not fit, parts drop in this order: 7d, cost, effort, repo name (the branch stays), 5h limit projection (`⚠`), 5h countdown. The context and the branch never drop; past that the terminal truncates the line.

## Refresh

Everything is recomputed at `session.start` and at the end of each turn of the main conversation. A measurement (`session.measure`) updates context, windows and cost as it arrives, and a read that started before a newer one of the same fields (a slow load under a pulse or a measurement) is dropped, never written over it. Every 30 seconds the git state is read again (not outside a repository, until the next turn end or a folder change; a read that failed is retried at the next pulse, and a pulse starts only once the previous one is done) and the countdowns are redrawn. The effort is cleared at each `session.start`, so a hot reload of the mod mid-session also resets it until the next model request.

## Robustness

The mod makes no network request and writes no file. It reads git state through `$.vcs` (detect and diff), the session (cwd, model, usage) and the clock, and keeps its own state in the engine (`better-line.snapshot`, `better-line.tick`, `better-line.effort`, `better-line.samples`: the 5h readings of the last 30 minutes, capped at 120). Each source is read on its own; a failing one is written once to the debug log, not at every refresh. A source that rejects or has no data hides its segment and nothing else; the line disappears only when no segment has a value. Context, 5h, 7d and cost share one `$.session.usage()` reading, so they hide together if it fails. No hook blocks or rewrites an event: the mod observes and draws, and an error inside its own handlers leaves the host result untouched.

## Differences from usage-meter

- Added: repo and branch, model and effort, context, dirty marker, 30 s refresh, drop order.
- Removed: the band order file (`AbovePromptList` and `claude-code-mods/bands.json`), toasts at 90 %, the `spend_limit` window.
- Changed: 4-cell bars, `↻` countdowns, the 5h and 7d windows always show their reset.

## Credits and license

Fork of `usage-meter` by Hamza Zafar, from [hamzafer/claude-code-mods](https://github.com/hamzafer/claude-code-mods) (`mods/usage-meter`), starting at commit `22f830d295087fbd678098b6d0c255ccd67895de`. MIT license; the original `LICENSE` file is kept unchanged in this directory.
