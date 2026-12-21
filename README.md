# claude-code-mods

Mods for Claude Code: small plugins built on the mods API, listed in one marketplace.

Requires Claude Code 2.1.339 or later. The mods API can change between releases, and the mods are only tested against that version.

## Install

```
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install <name>@hokanosekai-mods
```

The shell equivalents are `claude plugin marketplace add hokanosekai/claude-code-mods` and `claude plugin install <name>@hokanosekai-mods`.

## Mods

| Mod | What it does |
|---|---|
| [better-line](mods/better-line/README.md) | One status line above the prompt: repo and branch, model and effort, context, 5-hour and 7-day plan usage, session cost. |
| [account-switch](mods/account-switch/README.md) | Switch the logged-in Claude account of a config dir with saved profiles: `/account save`, `/account use`. |
| [remind](mods/remind/README.md) | Dated reminders Claude keeps in context until done: per project or global, with lead time, recurrence, a side panel and a status line. |
| [android-adb](mods/android-adb/README.md) | Inspect and control Android apps through bounded ADB tools: devices, logs, UI tree, screenshots, taps, recordings, deploy. A Bash guard asks before raw device commands. |

openspace (live isometric office of your Claude Code sessions) moved to its own repo and marketplace: [hokanosekai/openspace](https://github.com/hokanosekai/openspace).

## Security

- better-line: reads git state through `$.vcs`, no writes, no network.
- account-switch: swaps credentials files locally inside the config dir, no network. Details: [its README](mods/account-switch/README.md#files-it-touches).
- remind: writes `<configDir>/reminders.json` and corrupt copies, registers six tools, auto-allows them through `tool.check`, and guards done, update and delete with an in-code confirmation. Limits: [its README](mods/remind/README.md#what-the-guard-does-not-cover).
- android-adb: runs `adb` and optionally `scrcpy` on the local machine against connected devices. Actions that change a device ask first, and a Bash guard denies or asks on raw `adb`/`fastboot` commands. The guard is a text classifier, not a sandbox. Details: [its README](mods/android-adb/README.md#behavior-and-limits).

## Credits

better-line is a fork of `usage-meter` by Hamza Zafar, from [hamzafer/claude-code-mods](https://github.com/hamzafer/claude-code-mods) (MIT). Its original `LICENSE` is kept in `mods/better-line/`.

## License

MIT. Each mod carries its own `LICENSE`.
