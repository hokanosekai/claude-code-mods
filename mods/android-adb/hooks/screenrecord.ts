// Screen recording of the target app (blocking, or start/stop) and the systemui demo mode (clean
// status bar for screenshots and videos).
//
// The recording runs on the device (`screenrecord` writes under /data/local/tmp, always writable by
// the shell user), is pulled into a private local temp dir, and the device file is removed. A
// non-blocking recording is started detached on the device (`&`), so it outlives the hook call and
// the adb client; its handle lives in the plugin state, which lets session.end kill and delete
// whatever a forgotten start left behind.
//
// Demo mode changes the global setting `sysui_demo_allowed`: the previous value is read before the
// change, kept in the plugin state and written back by `exit` or at session end. Every enter and
// exit asks; there is no "for this session" answer.

import { redact } from './redact';
import { requirePackage, type DiagnosticArgs, type DiagnosticRun } from './diagnostics';
import type { ProcessRun } from './adb';
import { confirmAction, type Ask, type ApprovalState } from './approval';
import { checkForeground, type ScreenCheck } from './ui-tree';

const serialProp = { serial: { type: 'string', description: 'Target ADB serial.' } } as const;
const packageProp = { package: { type: 'string', description: 'applicationId expected in the foreground.' } } as const;
const recordProps = {
  ...serialProp,
  ...packageProp,
  durationSec: { type: 'number', description: 'Duration in seconds, 1 to 180 (15 by default). Android caps screenrecord at 180 s.' },
  bitRate: { type: 'number', description: 'Video bit rate in bit/s (e.g. 8000000), 100000 to 100000000. Android default otherwise.' },
  size: { type: 'string', description: 'Resolution WxH (e.g. 1080x2400). Native resolution otherwise.' },
  allowSystemUi: { type: 'boolean', description: 'Also accepts a system window opened by the app (file picker, permission dialog). Confirmation every time.' },
} as const;

export const screenrecordToolSchemas = [
  {
    name: 'adb_screenrecord',
    description: 'Call only after an explicit user request. Records the screen of the target application in the foreground (MP4, 180 s max), blocks while recording, copies the file into a local temporary folder, then deletes the copy on the device. Refuses when another app or a system window is in the foreground. Asks for confirmation (once per session possible). To keep control during the recording, use adb_screenrecord_start then adb_screenrecord_stop. Fails fast when the device has no screenrecord binary (some OEM builds): use adb_scrcpy_record then.',
    inputSchema: { type: 'object', properties: { ...recordProps }, additionalProperties: false },
  },
  {
    name: 'adb_screenrecord_start',
    description: 'Call only after an explicit user request. Starts a screen recording in the background on the device (same guards and parameters as adb_screenrecord) and returns a handle. The recording stops by itself after durationSec; adb_screenrecord_stop stops it, copies the MP4 locally and cleans up the device. One active recording per device; leftovers are removed at the end of the session.',
    inputSchema: { type: 'object', properties: { ...recordProps }, additionalProperties: false },
  },
  {
    name: 'adb_screenrecord_stop',
    description: 'Stops a recording started by adb_screenrecord_start, copies the MP4 into a local temporary folder and deletes the file on the device. Without a handle, takes the only active recording. If the copy fails while the file exists, it stays on the device and the tool can be called again; if it was never written (screenrecord missing or dead at start), the error cannot be replayed and the handle is dropped.',
    inputSchema: { type: 'object', properties: { handle: { type: 'string', description: 'Handle returned by adb_screenrecord_start.' } }, additionalProperties: false },
  },
  {
    name: 'adb_demo_mode',
    description: 'Call only after an explicit user request. Clean status bar for captures and videos: clock 9:41, full battery, full network, no notification (systemui demo mode). enter turns on sysui_demo_allowed (global setting) then sends the broadcasts; exit leaves the mode and puts sysui_demo_allowed back to its previous value. Confirmation on every call, never for the session. Restored at the end of the session if the user forgot.',
    inputSchema: { type: 'object', properties: { ...serialProp, action: { type: 'string', description: 'enter or exit.', enum: ['enter', 'exit'] } }, required: ['action'], additionalProperties: false },
  },
] as const;

export const DEMO_ACTION = 'com.android.systemui.demo';
const REMOTE_DIR = '/data/local/tmp';
const MAX_PULL_BYTES = 512 * 1024 * 1024;
const DEFAULT_DURATION_SEC = 15;
export const SCRCPY_HINT = 'adb_scrcpy_record records without screenrecord (scrcpy on the host).';
const presenceCache = new Map<string, boolean>();

type Props = DiagnosticArgs & { durationSec?: number; bitRate?: number; size?: string; allowSystemUi?: boolean; handle?: string; action?: string };
type Result = { tool: string; ok: boolean; message: string; serial: string; [key: string]: unknown };
type StoreLike = { get(): Promise<string>; set(value: string): Promise<void> };
export type RecordingStore = StoreLike;
export type DemoStore = StoreLike;
export type Recording = { serial: string; package: string; devicePath: string; startedAt: number; durationSec: number };

export type ScreenrecordDeps = {
  run: DiagnosticRun;
  /** One adb call with its own timeout, for the blocking recording. */
  runLong: (argv: string[], serial: string, timeoutMs: number) => ReturnType<DiagnosticRun>;
  focusRun?: DiagnosticRun;
  processRun: ProcessRun;
  adbPath?: string;
  ask: Ask;
  approval?: ApprovalState;
  recordings: RecordingStore;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  /** Per-device cache of the screenrecord probe; the module-level one when absent. */
  presence?: Map<string, boolean>;
};

export type DemoDeps = { run: DiagnosticRun; ask: Ask; store: DemoStore };

async function readMap<T>(store: StoreLike | undefined): Promise<Record<string, T>> {
  if (!store) return {};
  try { return JSON.parse((await store.get()) || '{}') as Record<string, T>; } catch { return {}; }
}

async function writeMap<T>(store: StoreLike | undefined, value: Record<string, T>): Promise<void> {
  if (!store) return;
  try { await store.set(JSON.stringify(value)); } catch { /* map not persisted */ }
}

function shortReason(result: { stderr?: string; error?: string; stdout?: string; exitCode?: number | null }): string {
  const raw = redact(result.stderr || result.error || result.stdout || '').trim();
  return (raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? `exit code ${String(result.exitCode ?? 'unknown')}`).slice(0, 200);
}

/** argv tail of `screenrecord`, validated. Never `--bugreport`. */
export function screenrecordArgs(args: Props, devicePath: string): { argv: string[]; durationSec: number } | { error: string } {
  const raw = args.durationSec ?? DEFAULT_DURATION_SEC;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1 || raw > 180) return { error: 'durationSec must be between 1 and 180.' };
  const durationSec = Math.ceil(raw);
  const argv = ['screenrecord', '--time-limit', String(durationSec)];
  if (args.bitRate !== undefined) {
    if (!Number.isSafeInteger(args.bitRate) || args.bitRate < 100_000 || args.bitRate > 100_000_000) return { error: 'bitRate must be an integer between 100000 and 100000000 (bit/s).' };
    argv.push('--bit-rate', String(args.bitRate));
  }
  if (args.size !== undefined) {
    if (typeof args.size !== 'string' || !/^[1-9]\d{2,4}x[1-9]\d{2,4}$/.test(args.size)) return { error: 'size must have the form WxH (e.g. 1080x2400).' };
    argv.push('--size', args.size);
  }
  argv.push(devicePath);
  return { argv, durationSec };
}

const logPathOf = (devicePath: string): string => `${devicePath}.log`;

/**
 * Checks once per device that the `screenrecord` binary exists (some OEM builds ship without it).
 * An unreadable answer (device offline, timeout) is reported but not cached.
 */
export async function probeScreenrecord(run: DiagnosticRun, serial: string, cache: Map<string, boolean> = presenceCache): Promise<{ ok: true } | { ok: false; message: string }> {
  const absent = 'screenrecord is missing on this device (common on some OEM builds): use adb_scrcpy_record.';
  const known = cache.get(serial);
  if (known !== undefined) return known ? { ok: true } : { ok: false, message: absent };
  const probe = await run(['shell', 'command', '-v', 'screenrecord'], serial);
  if (probe.ok) {
    const present = probe.stdout.includes('screenrecord');
    cache.set(serial, present);
    return present ? { ok: true } : { ok: false, message: absent };
  }
  if (probe.exitCode === 1 && !probe.stdout.trim() && !probe.stderr.trim() && !probe.timedOut) {
    cache.set(serial, false);
    return { ok: false, message: absent };
  }
  return { ok: false, message: `Cannot check that screenrecord is present: ${shortReason(probe)}.` };
}

async function readRemoteLog(run: DiagnosticRun, serial: string, path: string): Promise<string> {
  try {
    const log = await run(['shell', 'cat', path], serial);
    return log.ok && log.stdout.trim() ? shortReason({ stdout: log.stdout }) : '';
  } catch { return ''; }
}

function newHandle(): string {
  return `rec-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function devicePathOf(handle: string): string {
  return `${REMOTE_DIR}/android-adb-${handle}.mp4`;
}

/** Stops the remote screenrecord (SIGINT finalizes the MP4) and waits for it to exit. */
async function stopRemote(deps: Pick<ScreenrecordDeps, 'run' | 'sleep'>, serial: string, devicePath: string): Promise<void> {
  try {
    const killed = await deps.run(['shell', 'pkill', '-2', '-f', devicePath], serial);
    if (!killed.ok) {
      const pids = (await deps.run(['shell', 'pidof', 'screenrecord'], serial)).stdout.trim().split(/\s+/).filter((pid) => /^\d+$/.test(pid));
      if (pids.length === 1) await deps.run(['shell', 'kill', '-2', pids[0] ?? ''], serial);
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      const alive = await deps.run(['shell', 'pidof', 'screenrecord'], serial);
      if (!alive.ok || !alive.stdout.trim()) return;
      await deps.sleep(500);
    }
  } catch { /* device gone */ }
}

async function removeRemote(run: DiagnosticRun, serial: string, devicePath: string): Promise<boolean> {
  try { return (await run(['shell', 'rm', '-f', devicePath], serial)).ok; } catch { return false; }
}

/** Pulls the device file into a private local temp dir: prints the path and the size. */
async function pullRecording(deps: Pick<ScreenrecordDeps, 'processRun' | 'adbPath'>, serial: string, devicePath: string): Promise<{ ok: true; path: string; bytes: number } | { ok: false; message: string }> {
  const script = 'umask 077; dir=${TMPDIR:-/tmp}; case "$dir" in /*) ;; *) dir=/tmp ;; esac; dir=$(mktemp -d "$dir/android-adb-XXXXXX") || exit 1; path="$dir/screenrecord.mp4"; "$1" -s "$2" pull "$3" "$path" >/dev/null || { rm -rf -- "$dir"; exit 1; }; bytes=$(wc -c < "$path") || { rm -rf -- "$dir"; exit 1; }; if [ "$bytes" -gt "$4" ]; then rm -rf -- "$dir"; exit 2; fi; printf "%s\\n%s\\n" "$path" "$bytes"';
  const argv = ['sh', '-c', script, 'android-adb-screenrecord', deps.adbPath ?? 'adb', serial, devicePath, String(MAX_PULL_BYTES)];
  let output;
  try { output = await deps.processRun(argv, { timeoutMs: 120_000 }); } catch (error) { return { ok: false, message: `Copy failed:${redact(error instanceof Error ? error.message : String(error)).slice(0, 200)}` }; }
  const code = output.exitCode ?? output.code;
  if (code === 2) return { ok: false, message: 'Recording larger than 512 MiB, copy abandoned.' };
  if (code !== 0) return { ok: false, message: 'Copying the recording to the local disk failed.' };
  const [path, bytesValue] = (output.stdout ?? '').split(/\r?\n/);
  const bytes = Number(bytesValue);
  if (!path || !path.startsWith('/') || !Number.isSafeInteger(bytes) || bytes < 8) return { ok: false, message: 'Recording missing or empty (FLAG_SECURE protected screen or stopped too early).' };
  return { ok: true, path, bytes };
}

export async function runScreenrecord(name: string, args: Props, serial: string, selectedPackage: string, deps: ScreenrecordDeps): Promise<Result> {
  const failure = (message: string, extra: Record<string, unknown> = {}): Result => ({ tool: name, ok: false, serial, message, ...extra });
  const now = deps.now ?? (() => Date.now());

  if (name === 'adb_screenrecord_stop') {
    const map = await readMap<Recording>(deps.recordings);
    const handles = Object.entries(map).filter(([, recording]) => recording.serial === serial).map(([handle]) => handle);
    const handle = typeof args.handle === 'string' && args.handle ? args.handle : handles.length === 1 ? handles[0] : '';
    if (!handle) return failure(handles.length ? `Several active recordings: pass handle among ${handles.join(', ')}.` : 'No active recording for this device.');
    const recording = map[handle];
    if (!recording) return failure(`Unknown handle: ${handle}.`);
    await stopRemote(deps, recording.serial, recording.devicePath);
    const logPath = logPathOf(recording.devicePath);
    const exists = await deps.run(['shell', 'ls', recording.devicePath], recording.serial);
    if (!exists.ok) {
      if (!/No such file|not found/i.test(`${exists.stderr}${exists.stdout}`)) return failure(`Cannot check the file on the device: ${shortReason(exists)}. Call adb_screenrecord_stop again.`, { handle, retryable: true });
      // Nothing was ever written: a retry cannot succeed, so the handle goes.
      const reason = await readRemoteLog(deps.run, recording.serial, logPath);
      await removeRemote(deps.run, recording.serial, logPath);
      delete map[handle];
      await writeMap(deps.recordings, map);
      return failure(`The recording never produced a file${reason ? ` (screenrecord: ${reason})` : ''}; nothing to copy, handle dropped. ${SCRCPY_HINT}`, { handle, retryable: false });
    }
    const pulled = await pullRecording(deps, recording.serial, recording.devicePath);
    if (!pulled.ok) {
      // Empty or oversized files are not worth keeping; a transient pull failure stays retryable.
      if (!/missing|larger/.test(pulled.message)) return failure(`${pulled.message} The file stays on the device: call adb_screenrecord_stop again.`, { handle, retryable: true });
    }
    const removed = await removeRemote(deps.run, recording.serial, recording.devicePath);
    await removeRemote(deps.run, recording.serial, logPath);
    delete map[handle];
    await writeMap(deps.recordings, map);
    if (!pulled.ok) return failure(pulled.message, { handle, deviceFileRemoved: removed });
    const elapsed = Math.min(recording.durationSec, Math.max(0, Math.round((now() - recording.startedAt) / 1000)));
    return { tool: name, ok: true, serial, package: recording.package, message: 'Recording copied; read the returned path or pass it to ffmpeg.', handle, path: pulled.path, bytes: pulled.bytes, durationSec: elapsed, deviceFileRemoved: removed };
  }

  const packageName = requirePackage(args, selectedPackage);
  const fail = (message: string, extra: Record<string, unknown> = {}): Result => ({ ...failure(message, extra), package: packageName });
  const handle = newHandle();
  const devicePath = devicePathOf(handle);
  const parsed = screenrecordArgs(args, devicePath);
  if ('error' in parsed) return fail(parsed.error);
  const focusRun = deps.focusRun ?? deps.run;
  const foreground = (): Promise<ScreenCheck> => checkForeground(packageName, (argv) => focusRun(argv, serial), args.allowSystemUi === true);
  const blocking = name === 'adb_screenrecord';

  const probe = await probeScreenrecord(deps.run, serial, deps.presence);
  if (!probe.ok) return fail(probe.message);

  if (!blocking) {
    const active = Object.values(await readMap<Recording>(deps.recordings)).find((recording) => recording.serial === serial);
    if (active) return fail('A recording is already active on this device: stop it with adb_screenrecord_stop.');
  }
  const screen = await foreground();
  if (!screen.ok) return fail(screen.message.replace('action refused', 'recording refused'));
  const command = `adb -s ${serial} shell ${parsed.argv.join(' ')}`;
  const details = [`Duration: ${parsed.durationSec} s${blocking ? ' (the call blocks until the end)' : ' (in the background)'}`, ...(screen.viaSystemUi ? [`System window: ${screen.focused}`] : [])];
  if (!await confirmAction(deps.ask, deps.approval, { command, serial, packageName, allowSession: !screen.viaSystemUi, details, question: 'Confirm this screen recording?' })) return fail('Action cancelled or confirmation unavailable.');
  const recheck = await foreground();
  if (!recheck.ok || recheck.focused !== screen.focused) return fail('Focus changed after confirmation; recording refused.');

  if (!blocking) {
    // Detached on the device: it outlives this hook call and the adb client, and ends by itself at the time limit.
    // Its stderr goes to a device log, so a binary that dies at once can be explained.
    const logPath = logPathOf(devicePath);
    const abort = async (message: string): Promise<Result> => {
      await removeRemote(deps.run, serial, devicePath);
      await removeRemote(deps.run, serial, logPath);
      return fail(message);
    };
    const started = await deps.run(['shell', `nohup ${parsed.argv.join(' ')} </dev/null >${logPath} 2>&1 &`], serial);
    if (!started.ok) return abort(`Start failed: ${shortReason(started)}. ${SCRCPY_HINT}`);
    await deps.sleep(1200);
    const alive = await deps.run(['shell', 'pidof', 'screenrecord'], serial);
    if (!alive.ok || !alive.stdout.trim()) {
      // A one-second clip may already be over; a file on the device proves the process did start.
      const written = await deps.run(['shell', 'ls', devicePath], serial);
      if (!written.ok) {
        const reason = await readRemoteLog(deps.run, serial, logPath);
        return abort(`screenrecord exited right at start${reason ? `: ${reason}` : ' without writing anything'}. ${SCRCPY_HINT}`);
      }
    }
    const map = await readMap<Recording>(deps.recordings);
    map[handle] = { serial, package: packageName, devicePath, startedAt: now(), durationSec: parsed.durationSec };
    await writeMap(deps.recordings, map);
    return { tool: name, ok: true, serial, package: packageName, message: `Recording started (${parsed.durationSec} s max). Stop it with adb_screenrecord_stop.`, handle, durationSec: parsed.durationSec, focused: screen.focused };
  }

  let cleanExit = false;
  try {
    const result = await deps.runLong(['shell', ...parsed.argv], serial, (parsed.durationSec + 10) * 1000);
    cleanExit = result.ok;
    if (!result.ok && !result.timedOut) {
      // screenrecord may exit non-zero after writing a usable file (SIGINT, size change): try the pull anyway.
      const pulledAnyway = await pullRecording(deps, serial, devicePath);
      if (!pulledAnyway.ok) return fail(`screenrecord failed: ${shortReason(result)}. ${SCRCPY_HINT}`);
      return { tool: name, ok: true, serial, package: packageName, message: 'Recording copied (screenrecord exited with a non-zero code).', path: pulledAnyway.path, bytes: pulledAnyway.bytes, durationSec: parsed.durationSec, focused: screen.focused };
    }
    if (result.timedOut) return fail('screenrecord did not return in time; recording stopped and deleted from the device.', { timedOut: true });
    const pulled = await pullRecording(deps, serial, devicePath);
    if (!pulled.ok) return fail(pulled.message);
    return { tool: name, ok: true, serial, package: packageName, message: 'Recording copied; read the returned path or pass it to ffmpeg.', path: pulled.path, bytes: pulled.bytes, durationSec: parsed.durationSec, focused: screen.focused };
  } finally {
    if (!cleanExit) await stopRemote(deps, serial, devicePath);
    await removeRemote(deps.run, serial, devicePath);
  }
}

/** Session end: kills every recording still running and deletes its device file. Best effort, never throws. */
export async function cleanupAllRecordings(deps: Pick<ScreenrecordDeps, 'run' | 'sleep'>, store: RecordingStore | undefined): Promise<string[]> {
  const map = await readMap<Recording>(store);
  const done: string[] = [];
  for (const recording of Object.values(map)) {
    await stopRemote(deps, recording.serial, recording.devicePath);
    await removeRemote(deps.run, recording.serial, logPathOf(recording.devicePath));
    if (await removeRemote(deps.run, recording.serial, recording.devicePath)) done.push(`${recording.serial}: ${recording.devicePath}`);
  }
  await writeMap(store, {});
  return done;
}

// ---- demo mode ----

const demoBroadcast = (...extras: string[]): string[] => ['shell', 'am', 'broadcast', '-a', DEMO_ACTION, ...extras.flatMap((extra) => ['-e', ...extra.split(' ')])];

/** The broadcast sequence of `enter`: fixed clock 9:41, full battery, full signal, no notifications. */
export function demoEnterCommands(): string[][] {
  return [
    demoBroadcast('command enter'),
    demoBroadcast('command clock', 'hhmm 0941'),
    demoBroadcast('command battery', 'level 100', 'plugged false'),
    demoBroadcast('command network', 'wifi show', 'level 4', 'fully true'),
    demoBroadcast('command network', 'mobile show', 'datatype none', 'level 4', 'fully true'),
    demoBroadcast('command notifications', 'visible false'),
    demoBroadcast('command bars', 'mode transparent'),
  ];
}

export const demoExitCommand = (): string[] => demoBroadcast('command exit');
const putAllowed = (value: string): string[] => ['shell', 'settings', 'put', 'global', 'sysui_demo_allowed', value];

type DemoState = { previous: string | null };

/** Leaves demo mode and writes the previous setting back; the state entry goes only when both worked. */
async function leaveDemo(run: DiagnosticRun, serial: string, state: DemoState | undefined): Promise<{ ok: boolean; restoredTo: string; reasons: string[] }> {
  const restoredTo = state?.previous && /^[0-9]+$/.test(state.previous) ? state.previous : '0';
  const reasons: string[] = [];
  try {
    const exit = await run(demoExitCommand(), serial);
    if (!exit.ok) reasons.push(`broadcast exit : ${shortReason(exit)}`);
  } catch (error) { reasons.push(`broadcast exit : ${error instanceof Error ? error.message : String(error)}`); }
  let restored = false;
  try {
    const put = await run(putAllowed(restoredTo), serial);
    restored = put.ok;
    if (!put.ok) reasons.push(`settings put : ${shortReason(put)}`);
  } catch (error) { reasons.push(`settings put : ${error instanceof Error ? error.message : String(error)}`); }
  return { ok: restored, restoredTo, reasons };
}

export async function runDemoMode(args: Props, serial: string, deps: DemoDeps): Promise<Result> {
  const name = 'adb_demo_mode';
  const failure = (message: string, extra: Record<string, unknown> = {}): Result => ({ tool: name, ok: false, serial, message, ...extra });
  const action = args.action;
  if (action !== 'enter' && action !== 'exit') return failure('action must be enter or exit.');
  const map = await readMap<DemoState>(deps.store);
  const known = map[serial];

  if (action === 'enter') {
    const commands = demoEnterCommands();
    let previous: string | null = known ? known.previous : null;
    if (!known) {
      const read = await deps.run(['shell', 'settings', 'get', 'global', 'sysui_demo_allowed'], serial);
      const value = read.ok ? read.stdout.trim() : '';
      previous = /^[0-9]+$/.test(value) ? value : null;
    }
    const question = [
      `Commands:`, `  adb -s ${serial} ${putAllowed('1').join(' ')}`, ...commands.map((argv) => `  adb -s ${serial} ${argv.join(' ')}`),
      `Target serial: ${serial}`,
      `Changes the GLOBAL system setting sysui_demo_allowed (current value: ${previous ?? 'unknown'}) and freezes the status bar (9:41, battery 100%, full network, no notification).`,
      `adb_demo_mode exit (or the end of the session) leaves the mode and puts sysui_demo_allowed back to ${previous ?? '0'}.`,
      'Confirm?',
    ].join('\n');
    let answer = '';
    try { answer = await deps.ask(question, ['Yes, enable', 'Cancel']); } catch { return failure('Action cancelled or confirmation unavailable.'); }
    if (answer !== 'Yes, enable') return failure('Action cancelled.');
    // The previous value is stored before the first change, so a failure halfway can still be undone.
    map[serial] = { previous };
    await writeMap(deps.store, map);
    const put = await deps.run(putAllowed('1'), serial);
    if (!put.ok) {
      const left = await leaveDemo(deps.run, serial, map[serial]);
      if (left.ok) { delete map[serial]; await writeMap(deps.store, map); }
      return failure(`settings put global sysui_demo_allowed failed: ${shortReason(put)}.${/WRITE_SECURE_SETTINGS|WRITE_SETTINGS|SecurityException/.test(`${put.stderr}${put.error ?? ''}`) ? ' The adb shell lacks the permission to write this setting on this device.' : ''} Nothing was changed: the status bar cannot be frozen here (known on some OEM builds), it will have to be cleaned up in post-production.`);
    }
    const applied: string[] = [];
    for (const argv of commands) {
      const result = await deps.run(argv, serial);
      if (!result.ok) {
        const left = await leaveDemo(deps.run, serial, map[serial]);
        if (left.ok) { delete map[serial]; await writeMap(deps.store, map); }
        return failure(`${argv.slice(1).join(' ')} failed: ${shortReason(result)}. Demo mode cancelled${left.ok ? `, sysui_demo_allowed put back to ${left.restoredTo}` : ` (restore incomplete: ${left.reasons.join('; ')}; it will be retried at the end of the session)`}.`, { applied });
      }
      applied.push(argv.slice(1).join(' '));
    }
    return { tool: name, ok: true, serial, message: `Demo mode active (9:41, battery 100%, full network, no notification). adb_demo_mode exit puts sysui_demo_allowed back to ${previous ?? '0'}.`, previousAllowed: previous, willRestore: true };
  }

  const target = known?.previous ?? null;
  const question = [
    `Commands:`, `  adb -s ${serial} ${demoExitCommand().join(' ')}`, `  adb -s ${serial} ${putAllowed(known && target !== null ? target : '0').join(' ')}`,
    `Target serial: ${serial}`,
    `Leaves demo mode and puts the GLOBAL setting sysui_demo_allowed back to ${known && target !== null ? target : '0'}${known ? '' : ' (original value unknown)'}.`,
    'Confirm?',
  ].join('\n');
  let answer = '';
  try { answer = await deps.ask(question, ['Yes, leave', 'Cancel']); } catch { return failure('Action cancelled or confirmation unavailable.'); }
  if (answer !== 'Yes, leave') return failure('Action cancelled.');
  const left = await leaveDemo(deps.run, serial, known);
  if (!left.ok) return failure(`Restoring sysui_demo_allowed is incomplete: ${left.reasons.join('; ')}. The state stays remembered; call exit again or wait for the end of the session.`, { willRestore: true });
  delete map[serial];
  await writeMap(deps.store, map);
  return { tool: name, ok: true, serial, message: `Demo mode left, sysui_demo_allowed put back to ${left.restoredTo}.${left.reasons.length ? ` Warning: ${left.reasons.join('; ')}.` : ''}`, restoredTo: left.restoredTo };
}

/** Session end: leaves every demo mode left active and restores the previous setting. Best effort, never throws. */
export async function restoreAllDemoMode(run: DiagnosticRun, store: DemoStore | undefined): Promise<string[]> {
  const map = await readMap<DemoState>(store);
  const done: string[] = [];
  const remaining: Record<string, DemoState> = {};
  for (const [serial, state] of Object.entries(map)) {
    const left = await leaveDemo(run, serial, state);
    if (left.ok) done.push(`${serial}: sysui_demo_allowed=${left.restoredTo}`); else remaining[serial] = state;
  }
  await writeMap(store, remaining);
  return done;
}
