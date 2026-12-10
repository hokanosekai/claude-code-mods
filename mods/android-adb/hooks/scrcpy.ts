// Screen recording through scrcpy on the host (blocking, or start/stop). It needs nothing from the
// device but adb: scrcpy pushes its own server to /data/local/tmp, records over the adb tunnel and
// removes the server on exit. It is the way out on builds without a `screenrecord` binary.
//
// Every host process goes through the plugin's process runner as a small `sh -c` script, so the
// engine's process API is all that is needed and the scripts can be exercised with a mock. A
// non-blocking recording is a detached scrcpy (`nohup … &`) whose pid and private temp dir live in
// the plugin state; session.end stops whatever a forgotten start left behind. Stopping sends SIGINT
// (scrcpy then closes the MP4 properly), and only falls back to SIGTERM/SIGKILL when it does not exit.

import { redact } from './redact';
import { requirePackage, type DiagnosticArgs, type DiagnosticRun } from './diagnostics';
import type { ProcessRun } from './adb';
import { confirmAction, type Ask, type ApprovalState } from './approval';
import { checkForeground, type ScreenCheck } from './ui-tree';
import { probeScreenrecord, type RecordingStore } from './screenrecord';

const serialProp = { serial: { type: 'string', description: 'Target ADB serial.' } } as const;
const packageProp = { package: { type: 'string', description: 'applicationId expected in the foreground.' } } as const;
const scrcpyProps = {
  ...serialProp,
  ...packageProp,
  durationSec: { type: 'number', description: 'Duration in seconds, 1 to 600 (15 by default).' },
  maxFps: { type: 'number', description: 'Maximum frames per second, 1 to 240 (60 by default).' },
  bitRate: { type: 'string', description: 'Video bit rate, e.g. "16M" or "8000000" (16M by default), from 100K to 200M.' },
  maxSize: { type: 'number', description: 'Longest side in pixels (e.g. 1920), 240 to 8192. Native resolution otherwise.' },
  audio: { type: 'boolean', description: 'Also records the device audio (Android 11 or later). False by default.' },
  allowSystemUi: { type: 'boolean', description: 'Also accepts a system window opened by the app (file picker, permission dialog). Confirmation every time.' },
} as const;

export const scrcpyToolSchemas = [
  {
    name: 'adb_scrcpy_record',
    description: 'Call only after an explicit user request. Records the screen of the target application in the foreground (MP4, 600 s max) with scrcpy on the host, without the device screenrecord binary (missing on many OEM builds). Blocks while recording and returns the local path, size and duration (ffprobe if present). scrcpy temporarily pushes its server to /data/local/tmp and removes it. Refuses when another app or a system window is in the foreground. Asks for confirmation (once per session possible). To keep control, use adb_scrcpy_record_start then adb_scrcpy_record_stop.',
    inputSchema: { type: 'object', properties: { ...scrcpyProps }, additionalProperties: false },
  },
  {
    name: 'adb_scrcpy_record_start',
    description: 'Call only after an explicit user request. Starts a scrcpy recording in the background on the host (same guards and parameters as adb_scrcpy_record) and returns a handle. The recording stops by itself after durationSec; adb_scrcpy_record_stop stops it cleanly (SIGINT) and validates the MP4. One active recording per device; leftovers are stopped and removed at the end of the session.',
    inputSchema: { type: 'object', properties: { ...scrcpyProps }, additionalProperties: false },
  },
  {
    name: 'adb_scrcpy_record_stop',
    description: 'Stops a recording started by adb_scrcpy_record_start (SIGINT so scrcpy finalizes the MP4; SIGTERM then SIGKILL only if it does not exit, the file may then be truncated), checks the file (size, readability by ffprobe if present) and returns its local path. Without a handle, takes the only active recording.',
    inputSchema: { type: 'object', properties: { handle: { type: 'string', description: 'Handle returned by adb_scrcpy_record_start.' } }, additionalProperties: false },
  },
] as const;

const SCRCPY = 'scrcpy';
const MIN_MAJOR = 2;
const DEFAULT_DURATION_SEC = 15;
const MAX_DURATION_SEC = 600;
const INSTALL_HINT = 'Install it: Arch `pacman -S scrcpy`, Debian/Ubuntu `apt install scrcpy`, macOS `brew install scrcpy`.';

type Props = DiagnosticArgs & { durationSec?: number; maxFps?: number; bitRate?: string | number; maxSize?: number; audio?: boolean; allowSystemUi?: boolean; handle?: string };
type Result = { tool: string; ok: boolean; message: string; serial: string; [key: string]: unknown };
export type ScrcpyRecording = { serial: string; package: string; pid: number; dir: string; path: string; startedAt: number; durationSec: number };
export type ScrcpyStore = RecordingStore;
/** Version of the host scrcpy, kept once it is known to be usable. */
export type ScrcpyInfo = { version?: string };
const infoCache: ScrcpyInfo = {};

export type ScrcpyDeps = {
  run: DiagnosticRun;
  focusRun?: DiagnosticRun;
  processRun: ProcessRun;
  adbPath?: string;
  ask: Ask;
  approval?: ApprovalState;
  recordings: ScrcpyStore;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  info?: ScrcpyInfo;
  /** Per-device cache of the screenrecord probe, used for the fallback advice. */
  presence?: Map<string, boolean>;
};

async function readMap(store: ScrcpyStore | undefined): Promise<Record<string, ScrcpyRecording>> {
  if (!store) return {};
  try { return JSON.parse((await store.get()) || '{}') as Record<string, ScrcpyRecording>; } catch { return {}; }
}

async function writeMap(store: ScrcpyStore | undefined, value: Record<string, ScrcpyRecording>): Promise<void> {
  if (!store) return;
  try { await store.set(JSON.stringify(value)); } catch { /* map not persisted */ }
}

function logSummary(text: string): string {
  const lines = redact(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.slice(-3).join(' | ').slice(0, 300);
}

function newHandle(): string {
  return `scr-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function bitRateValue(raw: string | number | undefined): { value: string } | { error: string } {
  if (raw === undefined) return { value: '16M' };
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  const match = /^([1-9]\d{0,8})([KkMm]?)$/.exec(text);
  const bits = match ? Number(match[1] ?? '') * (/[Mm]/.test(match[2] ?? '') ? 1_000_000 : /[Kk]/.test(match[2] ?? '') ? 1000 : 1) : 0;
  if (!match || bits < 100_000 || bits > 200_000_000) return { error: 'bitRate must be between 100K and 200M (e.g. "16M" or "8000000").' };
  return { value: `${match[1]}${(match[2] ?? '').toUpperCase()}` };
}

/** argv of scrcpy without `--record`, validated: no window, no control, no playback, audio off unless asked. */
export function scrcpyArgs(args: Props, serial: string): { argv: string[]; durationSec: number } | { error: string } {
  const raw = args.durationSec ?? DEFAULT_DURATION_SEC;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1 || raw > MAX_DURATION_SEC) return { error: `durationSec must be between 1 and ${MAX_DURATION_SEC}.` };
  const durationSec = Math.ceil(raw);
  const maxFps = args.maxFps ?? 60;
  if (!Number.isSafeInteger(maxFps) || maxFps < 1 || maxFps > 240) return { error: 'maxFps must be an integer between 1 and 240.' };
  const bitRate = bitRateValue(args.bitRate);
  if ('error' in bitRate) return bitRate;
  const argv = [SCRCPY, '-s', serial, '--no-window', '--no-playback', '--no-control', '--no-power-on'];
  if (args.audio !== true) argv.push('--no-audio');
  argv.push('--record-format=mp4', `--time-limit=${durationSec}`, `--max-fps=${maxFps}`, `--video-bit-rate=${bitRate.value}`);
  if (args.maxSize !== undefined) {
    if (!Number.isSafeInteger(args.maxSize) || args.maxSize < 240 || args.maxSize > 8192) return { error: 'maxSize must be an integer between 240 and 8192.' };
    argv.push(`--max-size=${args.maxSize}`);
  }
  return { argv, durationSec };
}

type Sh = { code: number | null; stdout: string; stderr: string; failed: boolean };

async function sh(deps: Pick<ScrcpyDeps, 'processRun'>, script: string, args: string[], timeoutMs = 15_000): Promise<Sh> {
  try {
    const out = await deps.processRun(['sh', '-c', script, 'android-adb-scrcpy', ...args], { timeoutMs });
    return { code: out.exitCode ?? out.code ?? null, stdout: out.stdout ?? '', stderr: out.stderr ?? '', failed: false };
  } catch (error) {
    return { code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error), failed: true };
  }
}

// A shell without job control starts its `&` children with SIGINT ignored, and scrcpy would then never stop on SIGINT:
// `set -m` (bash) or `env --default-signal=INT` (GNU env) give it back its default disposition.
const PREPARE = 'umask 077; base=${TMPDIR:-/tmp}; case "$base" in /*) ;; *) base=/tmp ;; esac; dir=$(mktemp -d "$base/android-adb-scrcpy-XXXXXX") || exit 1; out="$dir/scrcpy.mp4"; adb="$1"; shift; if [ "$adb" != adb ]; then export ADB="$adb"; fi; set -m 2>/dev/null || :; reset=; if env --default-signal=INT true >/dev/null 2>&1; then reset="env --default-signal=INT"; fi; ';
// $1 adb path, then the scrcpy argv. Prints the dir, the file and the pid of the detached scrcpy.
const START_SCRIPT = `${PREPARE}nohup $reset "$@" "--record=$out" </dev/null >"$dir/log" 2>&1 & printf "%s\\n%s\\n%s\\n" "$dir" "$out" "$!"`;
// $1 hard limit in seconds, $2 adb path, then the scrcpy argv. A watchdog sends SIGINT then SIGKILL at the limit.
// Prints the dir, the file, the exit code and, on failure, the log tail.
const BLOCKING_SCRIPT = `limit="$1"; shift; ${PREPARE}$reset "$@" "--record=$out" </dev/null >"$dir/log" 2>&1 & pid=$!; ( sleep "$limit"; kill -INT "$pid" 2>/dev/null; sleep 5; kill -KILL "$pid" 2>/dev/null ) >/dev/null 2>&1 & wd=$!; wait "$pid"; code=$?; kill "$wd" 2>/dev/null; printf "%s\\n%s\\n%s\\n" "$dir" "$out" "$code"; [ "$code" -eq 0 ] || tail -n 5 "$dir/log"`;
// $1 pid, $2 file: exit 0 when that pid still runs the scrcpy of this recording (a reused pid does not match).
const ALIVE_SCRIPT = 'ps -p "$1" -o args= 2>/dev/null | grep -qF -- "$2"';
// $1 pid, $2 file, $3 signal name.
const SIGNAL_SCRIPT = `${ALIVE_SCRIPT} || exit 3; kill -s "$3" "$1"`;
// $1 file: "missing", "empty", "ok <bytes> <seconds|->" or "bad <bytes>" (ffprobe could not read it).
const VALIDATE_SCRIPT = 'f="$1"; [ -f "$f" ] || { echo missing; exit 0; }; bytes=$(wc -c < "$f" | tr -d " "); [ "$bytes" -gt 0 ] || { echo empty; exit 0; }; if command -v ffprobe >/dev/null 2>&1; then dur=$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$f" 2>/dev/null | head -n 1); case "$dur" in ""|*[!0-9.]*) echo "bad $bytes" ;; *) echo "ok $bytes $dur" ;; esac; else echo "ok $bytes -"; fi';
const LOG_SCRIPT = 'tail -n 5 -- "$1/log" 2>/dev/null';
const CLEAN_SCRIPT = 'case "$1" in *..*) exit 1 ;; /*/android-adb-scrcpy-*) rm -rf -- "$1" ;; *) exit 1 ;; esac';

const cleanDir = (deps: Pick<ScrcpyDeps, 'processRun'>, dir: string) => sh(deps, CLEAN_SCRIPT, [dir]);
const isAlive = async (deps: Pick<ScrcpyDeps, 'processRun'>, rec: Pick<ScrcpyRecording, 'pid' | 'path'>): Promise<boolean> => (await sh(deps, ALIVE_SCRIPT, [String(rec.pid), rec.path])).code === 0;

type Validated = { ok: true; bytes: number; durationSec?: number } | { ok: false; reason: string };

async function validateFile(deps: Pick<ScrcpyDeps, 'processRun'>, path: string): Promise<Validated> {
  const out = await sh(deps, VALIDATE_SCRIPT, [path]);
  const [status, bytesText, duration] = out.stdout.trim().split(/\s+/);
  if (status === 'ok') {
    const seconds = Number(duration);
    return { ok: true, bytes: Number(bytesText), ...(duration && duration !== '-' && Number.isFinite(seconds) ? { durationSec: Math.round(seconds * 10) / 10 } : {}) };
  }
  if (status === 'bad') return { ok: false, reason: 'the MP4 is unreadable (ffprobe)' };
  if (status === 'empty') return { ok: false, reason: 'the file is empty' };
  if (status === 'missing') return { ok: false, reason: 'no file was written' };
  return { ok: false, reason: `validation failed${out.stderr ? `: ${logSummary(out.stderr)}` : ''}` };
}

/** Host scrcpy, version 2.0 or later (`--no-playback`, `--record-format`). Cached once usable. */
async function checkScrcpy(deps: ScrcpyDeps): Promise<{ ok: true } | { ok: false; message: string }> {
  const info = deps.info ?? infoCache;
  if (info.version) return { ok: true };
  let stdout = '';
  let failed = '';
  try {
    const out = await deps.processRun([SCRCPY, '--version'], { timeoutMs: 5000 });
    stdout = out.stdout ?? '';
    if ((out.exitCode ?? out.code ?? 0) !== 0) failed = 'exited with an error';
  } catch (error) { failed = error instanceof Error ? error.message : String(error); }
  const version = /scrcpy\s+v?(\d+)\.(\d+)(?:\.(\d+))?/i.exec(stdout);
  if (failed || !version) return { ok: false, message: `scrcpy was not found on the host (version ${MIN_MAJOR}.0 or later required). ${INSTALL_HINT}` };
  if (Number(version[1]) < MIN_MAJOR) return { ok: false, message: `scrcpy ${version[1]}.${version[2]} is too old (${MIN_MAJOR}.0 minimum for --no-playback and --record-format). Update it. ${INSTALL_HINT}` };
  info.version = `${version[1]}.${version[2]}${version[3] ? `.${version[3]}` : ''}`;
  return { ok: true };
}

/** What to do instead when scrcpy is unusable, from what the device itself offers. */
async function fallbackAdvice(deps: ScrcpyDeps, serial: string): Promise<string> {
  try {
    return (await probeScreenrecord(deps.run, serial, deps.presence)).ok
      ? 'This device has screenrecord: adb_screenrecord works without scrcpy.'
      : 'Without scrcpy or screenrecord, only adb_capture_screen remains (successive captures).';
  } catch { return ''; }
}

type Terminated = 'gone' | 'int' | 'term' | 'kill';

/** SIGINT first (scrcpy finalizes the MP4), then SIGTERM, then SIGKILL; a forced end may truncate the file. */
async function terminate(deps: Pick<ScrcpyDeps, 'processRun' | 'sleep'>, rec: Pick<ScrcpyRecording, 'pid' | 'path'>): Promise<Terminated> {
  const target = [String(rec.pid), rec.path];
  if (!await isAlive(deps, rec)) return 'gone';
  for (const [signal, waits, result] of [['INT', 10, 'int'], ['TERM', 4, 'term'], ['KILL', 2, 'kill']] as const) {
    await sh(deps, SIGNAL_SCRIPT, [...target, signal]);
    for (let attempt = 0; attempt < waits; attempt++) {
      await deps.sleep(500);
      if (!await isAlive(deps, rec)) return result;
    }
  }
  return 'kill';
}

export async function runScrcpy(name: string, args: Props, serial: string, selectedPackage: string, deps: ScrcpyDeps): Promise<Result> {
  const failure = (message: string, extra: Record<string, unknown> = {}): Result => ({ tool: name, ok: false, serial, message, ...extra });
  const now = deps.now ?? (() => Date.now());

  if (name === 'adb_scrcpy_record_stop') {
    const map = await readMap(deps.recordings);
    const handles = Object.entries(map).filter(([, recording]) => recording.serial === serial).map(([handle]) => handle);
    const handle = typeof args.handle === 'string' && args.handle ? args.handle : handles.length === 1 ? handles[0] : '';
    if (!handle) return failure(handles.length ? `Several active recordings: pass handle among ${handles.join(', ')}.` : 'No active scrcpy recording for this device.');
    const recording = map[handle];
    if (!recording) return failure(`Unknown handle: ${handle}.`);
    const ended = await terminate(deps, recording);
    const forced = ended === 'term' || ended === 'kill';
    const checked = await validateFile(deps, recording.path);
    const log = checked.ok ? '' : logSummary((await sh(deps, LOG_SCRIPT, [recording.dir])).stdout);
    if (!checked.ok) await cleanDir(deps, recording.dir);
    delete map[handle];
    await writeMap(deps.recordings, map);
    if (!checked.ok) return failure(`Unusable scrcpy recording: ${checked.reason}${forced ? ' (scrcpy had to be killed, file truncated)' : ''}${log ? ` (scrcpy: ${log})` : ''}. Handle dropped, run adb_scrcpy_record_start again.`, { handle, retryable: false });
    const elapsed = Math.min(recording.durationSec, Math.max(0, Math.round((now() - recording.startedAt) / 1000)));
    return {
      tool: name, ok: true, serial, package: recording.package, handle, path: recording.path, bytes: checked.bytes, durationSec: checked.durationSec ?? elapsed,
      ...(forced ? { truncated: true } : {}),
      message: forced ? 'scrcpy did not exit on SIGINT and was killed: the file may be truncated.' : 'Recording finished; read the returned path or pass it to ffmpeg.',
    };
  }

  const packageName = requirePackage(args, selectedPackage);
  const fail = (message: string, extra: Record<string, unknown> = {}): Result => ({ ...failure(message, extra), package: packageName });
  const parsed = scrcpyArgs(args, serial);
  if ('error' in parsed) return fail(parsed.error);
  const blocking = name === 'adb_scrcpy_record';

  const available = await checkScrcpy(deps);
  if (!available.ok) return fail(`${available.message} ${await fallbackAdvice(deps, serial)}`.trim());
  if (!blocking) {
    const active = Object.values(await readMap(deps.recordings)).find((recording) => recording.serial === serial);
    if (active) return fail('A scrcpy recording is already active on this device: stop it with adb_scrcpy_record_stop.');
  }
  const focusRun = deps.focusRun ?? deps.run;
  const foreground = (): Promise<ScreenCheck> => checkForeground(packageName, (argv) => focusRun(argv, serial), args.allowSystemUi === true);
  const screen = await foreground();
  if (!screen.ok) return fail(screen.message.replace('action refused', 'recording refused'));
  const command = `${parsed.argv.join(' ')} --record=<dossier temporaire local>/scrcpy.mp4`;
  const details = [
    `Duration: ${parsed.durationSec} s${blocking ? ' (the call blocks until the end)' : ' (in the background)'}`,
    `Audio: ${args.audio === true ? 'recorded' : 'not recorded'}`,
    'scrcpy temporarily pushes its server to /data/local/tmp on the device (through adb) and removes it at the end; nothing is installed.',
    ...(screen.viaSystemUi ? [`System window: ${screen.focused}`] : []),
  ];
  if (!await confirmAction(deps.ask, deps.approval, { command, serial, packageName, allowSession: !screen.viaSystemUi, details, question: 'Confirm this screen recording with scrcpy?' })) return fail('Action cancelled or confirmation unavailable.');
  const recheck = await foreground();
  if (!recheck.ok || recheck.focused !== screen.focused) return fail('Focus changed after confirmation; recording refused.');

  const adbPath = deps.adbPath ?? 'adb';
  if (blocking) {
    const limit = parsed.durationSec + 20;
    const out = await sh(deps, BLOCKING_SCRIPT, [String(limit), adbPath, ...parsed.argv], (limit + 40) * 1000);
    const [dir = '', path = '', codeText = ''] = out.stdout.split(/\r?\n/);
    if (!dir.startsWith('/') || !path.startsWith('/')) return fail(`scrcpy failed to start: ${logSummary(out.stderr || out.stdout) || 'no output'}.`);
    const code = Number(codeText);
    const log = logSummary(out.stdout.split(/\r?\n/).slice(3).join('\n'));
    const checked = await validateFile(deps, path);
    if (!checked.ok) {
      await cleanDir(deps, dir);
      return fail(`scrcpy failed (code ${codeText || 'unknown'}): ${checked.reason}${log ? ` (scrcpy: ${log})` : ''}.${code >= 128 ? ' scrcpy had to be killed (limit exceeded).' : ''} ${await fallbackAdvice(deps, serial)}`.trim());
    }
    return {
      tool: name, ok: true, serial, package: packageName, path, bytes: checked.bytes, durationSec: checked.durationSec ?? parsed.durationSec, focused: screen.focused,
      ...(code !== 0 ? { truncated: code >= 128 } : {}),
      message: code === 0 ? 'Recording finished; read the returned path or pass it to ffmpeg.' : `Recording copied (scrcpy exited with code ${codeText}).`,
    };
  }

  const started = await sh(deps, START_SCRIPT, [adbPath, ...parsed.argv]);
  const [dir = '', path = '', pidText = ''] = started.stdout.split(/\r?\n/);
  const pid = Number(pidText);
  if (!dir.startsWith('/') || !path.startsWith('/') || !Number.isSafeInteger(pid) || pid < 2) return fail(`scrcpy failed to start: ${logSummary(started.stderr || started.stdout) || 'no output'}.`);
  const recording: ScrcpyRecording = { serial, package: packageName, pid, dir, path, startedAt: now(), durationSec: parsed.durationSec };
  await deps.sleep(1500);
  if (!await isAlive(deps, recording)) {
    // A very short clip may already be over: a readable file proves scrcpy did record.
    const finished = await validateFile(deps, path);
    if (!finished.ok) {
      const log = logSummary((await sh(deps, LOG_SCRIPT, [dir])).stdout);
      await cleanDir(deps, dir);
      return fail(`scrcpy exited right at start${log ? `: ${log}` : ' without writing anything'}. Check the USB authorization and that no other scrcpy is using the device. ${await fallbackAdvice(deps, serial)}`.trim());
    }
  }
  const handle = newHandle();
  const map = await readMap(deps.recordings);
  map[handle] = recording;
  await writeMap(deps.recordings, map);
  return { tool: name, ok: true, serial, package: packageName, message: `scrcpy recording started (${parsed.durationSec} s max). Stop it with adb_scrcpy_record_stop.`, handle, durationSec: parsed.durationSec, focused: screen.focused };
}

/** Session end: stops every scrcpy recorder still running and deletes its local dir (same policy as screenrecord: nothing is kept). Best effort, never throws. */
export async function cleanupAllScrcpy(deps: Pick<ScrcpyDeps, 'processRun' | 'sleep'>, store: ScrcpyStore | undefined): Promise<string[]> {
  const map = await readMap(store);
  const done: string[] = [];
  for (const recording of Object.values(map)) {
    try {
      await terminate(deps, recording);
      if ((await cleanDir(deps, recording.dir)).code === 0) done.push(`${recording.serial}: ${recording.dir}`);
    } catch { /* process runner gone */ }
  }
  await writeMap(store, {});
  return done;
}
