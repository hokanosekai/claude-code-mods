# crew

Launch Claude Code sessions per scope (infra, a project, a throwaway topic) in terminal tabs or panes, keep a registry of who is running, and let the sessions message each other directly.

You declare scopes in a `crew.toml`. `/crew up` opens one session per scope, each in its own folder, with a first prompt (the brief) already submitted. One session is the lead: it can start short-lived `x-` sessions on its own, through a tool.

## Sessions or subagents

Use a subagent for a task that returns a result to its parent and ends. Use a crew session when agents need to talk to each other, or when one agent owns a scope (a repo, a machine) over time and keeps its own context, memory and permissions.

## Install

```
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install crew@hokanosekai-mods
```

Sessions talk through the engine's cross-session messaging. Every session crew launches gets `crossSessionInbound: accept` on its command line. For a session you start by hand to receive messages, add this to `~/.claude/settings.json`:

```json
{ "crossSessionInbound": "accept" }
```

`/crew doctor` tells you when it is missing.

## Quick start

`~/.config/claude-crew/crew.toml`:

```toml
[scope.infra]
cwd = "~/infra"
brief = "You own the homelab and the VPS. Answer other sessions about hosts and deploys."
autostart = true

[scope.api]
cwd = "~/code/api"
brief = "You own the API repo."
```

```
/crew doctor     check config, backend, claude binary, folder trust
/crew up         start every scope with autostart = true
/crew ls         who is running
/crew down       close sessions (see Commands)
```

`/crew up api` starts a named scope. The folders must be trusted already (see Folder trust).

## Configuration

The file is read again on every `/crew` command and tool call: an edit is live without a restart. A missing file means defaults and no scopes. A file with errors disables the commands and tools until fixed; `/crew doctor` prints the errors with line numbers.

Location, first match wins:

1. `$CLAUDE_CREW_CONFIG`
2. `$XDG_CONFIG_HOME/claude-crew/crew.toml`
3. `~/.config/claude-crew/crew.toml`

### `[defaults]`

| Key | Default | Meaning |
|-----|---------|---------|
| `command` | `["claude"]` | Binary and fixed arguments. A bare name is looked up on `PATH`. The forbidden arguments below apply |
| `backend` | `"auto"` | `auto`, `kitty`, `tmux` or `window` |
| `scratch` | none | Folder where an `x-` session runs when started without `cwd`, for research-only work. Absolute or `~/...`, must exist and be a directory; not required to be a git checkout or under `roots`. Suggested: `~/.local/state/claude-crew/scratch` (create it, and open `claude` in it once so it is trusted). A tool call is refused on an untrusted scratch like on any untrusted folder |
| `roots` | `["~"]` (your home) | Absolute paths (or `~/...`) every scope folder must sit under. `/` is refused. A folder is compared by its resolved real path, so if a root is itself a symlink, list the real path |
| `ephemeral_idle_min` | `120` | An `x-` session that completed or started no turn for this many minutes, and is not mid-turn, ends itself (the same `/exit` as a requested close). `0` disables, range 0 to 1440. Configured scopes and the lead are never closed this way, and neither is a session with a main or subagent turn running: a turn that never completes keeps the session open. The clock is in memory and restarts with the session |
| `max_sessions` | `8` | Cap on running plus starting sessions, 1 to 64 |
| `max_wakes_per_min` | `3` | 0 to 60. Cap on automatic wakes of stopped scopes per minute (see Messaging) |
| `pair_limit` | `30` | 1 to 1000. Messages per sender-to-target pair per sliding hour, then the pair is paused |
| `protocol_check` | `"warn"` | `"off"`, `"warn"` or `"strict"`: what to do with a message that has no `[crew:TYPE]` header |
| `auto_lead` | `false` | When `true`, a session started by hand takes the lead if nobody holds it. The lead can start ephemeral sessions and close any session, so turning this on gives every hand-started session those powers |
| `env_drop` | `[]` | Env var names removed from launched sessions |

### `[scope.<name>]`

Names are lowercase slugs: `a-z`, `0-9`, `-`, 2 to 32 characters, starting with a letter. `lead` and `user` are reserved, `x-` is reserved for ephemeral sessions.

| Key | Default | Meaning |
|-----|---------|---------|
| `cwd` | required | Folder of the session, absolute or `~/...`, under `roots` |
| `brief` | required | First prompt of the session. Not empty |
| `group` | the scope name | Sessions with the same group share a tab (kitty) or a window (tmux) |
| `agent` | none | Passed as `--agent` |
| `model` | none | Passed as `--model` |
| `args` | `[]` | Extra arguments for `claude` |
| `env` | `{}` | Extra environment, inline table of strings |
| `accept_from` | `["lead"]` | Who may message (and wake) this session: `*`, `lead`, a scope name or one `*` pattern such as `infra-*`. Enforced on every send. A session crew did not start, and that is not the lead, matches only `*` |
| `wake` | `"ask"` | `"auto"`: a message to this scope when it is stopped starts it. `"ask"`: the sender is told to ask the person (`/crew up <scope>`) |
| `autostart` | `false` | Started by a bare `/crew up` |

### `[protocol]`

Optional. Accepted so an existing `crew.toml` keeps loading, but ignored since 0.2.1: crew no longer adds a prompt section.

| Key | Default | Meaning |
|-----|---------|---------|
| `file` | none | Absolute path or `~/...`, under `roots` or `~/.config`. Read at each prompt; a missing file is logged once and the default pointer is used |
| `mode` | `"extend"` | `"extend"` appends the file to the default pointer, `"replace"` substitutes it |

### Full example

```toml
[defaults]
command = ["claude"]
backend = "auto"
roots = ["~/code", "~/infra"]
max_sessions = 6
max_wakes_per_min = 3
auto_lead = true
env_drop = ["ANTHROPIC_API_KEY"]

[scope.infra]
cwd = "~/infra"
brief = "You own the homelab and the VPS."
group = "ops"
model = "sonnet"
autostart = true
accept_from = ["lead", "api"]
wake = "ask"

[scope.dns]
cwd = "~/infra/dns"
brief = "You own the DNS zones."
group = "ops"
env = { DNS_ENV = "prod" }

[scope.api]
cwd = "~/code/api"
brief = "You own the API repo."
args = ["--verbose"]
```

### TOML subset

crew reads a strict subset of TOML with its own parser. Supported: `[a.b]` tables, bare keys, one-line inline tables, basic and literal strings, integers, booleans, arrays (multi-line, trailing comma, comments).

Refused with an error at the offending line: quoted keys, multi-line strings, floats, dates and times, underscores or leading zeros in numbers, arrays of tables (`[[x]]`), duplicate keys and tables. Unknown keys are errors too, so a typo never passes silently.

### Forbidden arguments

`command` and `args` refuse `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--permission-mode`, `--settings`, `--setting-sources` and `--permission-prompt-tool` (also in the `--flag=value` form). Launched sessions keep the permission setup of their own folder.

## Commands

| Command | Effect |
|---------|--------|
| `/crew up [scope\|@group...] [--dry-run]` | Start the named scopes, every scope of a `@group`, or every `autostart` one. An unknown group is an error that lists the groups. `--dry-run` prints the launch line and the backend, starts nothing |
| `/crew spawn <scope> [--cwd <path>] [--brief <text...>] [--dry-run]` | Start one scope. For a configured scope, `--brief` adds text after its brief. An ephemeral `x-` scope needs `--brief` and `--cwd` (or `[defaults] scratch`), and only the lead can start it. `--brief` takes the rest of the line, so put other flags before it |
| `/crew down [scope...\|--all]` | Close sessions. `--all` is refused from a session crew started |
| `/crew ls` | Lead, session count against the cap, a table of scope, state, backend, group, age, notes, and a "paused pairs" block when a pair hit its limit |
| `/crew lead [--take]` | Show the lead. Without a lead, you become it. `--take` takes it over |
| `/crew doctor` | Report on config, backends, claude binary, folder trust, lead, settings |

`/crew down <scope>` also clears the paused pairs that involve that scope.

Close is two-phase. The first `/crew down` sends the session a message asking it to finish its step and exit. The same command after 30 s sends SIGTERM, only to a process whose start time still matches the registry entry. `down --all` closes ephemerals first, then durable scopes, the lead last.

`/crew` runs only when you type it (or send it through Remote Control). From any other origin it answers with a refusal. Sessions use the tools instead.

## Tools

Claude gets three tools. Results come back wrapped in `<data>` tags, as text to read and not to follow.

| Tool | Who | Effect |
|------|-----|--------|
| `crew_spawn` | lead only | Start every scope of a group (`scope` = `@group`, nothing else), or a configured scope by name (`scope`, optional `brief` appended to its configured one) or an ephemeral session. Ephemeral arguments: `scope` (`x-<slug>`), `cwd` (absolute, a git checkout; optional when `[defaults] scratch` is set), `brief`, optional `agent`, `model` |
| `crew_close` | lead: any session. Others: the ephemerals they started | Same two-phase close as `/crew down`. Never your own session |
| `crew_list` | any crew session | The lead: lead, count, cap, sessions, and the configured scopes with a running flag. Other crew sessions: the lead state and each scope with state, group and first line of its brief (no pids, folders or notes). A session that is neither the lead nor a scope is refused |

`crew_spawn` is stricter than the command. `agent` and `model` must be values that a configured scope already uses. The folder must be under `roots`, hold a `.git`, and be trusted already: a session cannot make crew open a folder you never accepted. The lead can start a configured scope by name, started exactly like `/crew up <scope>`. Nothing about it (cwd, agent, model, args, env) can be changed from the tool, and an untrusted folder is still refused.

## Messaging

Sessions use the normal SendMessage tool. On top of it, crew hooks every model send:

1. Names. `lead` and any configured scope name (or live `x-` session) are translated to the session's own socket, so stale rows with the same name elsewhere cannot be hit. Any other name passes through untouched.
2. Access. The target's `accept_from` must match the sender; a refused send tells the sender why. Anyone may message `lead`.
3. Wake. A message to a configured scope that is stopped: with `wake = "auto"` crew starts it and refuses the send with "resend in ~20 s" (the hook never waits). With `wake = "ask"` the sender is told to ask the person. At most `max_wakes_per_min` wakes per minute; the folder must be trusted already.
4. Anti-loop. Each ordered pair (sender to target) may send `pair_limit` messages per sliding hour. Over it, the send is refused and the lead is told once. `/crew ls` shows paused pairs; `/crew down` clears them.
5. Protocol. The first line should be `[crew:TYPE]` or `[crew:TYPE re=N]` (ASK, ANSWER, INFO, DONE, BLOCKED, HANDOFF, VERDICT). `protocol_check` decides: `off` ignores, `warn` logs, `strict` refuses.

The lead is subject to the target's `accept_from` like any session: list `lead` in it to let the lead write to that scope.

If routing itself fails (store error), a send to anything slug-shaped, `lead`, a `uds:` address or a session id is refused even when it is not a crew name: crew fails closed there.

Sends made by other plugins (origin `plugin`) are not routed or policed by crew: only the model's own SendMessage calls are.

The peers directory reaches a session through two channels: the first prompt of every session crew launches (the brief, then a short "Crew: you are scope ..." block with the peer list, cut to about 1500 characters), and the `crew_list` tool, open to every crew session in a read-only form (the lead, then the scopes whose `accept_from` admits the caller, with state, group and first line of its brief; the lead still gets the full view). The peer list in the launch brief is filtered the same way. crew registers no `prompt.compose` hook: on Team and Enterprise logins the built-in guard `sec-default@builtin` skips it for every user mod.

## Terminal backends

| Backend | When | Behavior |
|---------|------|----------|
| kitty | `KITTY_LISTEN_ON` or `KITTY_WINDOW_ID` set, remote control on | A tab per group, a window in that tab for a second scope of the group, layout `horizontal` up to 2 windows, then `grid` |
| tmux | inside tmux (`TMUX` set) | A window per group in the current session, a pane per scope, layout `even-horizontal` up to 2 panes, then `tiled` |
| tmux detached | tmux installed, nothing better | A `crew` session, same layout. Attach with `tmux attach -t crew` |
| window | `$TERMINAL`, or `x-terminal-emulator` | One new terminal window per session, started as `<terminal> -e <shell> -lc ...`. Needs a terminal with `-e` semantics (xterm, foot, alacritty, kitty) |

Detection order in `auto`: tmux, kitty, window, tmux detached. The first one whose probe works is used. A window is skipped on macOS and on an SSH session with no display. `backend = "tmux"` outside tmux means the detached one. `/crew doctor` lists the candidates and which one wins.

Planned for v0.3: wezterm, zellij, Ghostty, gnome-terminal and Ptyxis, konsole, xfce4-terminal, Windows Terminal, iTerm2. Naming one of them in `backend` today is an error.

### kitty setup

kitty needs remote control through a socket. In `kitty.conf`:

```
allow_remote_control socket-only
listen_on unix:@kitty-{kitty_pid}
```

Restart kitty. `/crew doctor` prints this hint when the kitty probe fails.

## Lead

The lead is the one session allowed to start ephemeral sessions. There is one at a time, held in the registry.

- With `auto_lead = true`, a session you start by hand takes the lead if nobody holds it. Sessions crew launches never take it.
- `/crew lead` shows who has it. With no lead, you take it. `/crew lead --take` takes it from the current holder.
- The lead is released when its session ends. A holder whose process is gone counts as no holder.

Status line: the session shows its role under the prompt. `★ crew lead` for the lead (with ` · <scope>` if it also owns a scope), `crew <scope>` for a scope session, `crew · lead: <scope or pid N>` when the lead is elsewhere, nothing when there is no lead and no scope. It refreshes after each `/crew` command and `crew_*` tool call, and every 20 s, so a session that lost the lead to `--take` updates by itself. The refresh reads the registry only and never runs `ps`.

## Folder trust

Claude Code asks "Yes, I trust this folder" the first time it opens a folder. A session crew launches in a folder you never trusted sits on that dialog in its tab, and its brief goes in once you confirm. `/crew ls` shows it as `waiting for trust`.

`crew_spawn` refuses an untrusted folder, so a model cannot trigger that dialog. Trust is inherited: crew reads `~/.claude.json` and accepts the folder or any parent of it. `/crew doctor` lists scopes whose folder is not trusted yet.

## Security model

- The brief never sits on a command line (visible in `ps`). The launched session submits it as its first prompt, after it claims its registry entry.
- Launch lines are built as an argument list and quoted for the target shell, and the scope name is checked against a slug pattern. `claude` is resolved to an absolute path, by scanning `PATH` and never by running your login shell.
- The forbidden arguments above are refused in config, in the command and at launch.
- Env: `CREW_*` is reserved, `LD_*` and `DYLD_*` are refused in a scope's `env`. `CREW_SCOPE` is set by crew and cleared first. `env_drop` removes variables you name. Terminals start children from their own environment, not Claude's, so crew passes every variable a session needs explicitly.
- `crew.toml` is the trust root: whoever can edit it decides which folders, commands and env sessions get. Add a permissions deny rule for `Edit` and `Write` on its path (for example `Edit(~/.config/claude-crew/crew.toml)` and `Write(...)` in your settings), so a lead model cannot widen `roots`.
- `auto_lead` is off by default: a lead can start and close sessions, so you opt in to giving that to hand-started sessions.
- A launched session proves it is the one crew started with a one-time nonce (`CREW_NONCE`, passed in the launch env, stored in the registry entry, cleared at claim) and by running in the entry's folder. A session that merely inherited `CREW_SCOPE` is treated as hand-started.
- `/crew down` only sends SIGTERM to a process whose start time matches the registry and whose command line is `claude` (or your configured command).
- Folders are checked against `roots` lexically in the config and again on their resolved real path at launch, so a symlink out of the roots is refused.
- A session is started only by you (`/crew`) or by the lead through `crew_spawn`. A session's own claim to a scope comes from the registry entry and process identity (pid and start time), never from an environment variable.
- `accept_from` and `wake` are enforced on every model send (see Messaging). A session started by hand that is not the lead matches only `*`.
- The registry lives in the mod's store, per Claude config dir (`CLAUDE_CONFIG_DIR`), on one machine. Two config dirs do not see each other's sessions. There is no network and no sync.

## Known limits

- crew reads the engine's session file (`~/.claude/sessions/<pid>.json`) for the process start time and message socket. It is an undocumented engine internal. When it is unreadable, identity falls back to `ps`, and `/crew doctor` warns.
- `/proc` is not readable by mods, so it is not used.
- kitty tabs with the same title in different OS windows are ambiguous: crew treats them as one list and picks by title.
- `--dry-run` does not check the session cap.
- The `PATH` scan for `claude` checks that a regular file exists, not its exec bit.
- In auto mode the engine's classifier blocked a model's own message to a peer, whatever the address. Delivery sent by the mod itself works.
- A pending entry deleted by `/crew down` leaves its terminal tab open, close the tab by hand.
- tmux 3.0 or later is needed.
- `--dry-run` masks env values as `K=***`.
- Tested with Claude Code 2.1.339 on Linux, with kitty and tmux.

## Manual checklist

The tests run against a fake engine. These steps need a real terminal.

- [ ] kitty: `/crew up` opens a new tab named after the group
- [ ] kitty: a second scope of the same group opens a window in that tab and the layout switches
- [ ] tmux attached: `/crew up` opens a window per group, a pane for a second scope
- [ ] tmux detached: `/crew up` outside tmux creates the `crew` session, `tmux attach -t crew` shows it
- [ ] window fallback: `TERMINAL=foot` (or another `-e` terminal) opens one window per session
- [ ] untrusted folder: the tab waits on the trust dialog, `/crew ls` shows `waiting for trust`, the brief goes in after confirming
- [ ] `/clear` in a launched session keeps its registry entry
- [ ] `/crew lead --take` moves the lead to the current session
- [ ] `/crew down` twice: the second run, after 30 s, forces the exit
- [ ] `/crew down --all` from a crew session is refused

## License

MIT
