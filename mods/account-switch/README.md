# account-switch

Switch the logged-in Claude account of a config dir by swapping credentials profile files, without leaving the session.

## Install

```
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install account-switch@hokanosekai-mods
```

## What it does

Profiles are copies of `<configDir>/.credentials.json` stored in `<configDir>/accounts/<name>.json`; the active name lives in `accounts/.active`. `/account use` swaps the live credentials for a profile, so the next request goes out on that account. The mod never prints credential content: messages carry profile names and error codes only.

The active profile shows in the status line as `acc <name>` (set at session start and after `save`/`use`; nothing is shown when no profile is active).

## Commands

- `/account`: show the active profile and the list of profiles.
- `/account save <name>`: copy the current login into profile `<name>` and mark it active.
- `/account use <name>`: save the live credentials back into the active profile (keeps the rotated refresh token), then switch to `<name>`.

Names: 1 to 32 characters of `a-z`, `0-9`, `-`.

## Files it touches

`<configDir>` is `CLAUDE_CONFIG_DIR`, or `~/.claude` when unset.

| File | Read | Written |
|---|---|---|
| `<configDir>/.credentials.json` | on `save` and `use` | on `use` (replaced by the target profile, via a temp file and a rename) |
| `<configDir>/accounts/<name>.json` | on `use`, and to list profiles | on `save`, and on `use` (the active profile is refreshed first) |
| `<configDir>/accounts/.active` | at session start and on every command | on `save` and `use` |

Also written: `<configDir>/accounts/<name>.json.tmp` and `<configDir>/.credentials.json.tmp`, the temp copies of a swap (renamed over the target, removed on failure). It lists `<configDir>/accounts/` to show the profiles, stats `.credentials.json` to detect a concurrent change, and reads the env variables `CLAUDE_CONFIG_DIR` and `HOME` (no env writes). Nothing else is read or written.

The mod sets no file mode: new files inherit the engine default, so check the permissions of `accounts/` and its profiles yourself. A crash in the middle of a swap can leave a `.tmp` file holding a full copy of a credentials file; delete it by hand.

The mod makes no network request and sends no file anywhere: it only copies files inside `<configDir>`. Credential content is never printed or logged, messages carry profile names and error codes only. Profile files hold the same secrets as `.credentials.json`, so keep `<configDir>/accounts/` as private as the login file itself.

## Flow

1. `/login` with your work account, then `/account save work`.
2. `/login` with your personal account, then `/account save personal`.
3. `/account use work` (or `personal`) to swap whenever you want.

## Security

This mod handles login credentials. Read `hooks/switch.ts` before you install it; it is short. Do not commit `<configDir>/accounts/` anywhere.

## "Session belongs to another account" prompt

After a switch, Claude Code 2.1.339 may ask about resuming a session that belongs to another account:

- **Copy**: the conversation is copied; the original stays on its own account.
- **Continue, don't ask again**: the history is sent to the new account.

Pick according to whether that history may go to the other account.

## Caveats

- All sessions on the same config dir switch together: the credentials file is shared.
- Keep backups of your credentials and profiles. A write that fails midway may leave the live file partly written; the previous copy is in the active profile.
- A switch is refused if the live file changes during it (for example a token refresh): run it again.
