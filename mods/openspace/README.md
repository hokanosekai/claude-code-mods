# openspace

Every Claude Code session on this machine, and its subagents, drawn live in a pixel-art isometric office in your browser. One desk per session, subagents walk in when they start and leave when they finish, messages between agents fly across the room as paper planes. Sessions get a stable pseudo, sit in islands by git repo on a rug, walk to the bookshelf, the windows or a whiteboard by the tool they use, and take short coffee breaks when idle. Repos with several live sessions get their own floor, a session waiting on its subagents holds a meeting at a table, and the sky shows how much of your usage quota is left.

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
- tool names and their status, and one flag when a tool call failed or was refused (`ok: false`, never the error text)
- subagent types, with a description redacted and cut to 80 characters
- the repo name: the folder that holds the nearest `.git`, else the project folder name
- the plan quota windows (the 5 hour and 7 day ones): percent used and reset time, nothing else
- a one-line progress text of each running subagent (what it is doing), redacted and cut to 80 characters
- `SendMessage` target names
- an optional label: `OPENSPACE_LABEL`, or `CREW_SCOPE` when the crew mod is used

Never sent: prompts, tool input, tool output, file contents.

The progress text of a subagent is the model's own progress label. It is the one model-written text that leaves a session, and only to 127.0.0.1. It goes through the same redaction as every other string (secret shapes masked, control characters and line breaks removed) and is cut to 80 characters, so it can still show file names.

The session title is not shown: managed plugins can skip the classic session hooks that carry it. The panel shows the folder, then the pseudo.

A `SendMessage` to a name that matches no session flies out the door.

## In the room

- Pseudo: each session shows a name like "amber otter", derived from its session id, so it stays the same across reloads. Two live sessions with the same pseudo get `#2`.
- Islands: four islands of four desks. A new session sits in an island already used by its repo, else in an empty one, else anywhere free. The rug under an island takes its colour from the repo of the oldest session currently on that island.
- Moves: after 2 s of reading tools (Read, Grep, Glob, LS) an avatar goes to the bookshelf, after 2 s of web tools (WebFetch, WebSearch, browser MCP) to the windows, after 2 s of planning tools (TodoWrite, plan mode, tasks) to the whiteboard. It goes back to its desk 3 s after the last such tool. Subagents do the same with their own tool.
- Coffee: a session idle for 10 minutes (plus 0 to 5 minutes, stable per session) walks to the coffee machine for a 3 minute break, goes back to its desk, and does it again every 45 minutes while it stays idle. A session that works again returns to its desk at once.
- Subagents appear at their desk when they start and leave when they finish; they walk out with their session when it leaves.
- Subagent bubbles: above each subagent, the first 24 characters of its task.
- Looks: each avatar has its own hair, skin, accessory (glasses, headphones, beanie, beard) and top (tee, hoodie, shirt), derived from its session id. The top takes the colour of the model family (Opus purple, Sonnet blue, Haiku green, other grey). Subagents wear their session's colour, with a small chest badge in the repo colour.
- Walking and facing: avatars walk with a three-pose step, and turn their back to the room at the bookshelf, the windows and the whiteboard.
- Light: the windows and a sky behind the room follow your local time (night 21 to 6, dawn, day, dusk), with shadows under the furniture and the avatars. A small sun or moon chip in the header shows the phase.
- Desks: each desk keeps a few things on it (mug, plant, paper, sticky notes, lamp). The monitor shows code while a session edits, a terminal for Bash, a page for web tools, scrolling lines for other tools and a screensaver when idle. By night a typing avatar is lit by its screen and lamps turn on.
- Effects: a sparkle when a turn ends, confetti when it ran 10 minutes or more, a puff of smoke when a tool call failed. Page loads do not trigger them.
- Names: tags show on hover, for the selected session, for sessions waiting for permission, and for everyone while Alt is held. The selected session gets a light outline, its subagents a dimmer one.
- Floors: a repo with 2 or more live sessions gets its own floor, every other session sits on the shared floor 0. The floors follow the live session count at every change, and the floor key is the repo folder name, so two repos with the same folder name share a floor. A small building on the right edge has one slab per floor: the current one is yellow, a slab turns orange with a raised hand when a session there waits on a permission or just had a failed tool call, hover shows the repo and the session count, click goes there. PageUp and PageDown move one floor. A session that changes floor walks to the lift and comes out on the new floor.
- Meetings: a session that waits on a subagent (the `Agent` tool, with a live subagent) walks to a meeting table and sits at the head, its subagents sit around it. The shared floor has two tables, a repo floor one. Past 6 participants, or with no free table, the others stand around. Background subagents never start a meeting.
- Weather: the sky shows the quota of the most used window across the live sessions: clear under 50 %, cloudy from 50, rain from 75, storm from 90 (rain falls, lightning flashes now and then; reduced motion turns lightning off and slows the rain). A chip next to the brand shows the window, the percentage and the time to reset. A mod that cannot read the quota leaves the sky clear.
- Panel: the detail panel opens top left, move it by its title bar (it stays on screen and remembers where you left it), double-click the title bar to put it back.
- Debug: `?time=HH:MM` fixes the time of day (sky, light and wall clock), `?usage=<0..100>` forces the quota percentage (weather and chip), `?coffee=<seconds>` (1 to 600) replaces the 10 minutes, the other durations scale by the same ratio. They are page parameters only, the daemon never sees them.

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
- 16 desks, the rest go in a corridor list.
- Read only: the page cannot act on a session.
