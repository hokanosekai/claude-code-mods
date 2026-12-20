# bambu

Live status of a Bambu Lab printer on your LAN: job, temperatures and AMS slots, in a side panel, on the status line, and through tools for Claude. It reads your Bambu Studio presets, inspects 3MF files, measures STL and OBJ models, and slices them with the Bambu Studio CLI. It can also print, pause, resume, stop, set a temperature and set an AMS slot, and it wakes Claude on the key events of a print.

Since 0.3 the plugin does write to the printer. Every write is confirmed by you in a dialog, whatever its source (a tool call by Claude, a command you type, a panel button). On its own the mod publishes only the status request (`pushall`) that makes the printer report its full state. Slicing runs on your computer and sends nothing to the printer.

## Requirements

- A printer reachable on your LAN (P1S, P1P, X1C, X1, A1, A1 mini).
- The LAN access code from the printer screen. LAN-only mode is not required for reading: the local MQTT feed worked on a P1S that was in cloud mode.
- Developer mode on the printer, for any command (print, pause, resume, stop, temperature, AMS slot). Checked on a P1S with firmware 01.10.00.00: without it the printer refuses commands, and the mod tells you to turn it on. Reading with developer mode off is unconfirmed, and so are other models.
- `curl` and `sha256sum` (Linux), `shasum` (macOS) or `certutil` (Windows), unless you set `helper_path`.
- Printer IP, serial number and access code, for the live status. Presets, 3MF inspection and slicing work without a printer.
- Bambu Studio installed, for presets and slicing (a native build or an AppImage; the Flatpak is not supported).

## Install

```
/plugin marketplace add hokanosekai/claude-code-mods
/plugin install bambu@hokanosekai-mods
/plugin configure bambu
```

Options:

| Option | Meaning |
|--------|---------|
| `host` | LAN IP of the printer |
| `serial` | Serial number (sensitive) |
| `access_code` | LAN access code (sensitive) |
| `model` | `P1S`, `P1P`, `X1C`, `X1`, `A1`, `A1M` |
| `nozzle` | Nozzle diameter used to filter presets, default `0.4` |
| `bambu_studio_dir` | Bambu Studio settings folder. Empty: `~/.config/BambuStudio` (Linux), `~/Library/Application Support/BambuStudio` (macOS), `%APPDATA%\BambuStudio` (Windows) |
| `slicer_path` | Bambu Studio executable. Empty: detected (`bambustudio` or `bambu-studio` in the PATH, an AppImage in `~/Applications` or `~`, the macOS and Windows install paths) |
| `notify_claude` | Wake Claude on print events (first layer, error, unrequested pause, finished, failed, connection lost). Default on. Off saves tokens: events stay visible in the panel |
| `helper_path` | Path to a `bambu-helper` you built yourself. Empty: the mod downloads the pinned release (bambu-helper 0.3.0) and checks its sha256 |

## Usage

| Command | Effect |
|---------|--------|
| `/bambu` or `/bambu panel` | Open the panel (prints the status if the panel cannot be placed) |
| `/bambu status` | Job, progress, temperatures, connection |
| `/bambu ams` | AMS units and slots |
| `/bambu presets [kind] [exact name]` | List Bambu Studio presets, or show one preset with its values |
| `/bambu inspect <file.3mf>` | Plates, filaments and how they map onto the AMS |
| `/bambu print <file.3mf> [plate] [slots=ID,...]` | Print a 3MF, with a confirmation. The only way to print a 3MF that was not sliced here. `slots=` picks the AMS slot of each filament (id = AMS number from 0, times 4, plus slot from 0; `ext` for the external spool), for example `slots=1,2` |
| `/bambu pause`, `/bambu resume`, `/bambu stop` | Pause, resume or stop the print, each with a confirmation |
| `/bambu temp nozzle\|bed <°C>` | Set a temperature, with a confirmation |
| `/bambu ams-slot <slot> <filament preset> [color]` | Set an AMS slot (type, colour, temperature range), with a confirmation |
| `/bambu restart` | Restart the helper (a `/reload-plugins` that changes no file does not) |

Claude gets `bambu_status` and `bambu_ams`, which only read the last state the helper reported. Strings that come from the printer (job name, filament names) are cleaned and framed as data before they reach Claude.

## Presets, 3MF and slicing

Four more tools read, two slice:

- `bambu_presets`: lists the machine, filament and process presets of Bambu Studio (system and yours), filtered by `kind`, `query` and `machine`.
- `bambu_preset_detail`: the effective values of one preset with its inheritance applied, and the settings a slice may override.
- `bambu_inspect_3mf`: plates, filaments (type, colour), whether the file is already sliced, and how its filaments map onto the AMS slots loaded now. A filament with no compatible slot is a warning, not a refusal.
- `bambu_analyze`: bounding box, triangle count and volume of an STL or OBJ, with warnings.
- `bambu_slice`: slices a `.stl`, `.obj`, `.3mf`, `.step` or `.stp` with the Bambu Studio CLI and returns a job id. An STL, OBJ or STEP takes one filament, a 3MF takes several (up to 16). Overrides (up to 20) are limited to a whitelist, each with a reason that is shown in the result.
- `bambu_slice_status`: progress, then time, grams per filament, warnings and a slice id. The panel shows the latest job in a card.

All six pass without a prompt.

**Printer errors.** `bambu_status` shows each error code with its meaning, and `bambu_error_info` explains any code (8 or 16 hex digits, underscores allowed). The text comes from the HMS tables Bambu Studio keeps in its own folder (`hms/hms_en_*.json` under `bambu_studio_dir`, or the per-OS default), read only and never written: at most 6 files of 4 MiB, loaded once per session, each text cut to 300 characters and framed as untrusted data. Without those files, or for a code they do not list, the status says the code is unknown to the Bambu Studio table. The panel shows the meaning of the first error. Wake-ups stay fixed text with the code only: Claude reads the meaning through `bambu_status`. `bambu_slice` writes only under the plugin data folder (`CLAUDE_PLUGIN_DATA/jobs/`) and nothing it makes goes to the printer. Bambu Studio's own folder is only read. One slice runs at a time. The last 32 finished jobs are kept, with their source copy (up to 200 MiB each) and output, so budget disk for that; job folders older than 7 days, and any beyond 32 left by an earlier run, are removed when the helper starts. Relative paths are resolved against the project folder.

Without host, serial and access code the helper still starts, with the printer bridge off: the panel says the printer is not configured and keeps the slicing card.

## Printing

Six more tools write to the printer: `bambu_print`, `bambu_pause`, `bambu_resume`, `bambu_stop`, `bambu_set_temp` and `bambu_set_ams_slot`. The panel has pause, resume and stop buttons.

**Who confirms what.** Every write asks you, pause and resume included, whatever the source: tool, typed command or button. Reads and `bambu_slice` do not ask. This is stricter than the first design, where pause and resume were direct (decision of 2026-12-14). A typed command runs only when you typed it yourself: a command from another plugin, the SDK or a phone (Remote Control) is refused.

**The dialog.** The first line is what will really happen (action, target, values, file with its short sha256). Texts that come from a file or the printer follow, framed and cut. Only the exact action label counts as yes ("Imprimer", "Arrêter", "Appliquer", "Mettre en pause", "Reprendre"). Cancel, "Other" with free text, a near-identical label, a rejection, no one to answer or a non-interactive session all refuse, and nothing is sent. The engine cannot tell a typed answer from a click, so free text exactly equal to the label counts as yes. One confirmation at a time, a second is refused. A confirmation older than 10 minutes is refused, ask again.

**Print flow.** `bambu_print` takes only a `sliceId` made by `bambu_slice`. The helper hashes the file when you confirm, again before the upload, and checks the hash of the stream it sends: a file that changed sends nothing. The file is uploaded over FTPS (the data channel must resume the TLS session), then `project_file` is published with an AMS mapping. A filament with no compatible slot refuses the print. Slots: by default the mod matches each filament to a slot of the same material, then the closest colour. `bambu_print` also takes an optional `amsSlots` (one tray id per filament, the ids `bambu_ams` shows) so Claude can honour a colour you asked for. Claude chooses, you confirm: the dialog lists the real mapping (`Filament N -> AMS x slot y`), a wrong type or a distant colour in a chosen slot is a warning there, an empty slot or a count that does not match the plate is a refusal, and the helper checks the ids against the live AMS. If the content of a chosen slot changes before you answer, the print is refused. The printer must be idle, finished or failed, with no error. If the printer does not start within 60 s a toast warns you. A 3MF from elsewhere (MakerWorld, a Studio export) is printed only by `/bambu print <file>`, and the dialog says it was not sliced here and its G-code is not checked.

**Limits on values.** Nozzle 300 °C and bed 110 °C at most. When a filament is active or targeted, its preset's nozzle range applies if it fits inside those limits. The dialog says which limit applied. AMS HT and AMS lite slots (id 128 and above) are refused.

**Answers from the printer.** A command is acked when the printer answers within 5 s. No answer shows "sent but the printer did not confirm it": check the printer.

**Wake-ups.** With `notify_claude` on, Claude gets a fixed message on the first layer, an error, a pause you did not ask for, a finish, a failure and a lost connection, for example `[bambu] événement=FINISH job=s_1a2b3c4d durée=2h14`. It carries codes and numbers only, never text from the printer or a file. Claude is woken only when the session is interactive and no turn is running; events wait in a queue, and a final event replaces older progress events. Claude may read the status and tell you what happened, but anything it proposes still goes through a confirmation.

## How it works

A small Go helper (`bambu-helper`) runs as a child of the mod. It connects to the printer over MQTT with TLS, merges the partial reports, and writes one JSON state per line on stdout. The mod reads those lines and draws. It reconnects with backoff when the printer goes away, and shows `stale`, `reconnecting` or `offline` instead of old numbers presented as live.

## Security

- Serial and access code live in the secure storage and reach the helper through its environment. They are not put in argv, logs or the plugin state.
- TLS checks the certificate chain against the Bambu CA, then checks that the certificate CN equals the printer serial. The CA is embedded in the helper, taken from Bambu Studio's `resources/cert/printer.cer`. The hostname is not checked, since you connect by IP.
- The downloaded helper is pinned by sha256. The mod downloads over HTTPS with `curl` into a temp file, checks the hash, then marks it executable and moves it into place. A file that fails the check is deleted and never run. The hash is checked again before every start.
- Releases carry no signature. Integrity rests on the sha256 hashes pinned in this repository (`hooks/pinned.ts`), not on the release page.
- `helper_path` is your own binary and is not hashed. You trust it by choosing it.
- A refused access code stops the helper at once and shows `auth_failed`, as long as no session has worked in this process. After a session that worked, it shows `auth_failed` and retries about once a minute.
- A certificate whose CN is not your configured serial shows `bad_serial` ("numéro de série incorrect"), with the same rules as `auth_failed`: the helper stops when no session has worked in this process, and retries about once a minute after one that did. Fix the serial with `/plugin configure bambu`.

## Build the helper yourself

```
cd mods/bambu/helper
make dist VERSION=0.3.0
```

The helper needs Go 1.25 or later to build (paho 1.5.2); releases use Go 1.27.5.

Binaries and `checksums.txt` land in `dist/`. Builds are reproducible for the same Go toolchain (pinned in `go.mod`, and the Makefile sets `GOTOOLCHAIN=local`, so install that exact Go; local builds use `mods/bambu/helper/mise.toml`, run `mise install` there and prefix commands with `mise exec --`): same source and same toolchain give the same bytes. Then point `helper_path` at the binary for your platform. Releases are cut by CI on a `bambu-helper-v*` tag, and `scripts/pin-bambu-helper.sh` writes the pinned hashes into the mod.

## Helper tools

Two things for debugging and development, both run on the helper directly:

- `bambu-helper capture <out.json>` connects once, waits for one full report and writes it, masked (serial and access code removed), to `<out.json>` with mode 0600. It reads `BAMBU_HOST`, `BAMBU_SERIAL` and `BAMBU_ACCESS_CODE` from the environment. Read the file before you share it: it may still contain your IP or network names.
- Set `BAMBU_*` variables only in a separate terminal, never in the shell that runs Claude Code: a Claude Code session inherits its environment, and the access code would be readable by every command it runs.
- `BAMBU_REPLAY_FILE=<file.jsonl> bambu-helper run` replays recorded states instead of connecting to a printer. It logs a warning that the data is demo data, not a printer. Meant for development.

## Releasing (maintainers)

1. Push the tag `bambu-helper-vX.Y.Z`.
2. Wait for the release job to finish: it builds twice, compares the checksums, then publishes.
3. Run `scripts/pin-bambu-helper.sh X.Y.Z` and commit `hooks/pinned.ts`.
4. Publish the mod.

## Limits

- No light, speed or move commands. Print, pause, resume, stop, temperature and AMS slot only, each confirmed.
- A command typed from a phone (Remote Control) is refused, so `/bambu stop` works only from the terminal. Not confirmed with the user yet.
- Print commands were checked on one P1S (pause, resume, `project_file`). Not yet checked: `ams_filament_setting`, the AMS mapping of the external spool, the layer that ends the first layer, stop by the mod, wake-ups on a busy session.
- A `/reload-plugins` that changes no file does not restart the helper: use `/bambu restart`.
- Flatpak Bambu Studio is not supported in 0.2: set `slicer_path` to a native build or an AppImage.
- Slicing was checked on Linux with an AppImage only. macOS and Windows are not verified.
- The registry of slice ids lives in the helper's memory and is lost when it restarts.
- The slicer is **not** sandboxed. The helper starts it (the engine cannot confine a helper's child), so it keeps your network and disk access. What is done: an environment reduced to an allow-list (no printer secrets), a throwaway `HOME` and an empty `--datadir` in the job folder, the job folder as working directory, and a process group killed on timeout or when the helper stops. On Linux the kernel also kills the slicer if the helper itself gets a SIGKILL (Pdeathsig); that is the only case it covers, a normal shutdown kills the whole slicer group.
- The read and slice tools accept any absolute path, so they **bypass your `Read` deny rules**. The mod does not allow its tools itself: allow them with your own permission rules if you do not want a prompt. The mod refuses paths through `.ssh`, `.gnupg` and `.aws`; the helper enforces the extension (`.3mf`, `.stl`, `.obj`, `.step`, `.stp`), refuses links and caps the size.
- One printer.
- Checked on one real P1S (firmware 01.10.00.00). Other models and firmwares, reading with developer mode off and AMS lite and AMS HT ids are unconfirmed. Developer mode for commands is confirmed on that P1S only.
- The chamber temperature is shown for X1 and X1C only: the P1S reports a bogus value.
- Pre-built binaries cover linux and darwin (amd64, arm64) and windows (amd64). Anything else needs `helper_path`.

## License

MIT
