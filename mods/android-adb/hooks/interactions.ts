// Screen capture to a local file, coordinate tap, text input and private text-file read.
// Every mutating action checks the focused window before asking and again right before it
// runs; the approval may be extended to the session (approval.ts), never for a system window.

import { redact } from './redact';
import { requirePackage, type DiagnosticArgs, type DiagnosticRun } from './diagnostics';
import type { ProcessRun } from './adb';
import { confirmAction, type Ask, type ApprovalState } from './approval';
import { checkForeground, type ScreenCheck } from './ui-tree';

type Props = Record<string, { type: string; description: string }>;
const allowSystemUi: Props = { allowSystemUi: { type: 'boolean', description: 'Also accepts a system window opened by the app (file picker, permission dialog). Confirmation every time.' } };

export const interactionToolSchemas = [
  { name: 'adb_capture_screen', description: 'Captures the screen of the target application in the foreground into a local PNG file, plus a reduced version (scale, 0.4 by default) when ImageMagick is present. Read the returned path with Read to view the image.', inputSchema: { type: 'object', properties: { serial: { type: 'string', description: 'Target ADB serial.' }, package: { type: 'string', description: 'applicationId expected in the foreground.' }, scale: { type: 'number', description: 'Scale of the reduced version, 0.1 to 1 (1 = no reduced version).' }, ...allowSystemUi }, additionalProperties: false } },
  { name: 'adb_tap', description: 'Call only after an explicit user request. Taps at the given screen coordinates, only if the target package is in the foreground; asks for confirmation (once per session possible). Prefer adb_tap_element when the node has text or an id.', inputSchema: { type: 'object', properties: { serial: { type: 'string', description: 'Target ADB serial.' }, package: { type: 'string', description: 'applicationId expected in the foreground.' }, x: { type: 'number', description: 'Horizontal coordinate in pixels.' }, y: { type: 'number', description: 'Vertical coordinate in pixels.' }, ...allowSystemUi }, required: ['x', 'y'], additionalProperties: false } },
  { name: 'adb_input_text', description: 'Call only after an explicit user request. Types text into the focused field of the target application in the foreground; asks for confirmation (once per session possible). Printable ASCII, or transliterate=true to convert accents.', inputSchema: { type: 'object', properties: { serial: { type: 'string', description: 'Target ADB serial.' }, package: { type: 'string', description: 'Installed applicationId.' }, text: { type: 'string', description: 'Text to type (500 characters max).' }, transliterate: { type: 'boolean', description: 'Convert accented letters to ASCII (é→e, œ→oe) instead of refusing.' }, ...allowSystemUi }, required: ['text'], additionalProperties: false } },
  { name: 'adb_read_app_file', description: 'Reads a private text file through run-as in files/, cache/, databases/ or shared_prefs/; asks for confirmation before reading. For a binary or a SQLite database, use adb_pull_app_file.', inputSchema: { type: 'object', properties: { serial: { type: 'string', description: 'Target ADB serial.' }, package: { type: 'string', description: 'Installed applicationId.' }, path: { type: 'string', description: 'Path relative to files/, cache/, databases/ or shared_prefs/.' } }, required: ['path'], additionalProperties: false } },
] as const;

function shellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

const LIGATURES: Record<string, string> = { 'œ': 'oe', 'Œ': 'OE', 'æ': 'ae', 'Æ': 'AE', 'ß': 'ss', '’': "'", '‘': "'", '“': '"', '”': '"', '…': '...', '–': '-', '—': '-', '€': 'EUR' };
export function transliterate(text: string): string {
  return text.replace(/[œŒæÆß’‘“”…–—€]/g, (char) => LIGATURES[char] ?? char).normalize('NFD').replace(/[̀-ͯ]/g, '');
}

type InteractionArgs = DiagnosticArgs & { x?: number; y?: number; text?: string; path?: string; scale?: number; transliterate?: boolean; allowSystemUi?: boolean };
type Result = { tool: string; ok: boolean; message: string; serial?: string; package?: string; path?: string; previewPath?: string; bytes?: number; stdout?: string; stderr?: string; complete?: boolean; focused?: string };

export type InteractionDeps = {
  run: DiagnosticRun;
  focusRun?: DiagnosticRun;
  processRun: ProcessRun;
  ask: Ask;
  approval?: ApprovalState;
  outputMaxChars?: number;
  adbPath?: string;
};

export async function runInteraction(
  name: string,
  args: InteractionArgs,
  serial: string,
  selectedPackage: string,
  deps: InteractionDeps,
): Promise<Result> {
  const packageName = requirePackage(args, selectedPackage);
  const failure = (message: string): Result => ({ tool: name, ok: false, serial, package: packageName, message });
  const focusRun = deps.focusRun ?? deps.run;
  const foreground = (): Promise<ScreenCheck> => checkForeground(packageName, (argv) => focusRun(argv, serial), args.allowSystemUi === true);

  if (name === 'adb_capture_screen') {
    const screen = await foreground();
    if (!screen.ok) return failure(screen.message.replace('action refused', 'capture refused'));
    const scale = typeof args.scale === 'number' && Number.isFinite(args.scale) ? Math.min(1, Math.max(0.1, args.scale)) : 0.4;
    const percent = String(Math.round(scale * 100));
    // Portable sh: private temp dir, screencap into it, optional reduced copy when ImageMagick exists.
    const script = 'umask 077; dir=${TMPDIR:-/tmp}; case "$dir" in /*) ;; *) dir=/tmp ;; esac; dir=$(mktemp -d "$dir/android-adb-XXXXXX") || exit 1; path="$dir/screen.png"; "$1" -s "$2" exec-out screencap -p > "$path" || { rm -rf -- "$dir"; exit 1; }; bytes=$(wc -c < "$path") || { rm -rf -- "$dir"; exit 1; }; if [ "$bytes" -gt 8388608 ]; then rm -rf -- "$dir"; exit 2; fi; preview=""; if [ "$3" != "100" ]; then if command -v magick >/dev/null 2>&1; then magick "$path" -resize "$3%" "$dir/screen-small.png" 2>/dev/null && preview="$dir/screen-small.png"; elif command -v convert >/dev/null 2>&1; then convert "$path" -resize "$3%" "$dir/screen-small.png" 2>/dev/null && preview="$dir/screen-small.png"; fi; fi; printf "%s\\n%s\\n%s\\n" "$path" "$bytes" "$preview"';
    const argv = ['sh', '-c', script, 'android-adb-capture', deps.adbPath ?? 'adb', serial, percent];
    const output = await deps.processRun(argv, { timeoutMs: 15_000 });
    if ((output.exitCode ?? output.code) !== 0 || output.isStdoutTruncated) return failure('Screen capture failed or was truncated.');
    const [path, bytesValue, preview] = (output.stdout ?? '').split(/\r?\n/);
    const bytes = Number(bytesValue);
    if (!path || !path.startsWith('/') || !Number.isSafeInteger(bytes) || bytes < 8 || bytes > 8 * 1024 * 1024) return failure('PNG capture missing, invalid or larger than 8 MiB.');
    const previewPath = preview && preview.startsWith('/') ? preview : undefined;
    return { tool: name, ok: true, serial, package: packageName, message: previewPath ? `PNG capture saved; read ${previewPath} (reduced to ${percent}%) or the full file with Read.` : 'PNG capture saved locally; read the file with Read to view it.', path, bytes, ...(previewPath ? { previewPath } : {}), focused: screen.focused, complete: true };
  }

  if (name === 'adb_tap') {
    const { x, y } = args;
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || (x as number) < 0 || (x as number) > 16384 || (y as number) < 0 || (y as number) > 16384) return failure('x and y must be integers between 0 and 16384.');
    const screen = await foreground();
    if (!screen.ok) return failure(screen.message.replace('action refused', 'tap refused'));
    const command = `adb -s ${serial} shell input tap ${x} ${y}`;
    if (!await confirmAction(deps.ask, deps.approval, { command, serial, packageName, allowSession: !screen.viaSystemUi, details: screen.viaSystemUi ? [`System window: ${screen.focused}`] : [], question: 'Confirm this tap?' })) return failure('Action cancelled or confirmation unavailable.');
    const recheck = await foreground();
    if (!recheck.ok || recheck.focused !== screen.focused) return failure(`Focus changed after confirmation; tap refused.`);
    const result = await deps.run(['shell', 'input', 'tap', String(x), String(y)], serial);
    return result.ok ? { tool: name, ok: true, serial, package: packageName, message: `Tap done at (${x}, ${y}).` } : failure(`Tap failed:${redact(result.stderr || result.error || 'ADB error').slice(0, 500)}`);
  }

  if (name === 'adb_input_text') {
    let text = args.text;
    if (typeof text !== 'string' || text.length < 1 || text.length > 500) return failure('The text must be between 1 and 500 characters.');
    if (args.transliterate === true) text = transliterate(text);
    if (!/^[\x20-\x7e]+$/.test(text)) return failure('The text must be printable ASCII (Android input text does not handle accents): pass transliterate=true to convert é→e, œ→oe.');
    const screen = await foreground();
    if (!screen.ok) return failure(screen.message.replace('action refused', 'input refused'));
    const encoded = text.replaceAll('%', '%25').replaceAll(' ', '%s');
    const command = `adb -s ${serial} shell input text ${shellQuote(encoded)}`;
    if (!await confirmAction(deps.ask, deps.approval, { command, serial, packageName, allowSession: !screen.viaSystemUi, details: [`Text: ${JSON.stringify(text)}`], question: 'Confirm this input?' })) return failure('Action cancelled or confirmation unavailable.');
    const recheck = await foreground();
    if (!recheck.ok || recheck.focused !== screen.focused) return failure('Focus changed after confirmation; input refused.');
    const result = await deps.run(['shell', 'input', 'text', shellQuote(encoded)], serial);
    return result.ok ? { tool: name, ok: true, serial, package: packageName, message: 'Text typed.' } : failure(`Input failed:${redact(result.stderr || result.error || 'ADB error').slice(0, 500)}`);
  }

  if (name === 'adb_read_app_file') {
    const path = args.path;
    if (typeof path !== 'string' || path.length > 240 || path.startsWith('/') || path.includes('..') || !/^(?:files|cache|databases|shared_prefs)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(path)) return failure('The path must stay under files/, cache/, databases/ or shared_prefs/, without traversal.');
    const command = `adb -s ${serial} shell run-as ${packageName} cat ${path}`;
    if (!await confirmAction(deps.ask, undefined, { command, serial, packageName, allowSession: false, question: 'Confirm reading this private file?' })) return failure('Read cancelled or confirmation unavailable.');
    const result = await deps.run(['shell', 'run-as', packageName, 'cat', shellQuote(path)], serial);
    if (!result.ok) return failure(`run-as failed:${redact(result.stderr || result.error || 'ADB error').slice(0, 500)}`);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(result.stdout)) return failure('The file looks binary; use adb_pull_app_file then a local tool (sqlite3, Read).');
    const limit = Math.max(1, deps.outputMaxChars ?? 8000);
    const clean = redact(result.stdout);
    return { tool: name, ok: true, serial, package: packageName, message: 'File read through run-as.', stdout: clean.slice(0, limit), complete: clean.length <= limit && !result.isStdoutTruncated };
  }
  return failure(`Unknown tool: ${name}`);
}
