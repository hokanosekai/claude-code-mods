#!/usr/bin/env bash
# Installs the openspace daemon for this user: ~/.local/share/openspace, ~/.local/bin/openspaced and a
# systemd --user unit, then starts it. Run it again after a mod update or a bun upgrade.
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/openspace"
BIN="$HOME/.local/bin/openspaced"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

BUN=""
for CANDIDATE in "$(mise which bun 2>/dev/null || true)" "$(command -v bun || true)"; do
  [ -n "$CANDIDATE" ] && [ -x "$CANDIDATE" ] || continue
  # Ask bun itself: a mise shim answers with the real binary path, a plain bun with its own.
  REAL="$("$CANDIDATE" -e 'process.stdout.write(process.execPath)' 2>/dev/null || true)"
  case "$REAL" in
    */shims/*|"") continue ;;
  esac
  if [ -x "$REAL" ] && [ "$(basename "$REAL")" = "bun" ]; then BUN="$REAL"; break; fi
done
if [ -z "$BUN" ]; then
  echo "openspace: no runnable bun found. Install bun (mise or standalone) and run this again." >&2
  exit 1
fi

rm -rf "$DEST.new"
mkdir -p "$DEST.new"
cp -R "$SRC/daemon" "$SRC/shared" "$DEST.new/"
find "$DEST.new" -name '*.spec.ts' -delete
"$BUN" build "$SRC/web/main.ts" --outdir "$DEST.new/dist" --target browser --minify
cp "$SRC/web/index.html" "$SRC/web/style.css" "$DEST.new/dist/"
rm -rf "$DEST"
mv "$DEST.new" "$DEST"

# Settings the daemon, `openspaced pair` and the mod must agree on: kept from install time.
WRAP_ENV=""
UNIT_ENV=""
for NAME in CLAUDE_CONFIG_DIR OPENSPACE_PORT; do
  VALUE="${!NAME:-}"
  [ -n "$VALUE" ] || continue
  WRAP_ENV+="export $NAME=$(printf '%q' "$VALUE")"$'\n'
  UNIT_ENV+="Environment=\"$NAME=$VALUE\""$'\n'
done

mkdir -p "$(dirname "$BIN")" "$UNIT_DIR"
{
  echo '#!/usr/bin/env bash'
  printf '%s' "$WRAP_ENV"
  echo "exec \"$BUN\" \"$DEST/daemon/main.ts\" \"\$@\""
} > "$BIN"
chmod 755 "$BIN"

{
  cat <<UNIT
[Unit]
Description=openspace: live view of local Claude Code sessions

[Service]
ExecStart=$BUN $DEST/daemon/main.ts
Restart=on-failure
NoNewPrivileges=yes
PrivateTmp=yes
UNIT
  printf '%s' "$UNIT_ENV"
  cat <<UNIT

[Install]
WantedBy=default.target
UNIT
} > "$UNIT_DIR/openspaced.service"

systemctl --user daemon-reload
systemctl --user enable openspaced.service
systemctl --user restart openspaced.service
echo "openspace installed. Open this link once in your browser:"
"$BIN" pair
