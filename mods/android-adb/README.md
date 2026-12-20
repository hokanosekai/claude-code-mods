# android-adb

Inspect and drive an Android app through ADB from Claude Code: devices, app state, logs, UI tree, screenshots, taps by element, key events, private files, device state, deploy. Every device-mutating action is confirmed; UI actions can be approved once per session. The read-only tools were checked against a real Android 13 device through a headless session, and the `/adb` pane through the engine's test kit. The offline suite (`claude plugin test`, no device needed) covers the rest.

Related: [android-adb-mcp](https://github.com/hokanosekai/android-adb-mcp) is the standalone MCP server version of these tools.

## Requirements

- A Claude Code release with the mod API (the API can change between releases).
- Android Debug Bridge (`adb`) on `PATH`, or `adb_path` set to its executable.
- At least one connected and authorized Android device or emulator. Wi-Fi devices are supported when listed by ADB.
- Optional: ImageMagick (`magick` or `convert`) on the host for the reduced screenshot copy; `sqlite3` on the host to read pulled databases.
- Optional: `scrcpy` 2.0 or later on the host for `adb_scrcpy_record*` (`pacman -S scrcpy`, `apt install scrcpy`, `brew install scrcpy`); `ffprobe` (ffmpeg) to validate the MP4 and read its duration.
- `adb_pull_app_file`, `adb_list_app_files`, `adb_read_app_file` and `adb_app_process` need a debuggable app (`run-as`).

## Install

```sh
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install android-adb --marketplace hokanosekai/claude-code-mods
```

The `android-adb@hokanosekai-mods` form works too:

```sh
/plugin install android-adb@hokanosekai-mods
```

From the shell: `claude plugin marketplace add hokanosekai/claude-code-mods`, then `claude plugin install android-adb@hokanosekai-mods`.

For local development, load the plugin directory for one session:

```sh
claude --plugin-dir ./mods/android-adb
```

Options, in `/plugin` under Installed → android-adb → Configure options:

| Option | Default | Purpose |
|---|---:|---|
| `adb_path` | `adb` | ADB executable. |
| `default_serial` | empty | Preferred authorized device serial, used when no selection is stored. |
| `logcat_lines` | `200` | Maximum lines in a logcat snapshot. |
| `output_max_chars` | `8000` | Maximum returned output size. |
| `app_id_override` | empty | Application ID when Gradle cannot be resolved statically. |
| `live_capture_ms` | `1000` | Interval of the live screen capture in the pane's Application view, 500 ms minimum. |

## Use

Run `/adb` to open the device and app panel. Select a device, then an application: the detected Gradle variants come first, and the user-installed packages of the device appear behind the filter field (type part of the package name). The list is capped at 64 entries because the terminal Select refuses more; a line tells how many packages the filter hides. The panel has device, app and logs views and survives a plugin reload. Panes are unavailable in VS Code and `claude -p`; the tools remain available there when you pass `serial` and `package`.

The Application view is live: every `live_capture_ms` (1 s by default) the screen of the selected app is captured into one fixed file and redrawn, sized to the device's aspect ratio and to the rows left in the pane; the UI tree is read every third capture and drawn beside the screen as a collapsible tree (press a node to fold or unfold it, `r` re-reads it, `v` pauses the live view). The capture stops while another app has the focus, when you leave the view, and when the pane closes. Each tick is two to three adb calls, so a slower link may want a larger interval.

Target resolution for every tool: explicit argument, then the session selection, then the selection persisted for this repository, then `default_serial` / the single Gradle application id. Several candidates and no selection: the tool returns the choices instead of guessing.

### Tools

Every tool accepts an optional `serial`; app tools accept an optional `package`.

| Tool | What it does | Arguments | Confirmation |
|---|---|---|---|
| `adb_list_devices` | Connected devices and their ADB state. | — | no |
| `adb_inspect_device` | Model, Android version, SDK. | — | no |
| `adb_inspect_app` | Installed, PID, launcher activity. | `package` | no |
| `adb_device_status` | Battery (level, temperature, readable status, plugged), screen (awake, locked, `userRotation` locked vs `displayRotation` shown, stay-on), wifi and mobile data, free space on `/data`, device time. | — | no |
| `adb_app_process` | PID, RSS, VmSize, threads (`/proc`), total PSS (`dumpsys meminfo`), free `/data`. | `package` | no |
| `adb_wait_device` | Waits for the selected serial to be authorized again after a replug (120 s max). | `timeoutMs`, `intervalMs` | no |
| `adb_logcat` | Recent snapshot filtered by PID, optional filterspecs and minimum level. | `lines`, `level`, `tags` (`["MyApp:V","*:S"]`), `tag`, `pidFilter` | no |
| `adb_logcat_wait` | Polls the snapshot until a regex matches (120 s max). Replaces `until … grep` loops. | `pattern`, `timeoutMs`, `intervalMs`, `level`, `tags`, `pidFilter` | no |
| `adb_logcat_follow` | Starts, reads or stops a continuous capture, 500-line buffer. | `action`, `tags`, `tag`, `lines` | no |
| `adb_clear_logcat` | Clears the device buffers. | — | yes |
| `adb_get_ui_tree` | Compact node-per-line projection of the foreground app: class, id, text, desc, bounds, `center=(x,y)` on clickable nodes. | `filter` (regex on lines) | no |
| `adb_wait_for` | Waits for a node (text, desc, id) to appear, or to vanish with `gone` (60 s max). | `text`, `desc`, `id`, `exact`, `gone`, `timeoutMs` | no |
| `adb_capture_screen` | PNG of the foreground app in a private temp dir, plus a reduced copy when ImageMagick exists. | `scale` (0.4 default) | no |
| `adb_tap_element` | Finds a node by text, desc or id and taps its centre. | `text`, `desc`, `id`, `exact`, `index`, `allowSystemUi` | yes, session possible |
| `adb_tap` | Tap at pixel coordinates. | `x`, `y`, `allowSystemUi` | yes, session possible |
| `adb_key` | One key from the whitelist: BACK, HOME, MENU, ESCAPE, ENTER, TAB, DEL, FORWARD_DEL, WAKEUP, APP_SWITCH, SPACE, DPAD_*, MOVE_HOME, MOVE_END, PAGE_UP, PAGE_DOWN. | `key`, `allowSystemUi` | yes, session possible |
| `adb_swipe` | Swipe by direction and screen fraction, or explicit coordinates. | `direction`, `distance`, `durationMs`, `x1`…`y2` | yes, session possible |
| `adb_input_text` | Types text in the focused field (printable ASCII; `transliterate` converts accents). | `text`, `transliterate`, `allowSystemUi` | yes, session possible |
| `adb_read_app_file` | Reads a private text file through `run-as`. | `path` | yes |
| `adb_list_app_files` | `ls -la` of a private directory. | `dir` | no |
| `adb_pull_app_file` | Copies a private file to a local temp dir, binary included; a SQLite base comes with `-wal` and `-shm`. 64 MiB per file. | `path`, `sqliteSidecars`, `maxBytes` | yes, session possible |
| `adb_install_apk` | `adb install -r` of an APK inside the current repository. | `path` | yes |
| `adb_launch_app` | Launches the launcher activity. | — | no |
| `adb_stop_app` | `am force-stop`. | — | yes, session possible |
| `adb_deploy` | Install the debug APK of the repo, clear logcat, launch, optionally start the follow: one confirmation. Never runs gradle. | `apk`, `launch`, `clearLogcat`, `follow`, `tags` | yes |
| `adb_set_screen` | Keep the screen on over USB, force rotation (auto, portrait, landscape). Initial values restored at session end or with `restore`. | `stayAwake`, `rotation`, `restore` | yes |
| `adb_set_connectivity` | Wifi and mobile data on or off (offline tests). Initial values restored at session end or with `restore`. | `wifi`, `data`, `restore` | yes |
| `adb_screenrecord` | Records the app's screen (MP4, 1 to 180 s), blocks until the end, pulls the file into a private local temp dir and deletes the device copy. Same foreground gate as `adb_capture_screen`. | `durationSec` (15), `bitRate`, `size` (`WxH`), `allowSystemUi` | yes, session possible |
| `adb_screenrecord_start` | Same gates and parameters, but starts the recording detached on the device and returns a `handle`. One active recording per device. | `durationSec`, `bitRate`, `size`, `allowSystemUi` | yes, session possible |
| `adb_screenrecord_stop` | Stops the recording (SIGINT, so the MP4 is finalized), pulls it, deletes the device copy. Without `handle`, takes the only active one. | `handle` | no |
| `adb_scrcpy_record` | Records the app's screen with scrcpy on the host (MP4, 1 to 600 s), blocks until the end, validates the file and returns its local path, size and duration. Works without the device's `screenrecord`. Same foreground gate. | `durationSec` (15), `maxFps` (60), `bitRate` (`16M`), `maxSize`, `audio` (false), `allowSystemUi` | yes, session possible |
| `adb_scrcpy_record_start` | Same gates and parameters, but starts scrcpy detached on the host and returns a `handle` once it is confirmed running. One active recording per device. | same | yes, session possible |
| `adb_scrcpy_record_stop` | Stops scrcpy with SIGINT (the MP4 is finalized), waits for it to exit, checks the file (size, ffprobe) and returns its path. Without `handle`, takes the only active one. | `handle` | no |
| `adb_demo_mode` | Clean status bar (clock 9:41, battery 100 %, full wifi and mobile signal, no notification) through the systemui demo mode. `enter` sets the global `sysui_demo_allowed` to 1 and sends the broadcasts; `exit` leaves the mode and puts `sysui_demo_allowed` back to its previous value. | `action` (`enter` \| `exit`) | yes, every call |

### Raw adb to tool

What the model used to type, and the tool that replaces it:

| Raw command | Tool |
|---|---|
| `uiautomator dump` + `cat ui.xml` + grep bounds | `adb_get_ui_tree` (`filter`), `adb_tap_element`, `adb_wait_for` |
| `input tap X Y` | `adb_tap_element`, `adb_tap` |
| `input keyevent 4` / `111` | `adb_key BACK` / `ESCAPE` |
| `input swipe …` | `adb_swipe` |
| `input text …` | `adb_input_text` |
| `logcat -d -v time -s A:V B:I` | `adb_logcat` with `tags` |
| `until adb logcat -d \| grep -q X; do sleep; done` | `adb_logcat_wait` |
| `logcat -v time … > file &` | `adb_logcat_follow` |
| `run-as pkg cat databases/x.db` (+ `-wal`, `-shm`) | `adb_pull_app_file` |
| `run-as pkg ls` | `adb_list_app_files` |
| `dumpsys battery`, `df -k /data`, `settings get …` | `adb_device_status` |
| `pidof`, `/proc/<pid>/status`, `dumpsys meminfo` | `adb_app_process` |
| `install -r … ; logcat -c ; am start …` | `adb_deploy` |
| `svc power stayon`, `settings put … rotation`, `cmd window user-rotation` | `adb_set_screen` |
| `svc wifi`, `svc data` | `adb_set_connectivity` |
| `wait-for-device` | `adb_wait_device` |
| `screencap -p` + `magick -resize` | `adb_capture_screen` (`scale`) |
| `screenrecord` + `pull` + `rm` | `adb_screenrecord`, `adb_screenrecord_start` / `adb_screenrecord_stop` |
| `scrcpy --record=…` | `adb_scrcpy_record`, `adb_scrcpy_record_start` / `adb_scrcpy_record_stop` |
| `settings put global sysui_demo_allowed`, `am broadcast -a com.android.systemui.demo` | `adb_demo_mode` |

## Behavior and limits

- Every operation targets an explicit serial. No free-form ADB shell tool exists.
- **Focus gate.** UI tree, screenshots, taps, keys, swipes and text input run only when `package` owns the focused window, checked before the dialog and again right before the action. `allowSystemUi` also accepts a system window the app opened (document picker, permission controller, intent resolver, system UI); those actions always ask. The focused package is read from the full `dumpsys window` (`mCurrentFocus`, `mFocusedApp`, `topResumedActivity` fallback), 4 MiB and 3 s bounds. `dumpsys window windows` is not used: on some OEM builds it carries no focus line.
- **Session approval.** The confirmation of a tap, key, swipe or text offers "Yes, for this session"; later actions on the same serial and package skip the dialog. The approval never covers another package, a system window, or a different device. `adb_pull_app_file` has its own session approval. HOME, WAKEUP and APP_SWITCH need no focus.
- **Restored state.** `adb_set_screen` and `adb_set_connectivity` record the initial settings of the device the first time they change them and put them back at session end, or at once with `restore=true`. Rotation goes through `cmd window user-rotation lock N | free` because some OEM builds refuse `settings put` to the shell; a stay-awake already in the wanted state is reported and skipped rather than sent to `svc`, which hangs there.
- **Screen recordings** are written under `/data/local/tmp` (always writable by the shell user), pulled with a 512 MiB cap and removed from the device. The blocking tool waits `durationSec + 10 s` and, on a timeout, an error or a throw, kills the remote `screenrecord` and deletes the device file. A start is launched with `nohup … &` on the device, so it survives the hook call; its handle is kept in the plugin state and a recording still running at session end is killed and deleted without being pulled. Before any start the plugin probes once per device (`command -v screenrecord`, cached) that the binary exists, and fails fast without a handle when it does not. `adb_screenrecord_start` waits about 1.2 s and checks that the process is alive (or that its file exists); otherwise it fails with the device-side stderr, cleans up and returns no handle. `adb_screenrecord_stop` returns `retryable: true` only when the device file exists and the pull failed; a recording that never produced a file is a final error and drops the handle. `--bugreport` is never passed. The blocking tool holds the hook for the whole recording: prefer start/stop for anything beyond a few seconds.
- **OEM builds.** Some devices have no `screenrecord` binary: the plugin says so up front and points to `adb_scrcpy_record`. Their shell may also be unable to write `sysui_demo_allowed`, so `adb_demo_mode enter` fails cleanly (nothing changed, nothing to restore) and the status bar has to be cleaned in post-production.
- **Recording fallback order.** 1. `adb_scrcpy_record` / `adb_scrcpy_record_start` + `stop` (host scrcpy, nothing needed on the device), 2. `adb_screenrecord*` (device binary, when the probe finds it), 3. `adb_capture_screen` (successive screenshots). Every failure message names the next option.
- **scrcpy recordings** run `scrcpy -s <serial> --no-window --no-playback --no-control --no-power-on --no-audio --record-format=mp4 --time-limit=N --max-fps=F --video-bit-rate=B --record=<tmp>/scrcpy.mp4` (`--max-size` when given, `--no-audio` dropped with `audio=true`). scrcpy pushes its server to `/data/local/tmp` over adb and removes it on exit; the confirmation dialog says so. The host needs scrcpy 2.0 or later (checked once, cached); missing or too old gives install hints and says whether `adb_screenrecord` works on that device. The process runs in a private temp dir created with `mktemp` (mode 0700); a start waits 1.5 s and checks that scrcpy is alive, otherwise it returns scrcpy's own error and deletes the dir. Stop sends SIGINT, waits up to 5 s, then SIGTERM, then SIGKILL; a forced end is reported as `truncated`. A file that is missing, empty or unreadable by ffprobe is an error (`retryable: false`, dir deleted, handle dropped). A recorder still running at session end is stopped the same way and its temp dir is deleted, like `screenrecord` leftovers: nothing is kept. A finished recording returned by `adb_scrcpy_record*` stays where it is.
- **Demo mode** changes the global setting `sysui_demo_allowed`, so `enter` and `exit` each ask, with no session answer, and the dialog lists the commands, the current value and what `exit` restores. The previous value is read before the change and kept in the plugin state; an unknown value restores `0`. A failure halfway (setting refused, broadcast failing) leaves demo mode and restores the setting at once. A demo mode still on at session end is left and restored automatically; if that restore fails the state is kept for the next attempt. Some OEM builds refuse `settings put global` to the shell (no `WRITE_SECURE_SETTINGS`; some builds answer `Exception occurred while executing 'put'`): the tool then reports it, changes nothing and says the status bar must be cleaned in post-production.
- **Waits are bounded per call.** A hook has 10 s of its own time and sleeps count, so `adb_wait_for`, `adb_logcat_wait` and `adb_wait_device` sleep at most about 8 s per call. A call that has not concluded returns `ok: true, pending: true, found: false` with `elapsedMs` (this call) and `totalElapsedMs` (the whole series); call the tool again with the same arguments to keep waiting. The series honours one `timeoutMs`: the final answer is `found: true`, or `ok: false, timedOut: true`.
- **Deploy and the follow.** `adb_deploy` waits up to 5 s for the app's PID after the launch before starting the follow; a follow that still cannot start leaves `ok: true` with a `followWarning`, since the deployment itself worked.
- **Rotation restore.** Going back to auto rotation first locks the remembered `user_rotation`, then frees, so both settings return to their initial values.
- **Targets and candidates.** `adb_tap_element` refuses a node narrower or shorter than 24 px (an animation frame or a screen edge) unless `force=true`; on a system window the `candidates` list holds controls only, never list rows or file names. `adb_get_ui_tree` adds `label="…"` to a clickable node that has no text of its own (Compose), from its first descendant.
- **Screenshots** go to a private temp dir, 8 MiB cap; the reduced copy (`scale`, 0.4 by default) needs ImageMagick. The pane shows the latest capture and every capture dir is removed at session end.
- **Logcat.** Filterspecs are passed to the device (`-s TAG:LEVEL …`), the minimum level and the PID filter apply locally; `pidFilter=false` keeps lines of other processes (native libraries). An empty PID-filtered snapshot is retried with a refreshed PID, then without the device PID filter.
- **Private files** stay under `files/`, `cache/`, `databases/`, `shared_prefs/`, `no_backup/`, `code_cache/`, no traversal; sizes are checked before the transfer; output is redacted and bounded. Binary files go through `adb_pull_app_file`.
- **Install, launch, stop, deploy** are explicit actions: install asks with the exact APK path and serial, stop with the package and serial (session answer keyed `serial|package`), deploy asks once for the whole sequence, and a declined dialog runs nothing. APK paths must resolve inside the current repository. `INSTALL_FAILED_TEST_ONLY` asks before retrying with `-t`. The mod never uninstalls an app or clears its data.
- Gradle application ids, suffixes and flavors come from bounded static inspection of the build files (root and library modules skipped), never from a build. Dynamic values need `package` or `app_id_override`.
- **Bash guard.** The guard fails closed: if classifying a command or reading its state throws, a command that names `adb`, `fastboot` or `scrcpy` is denied instead of running unguarded, and the hook has an engine-level `.catch` for the case where it throws or overruns. Direct `adb`/`fastboot` commands are classified segment by segment: denied (reboot, root, remount, uninstall, `pm clear`/`uninstall`, `rm`, `su`, `input`, `svc`, `wm`, `cmd window`, `settings put|delete|reset`, `screenrecord`, `scrcpy` (any use but `--version`/`--help`, with a pointer to `adb_scrcpy_record`), `am broadcast` to the systemui demo action, continuous `logcat`, `wait-for-device`, a pipe into `adb shell`, `gradlew connectedCheck|connectedAndroidTest` which uninstalls the app), allowed reads (`devices`, `logcat -d`, `dumpsys`, `getprop`, `pidof`, `settings get`, `screencap`, `uiautomator dump /dev/tty`), confirmed otherwise (`install`, `pull`, `push`, `am`, `run-as`, transport changes, `logcat -c`). Each refusal names the tool to use instead. A script run by path (`./x.sh`, `bash x.sh`) is read and its adb lines are classified the same way, in every segment of a compound command (`cd d && ./x.sh`); a script the guard cannot read or that is over 256 KB asks, a missing file does not. `sh -c '...'` is classified by its inner command, wrappers such as `xargs`, `watch` and `find -exec` lead to the adb command they run (a read-only command behind a wrapper that may add arguments asks), and inline interpreter code that mentions adb asks. Names that only appear as arguments of plain readers (`grep adb src/`, `cat adb.log`, `git commit -m "fix adb"`) are not commands. Programs that can run one of their arguments are not trusted, so `rg adb src/`, `git grep adb`, `fd adb`, `man adb`, `less adb` and `npm run adb` ask. The force-stop session approval is keyed `serial|package`, like the others. Heredoc bodies are ignored: a file written with `cat <<EOF` may mention adb. `adb shell am instrument …` is a confirmed command (no dedicated tool yet).
- The guard is command-text inspection, not a sandbox: variables (`$ADB reboot`), aliases, functions, substitutions and wrappers outside the recognized forms are not resolved and can bypass it. Review Bash actions and device permissions as usual.

## Access

What `claude plugin validate` reports for the hooks module, and why:

| Surface | Use |
|---|---|
| `$.process` (terminal and sandbox) | Runs `adb`, `scrcpy`, `ffprobe`, `magick` and the small `sh` helpers for screenshots and recordings; `spawn` for the logcat stream. No shell string is built from model input: every call passes an argv. |
| `$.fs` (`list`, `read`, `stat`) | Looks for Gradle files and APKs in the current repository, resolves canonical paths, and reads the script a Bash command runs so the guard can classify its adb lines. Nothing is written through `$.fs`. |
| `$.store` | Keeps the selected device and application per repository. |
| `$.state` | The `android-adb.*` keys declared in `types/index.d.ts`: selection, pane view, session approvals, and what to restore or clean up at session end. |
| `$.session` | `repo` and `cwd`, to find the repository the APK must stay inside. |
| `$.ui` | Confirmation dialogs (`ask`) and the `/adb` pane (`open`, `invalidate`, `resolve`). |
| `$.clock` | `every` for the pane refresh and live capture, `sleep` for the bounded waits. |
| `$.tool.register` | The 34 `adb_*` tools. |
| `$.command.register` | `/adb`. |
| Network | No network host is reached. |

The hooks module also gates Bash (`tool.call` on `Bash`, see Bash guard above) and the tools themselves are served at `tool.run`, once the call is allowed (a `tool.call` hook runs ahead of the permission check, where the mod's own adb calls are refused). The mod does not allow its tools itself: allow them with your own permission rules if you do not want a prompt. The ones that change the phone ask you in their own dialog; every registration, including the Bash guard, has a `.catch` (and so does `ui.close`), so a hook that throws is answered, not skipped.

## License

MIT
