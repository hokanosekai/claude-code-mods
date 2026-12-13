# bambu

Live status of a Bambu Lab printer on your LAN: job, temperatures and AMS slots, in a side panel, on the status line, and through two read-only tools for Claude.

v0.1 is read-only. The mod never sends a command to the printer: no start, pause, stop, heat or move. The only message it publishes is the status request (`pushall`) that makes the printer report its full state.

## Requirements

- A printer reachable on your LAN (P1S, P1P, X1C, X1, A1, A1 mini).
- The LAN access code from the printer screen. LAN-only mode is not required for reading: the local MQTT feed worked on a P1S that was in cloud mode.
- Whether developer mode is needed only matters for future commands (not in v0.1), and is not confirmed yet.
- `curl` and `sha256sum` (Linux), `shasum` (macOS) or `certutil` (Windows), unless you set `helper_path`.
- Printer IP, serial number and access code.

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
| `helper_path` | Path to a `bambu-helper` you built yourself. Empty: the mod downloads the pinned release, which does not exist yet (see Limits) |

## Usage

| Command | Effect |
|---------|--------|
| `/bambu` or `/bambu panel` | Open the panel (prints the status if the panel cannot be placed) |
| `/bambu status` | Job, progress, temperatures, connection |
| `/bambu ams` | AMS units and slots |

Claude gets two tools: `bambu_status` and `bambu_ams`. Both only read the last state the helper reported. Strings that come from the printer (job name, filament names) are cleaned and framed as data before they reach Claude.

## How it works

A small Go helper (`bambu-helper`) runs as a child of the mod. It connects to the printer over MQTT with TLS, merges the partial reports, and writes one JSON state per line on stdout. The mod reads those lines and draws. It reconnects with backoff when the printer goes away, and shows `stale`, `reconnecting` or `offline` instead of old numbers presented as live.

## Security

- Serial and access code live in the secure storage and reach the helper through its environment. They are not put in argv, logs or the plugin state.
- TLS checks the certificate chain against the Bambu CA, then checks that the certificate CN equals the printer serial. The CA is embedded in the helper, taken from Bambu Studio's `resources/cert/printer.cer`. The hostname is not checked, since you connect by IP.
- The downloaded helper is pinned by sha256. The mod downloads over HTTPS with `curl` into a temp file, checks the hash, then marks it executable and moves it into place. A file that fails the check is deleted and never run. The hash is checked again before every start.
- Releases carry no signature. Integrity rests on the sha256 hashes pinned in this repository (`hooks/pinned.ts`), not on the release page.
- `helper_path` is your own binary and is not hashed. You trust it by choosing it.
- A refused access code stops the helper at once and shows `auth_failed`, as long as no session has worked in this process. After a session that worked, it shows `auth_failed` and retries about once a minute.

## Build the helper yourself

```
cd mods/bambu/helper
make dist VERSION=0.1.0
```

Binaries and `checksums.txt` land in `dist/`. Builds are reproducible for the same Go toolchain (pinned in `go.mod`, and the Makefile sets `GOTOOLCHAIN=local`, so install that exact Go): same source and same toolchain give the same bytes. Then point `helper_path` at the binary for your platform. Releases are cut by CI on a `bambu-helper-v*` tag, and `scripts/pin-bambu-helper.sh` writes the pinned hashes into the mod.

## Helper tools

Two things for debugging and development, both run on the helper directly:

- `bambu-helper capture <out.json>` connects once, waits for one full report and writes it, masked (serial and access code removed), to `<out.json>` with mode 0600. It reads `BAMBU_HOST`, `BAMBU_SERIAL` and `BAMBU_ACCESS_CODE` from the environment. Read the file before you share it: it may still contain your IP or network names.
- `BAMBU_REPLAY_FILE=<file.jsonl> bambu-helper run` replays recorded states instead of connecting to a printer. It logs a warning that the data is demo data, not a printer. Meant for development.

## Releasing (maintainers)

1. Push the tag `bambu-helper-vX.Y.Z`.
2. Wait for the release job to finish: it builds twice, compares the checksums, then publishes.
3. Run `scripts/pin-bambu-helper.sh X.Y.Z` and commit `hooks/pinned.ts`.
4. Publish the mod.

## Limits

- Read-only. Actions (pause, stop, light, speed) are not in v0.1.
- One printer.
- Checked on one real P1S (firmware 01.10.00.00, developer mode on), read side only. Other models and firmwares, reading with developer mode off, AMS lite and AMS HT ids, and the developer mode need for commands are unconfirmed.
- The chamber temperature is shown for X1 and X1C only: the P1S reports a bogus value.
- No helper release is pinned yet, so the automatic download does not work. Until the first release is pinned, build the helper with `make dist` and set `helper_path`.
- Once a release is pinned, binaries cover linux and darwin (amd64, arm64) and windows (amd64). Anything else needs `helper_path`.

## License

MIT
