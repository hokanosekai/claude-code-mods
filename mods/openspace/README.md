# openspace

Every Claude Code session on this machine, and its subagents, drawn live in a pixel-art isometric office in your browser. One desk per session, subagents walk in when they start and leave when they finish, messages between agents fly across the room as paper planes.

Two parts: a small mod in each session that sends metadata to a local daemon (`openspaced`, Bun, 127.0.0.1:7477), and a page served by that daemon.

## Install

```
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install openspace@hokanosekai-mods
```

Then install the daemon. It needs Bun (found through `mise which bun`, then `PATH`) and systemd `--user`:

```
bash ~/.claude/plugins/cache/hokanosekai-mods/openspace/<version>/install.sh
```

The script copies the daemon, builds the page into `~/.local/share/openspace`, writes `~/.local/bin/openspaced` and a user unit, starts it, and prints a pairing link. Open that link once in your browser. Run the script again after a mod update or a Bun upgrade.

`CLAUDE_CONFIG_DIR` and `OPENSPACE_PORT`, if set when you run the script, are written into the unit and the `openspaced` wrapper so the daemon, `openspaced pair` and the mod agree. To change the port: set the plugin option `port` and re-run the script with `OPENSPACE_PORT=<n>`.

## What leaves the session

Sent to the daemon, on your machine only:

- project folder name, session id
- model names (session and subagents)
- session cost, context tokens and context window
- tool names and their status
- subagent types, with a description redacted and cut to 80 characters
- `SendMessage` target names
- an optional label: `OPENSPACE_LABEL`, or `CREW_SCOPE` when the crew mod is used

Never sent: prompts, tool input, tool output, file contents.

A `SendMessage` to a name that matches no session flies out the door.

## Security

- The daemon listens on 127.0.0.1 only.
- The token lives in `~/.claude/openspace/token` (`CLAUDE_CONFIG_DIR` if set), mode 0600.
- Pairing swaps the token for a cookie: HttpOnly, SameSite=Strict.
- The Host header is checked. No CORS headers. The page ships with a CSP.
- `/openspace` prints the daemon status and never the token, since command output can reach the model.

## Usage

`/openspace` shows whether the session reaches the daemon. To get a page link at any time, run `openspaced pair` in a terminal.

## Uninstall

```
systemctl --user disable --now openspaced
rm -rf ~/.local/share/openspace ~/.local/bin/openspaced ~/.config/systemd/user/openspaced.service ~/.claude/openspace
systemctl --user daemon-reload
```

Then `/plugin uninstall openspace`. The paths above are the defaults: `XDG_DATA_HOME`, `XDG_CONFIG_HOME` and `CLAUDE_CONFIG_DIR` move them.

## Limits

- Local only. No remote machines, no sync.
- 12 desks, the rest go in a corridor list.
- Read only: the page cannot act on a session.
