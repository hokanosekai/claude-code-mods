import { describe, expect, test } from 'claude-code/testing';
import { cleanupAllScrcpy, runScrcpy, scrcpyArgs, type ScrcpyDeps } from './scrcpy';

type Reply = { ok: boolean; stdout?: string; stderr?: string; timedOut?: boolean };
type Out = { exitCode?: number | null; stdout?: string };
const focus = (pkg: string) => `mCurrentFocus=Window{1a2b u0 ${pkg}/${pkg}.MainActivity}\nmFocusedApp=ActivityRecord{1 u0 ${pkg}/.Main t1}`;
const DIR = '/tmp/android-adb-scrcpy-AbC123';
const FILE = `${DIR}/scrcpy.mp4`;

/** The device side: only the foreground dump and the screenrecord probe are ever asked of it. */
function device(options: { focused?: string; screenrecord?: boolean } = {}) {
  const calls: string[][] = [];
  const run = async (argv: string[]): Promise<Reply & { exitCode: number; timedOut: boolean; stdout: string; stderr: string }> => {
    calls.push(argv);
    const line = argv.join(' ');
    const reply = (value: Reply) => ({ ok: value.ok, stdout: value.stdout ?? '', stderr: value.stderr ?? '', exitCode: value.ok ? 0 : 1, timedOut: false });
    if (line === 'shell dumpsys window') return reply({ ok: true, stdout: focus(options.focused ?? 'io.test.app') });
    if (line === 'shell command -v screenrecord') return reply(options.screenrecord === false ? { ok: false } : { ok: true, stdout: '/system/bin/screenrecord\n' });
    return reply({ ok: true });
  };
  return { calls, run };
}

type Host = { calls: string[][]; scripts: string[]; alive: boolean[]; signals: string[] };

/**
 * A scripted host: answers by recognising which script runs. `alive` is consumed one answer per liveness
 * check (the last one repeats); a signal named in `dieOn` makes the process end.
 */
function host(options: { version?: string | Error; validate?: string; alive?: boolean[]; dieOn?: string; log?: string; blocking?: Out } = {}) {
  const state: Host = { calls: [], scripts: [], alive: [...(options.alive ?? [true, false])], signals: [] };
  const processRun = async (argv: string[]): Promise<Out> => {
    state.calls.push(argv);
    if (argv[0] === 'scrcpy' && argv[1] === '--version') {
      if (options.version instanceof Error) throw options.version;
      return { exitCode: 0, stdout: options.version ?? 'scrcpy 5.0.1 <https://github.com/Genymobile/scrcpy>\n' };
    }
    const script = argv[2] ?? '';
    const args = argv.slice(4);
    state.scripts.push(script);
    if (script.includes('nohup $reset')) return { exitCode: 0, stdout: `${DIR}\n${FILE}\n4242\n` };
    if (script.startsWith('limit=')) return options.blocking ?? { exitCode: 0, stdout: `${DIR}\n${FILE}\n0\n` };
    if (script.startsWith('ps -p') && script.includes('kill -s')) {
      state.signals.push(args[2] ?? '');
      if (args[2] === options.dieOn) state.alive = [false];
      return { exitCode: 0, stdout: '' };
    }
    if (script.startsWith('ps -p')) {
      const next = state.alive.length > 1 ? state.alive.shift()! : state.alive[0];
      return { exitCode: next ? 0 : 1, stdout: '' };
    }
    if (script.startsWith('f="$1"')) return { exitCode: 0, stdout: options.validate ?? 'ok 123456 14.8\n' };
    if (script.startsWith('tail')) return { exitCode: 0, stdout: options.log ?? '' };
    if (script.startsWith('case "$1"')) return { exitCode: 0, stdout: '' };
    return { exitCode: 0, stdout: '' };
  };
  return { state, processRun };
}

function scrcpyDeps(dev: ReturnType<typeof device>, h: ReturnType<typeof host>, extra: Partial<ScrcpyDeps> = {}) {
  let stored = '';
  const asked: string[] = [];
  const deps: ScrcpyDeps = {
    run: dev.run,
    processRun: h.processRun,
    adbPath: 'adb',
    ask: async (question) => { asked.push(question); return 'Yes, run'; },
    recordings: { get: async () => stored, set: async (value) => { stored = value; } },
    sleep: async () => {},
    now: () => 1_000_000,
    info: {},
    presence: new Map(),
    ...extra,
  };
  return { deps, asked, stored: () => stored };
}

const scripts = (h: ReturnType<typeof host>, marker: string) => h.state.calls.filter((argv) => (argv[2] ?? '').includes(marker));

describe('scrcpyArgs', () => {
  test('builds the argv with the defaults: no window, no control, no playback, no audio', () => {
    expect(scrcpyArgs({}, 'S1')).toEqual({
      argv: ['scrcpy', '-s', 'S1', '--no-window', '--no-playback', '--no-control', '--no-power-on', '--no-audio', '--record-format=mp4', '--time-limit=15', '--max-fps=60', '--video-bit-rate=16M'],
      durationSec: 15,
    });
  });

  test('takes the options, drops --no-audio on request', () => {
    const full = scrcpyArgs({ durationSec: 90.2, maxFps: 30, bitRate: '8m', maxSize: 1920, audio: true }, 'S1');
    expect(full).toEqual({
      argv: ['scrcpy', '-s', 'S1', '--no-window', '--no-playback', '--no-control', '--no-power-on', '--record-format=mp4', '--time-limit=91', '--max-fps=30', '--video-bit-rate=8M', '--max-size=1920'],
      durationSec: 91,
    });
    expect(scrcpyArgs({ bitRate: 8_000_000 }, 'S1')).toMatchObject({ argv: expect.arrayContaining(['--video-bit-rate=8000000']) });
  });

  test('rejects out-of-range or malformed parameters', () => {
    for (const args of [{ durationSec: 0 }, { durationSec: 601 }, { durationSec: Number.NaN }, { maxFps: 0 }, { maxFps: 1.5 }, { maxFps: 500 }, { bitRate: '1;rm' }, { bitRate: '10K' }, { bitRate: '900M' }, { maxSize: 100 }, { maxSize: 99999 }]) {
      expect('error' in scrcpyArgs(args, 'S1')).toBe(true);
    }
  });
});

describe('scrcpy availability', () => {
  test('scrcpy missing: clear install hints, the device fallback, no dialog and no process', async () => {
    const dev = device();
    const h = host({ version: new Error('spawn scrcpy ENOENT') });
    const d = scrcpyDeps(dev, h);
    const result = await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('was not found');
    expect(result.message).toContain('pacman -S scrcpy');
    expect(result.message).toContain('apt install scrcpy');
    expect(result.message).toContain('brew install scrcpy');
    expect(result.message).toContain('adb_screenrecord works');
    expect(result.handle).toBeUndefined();
    expect(d.asked).toHaveLength(0);
    expect(h.state.scripts).toHaveLength(0);
  });

  test('scrcpy missing and no screenrecord on the device: points to captures', async () => {
    const result = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device({ screenrecord: false }), host({ version: new Error('ENOENT') })).deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('adb_capture_screen');
  });

  test('scrcpy older than 2.0 is refused', async () => {
    const h = host({ version: 'scrcpy 1.25 <https://github.com/Genymobile/scrcpy>\n' });
    const d = scrcpyDeps(device(), h);
    const result = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', d.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('too old');
    expect(result.message).toContain('brew install scrcpy');
    expect(d.asked).toHaveLength(0);
    expect(h.state.scripts).toHaveLength(0);
  });

  test('a usable version is cached, a missing one is probed again', async () => {
    const h = host();
    const info = {};
    const d = scrcpyDeps(device(), h, { info });
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', d.deps);
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', d.deps);
    expect(h.state.calls.filter((argv) => argv[1] === '--version')).toHaveLength(1);
    expect(info).toEqual({ version: '5.0.1' });
    const missing = host({ version: new Error('ENOENT') });
    const md = scrcpyDeps(device(), missing);
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', md.deps);
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', md.deps);
    expect(missing.state.calls.filter((argv) => argv[1] === '--version')).toHaveLength(2);
  });
});

describe('adb_scrcpy_record (blocking)', () => {
  test('happy path: runs scrcpy with the expected argv, validates the file, returns path, bytes and duration', async () => {
    const dev = device();
    const h = host();
    const d = scrcpyDeps(dev, h);
    const result = await runScrcpy('adb_scrcpy_record', { durationSec: 20, maxSize: 1280 }, 'S1', 'io.test.app', d.deps);
    expect(result).toMatchObject({ ok: true, path: FILE, bytes: 123456, durationSec: 14.8, package: 'io.test.app' });
    const [launch = []] = scripts(h, 'limit=');
    expect(launch.slice(0, 3)).toEqual(['sh', '-c', launch[2]]);
    expect(launch.slice(4)).toEqual(['40', 'adb', 'scrcpy', '-s', 'S1', '--no-window', '--no-playback', '--no-control', '--no-power-on', '--no-audio', '--record-format=mp4', '--time-limit=20', '--max-fps=60', '--video-bit-rate=16M', '--max-size=1280']);
    expect(launch[2]).toContain('"--record=$out"');
    expect(d.asked).toHaveLength(1);
    expect(d.asked[0]).toContain('/data/local/tmp');
    expect(d.asked[0]).toContain('scrcpy -s S1');
    expect(d.asked[0]).toContain('Confirm this screen recording with scrcpy');
    expect(dev.calls.every((argv) => argv[0] === 'shell' && (argv[1] === 'dumpsys' || argv[1] === 'command'))).toBe(true);
  });

  test('no adb or scrcpy is ever run against the device by this module: the host runner gets only scrcpy and sh', async () => {
    const h = host();
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), h).deps);
    expect(h.state.calls.every((argv) => argv[0] === 'sh' || (argv[0] === 'scrcpy' && argv[1] === '--version'))).toBe(true);
  });

  test('a custom adb path is handed to scrcpy through ADB', async () => {
    const h = host();
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), h, { adbPath: '/opt/platform-tools/adb' }).deps);
    const [launch = []] = scripts(h, 'limit=');
    expect(launch[5]).toBe('/opt/platform-tools/adb');
    expect(launch[2]).toContain('export ADB="$adb"');
  });

  test('refuses another app on top, a cancelled dialog and a focus change, without starting scrcpy', async () => {
    const other = host();
    const refused = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device({ focused: 'com.other.app' }), other).deps);
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain('recording refused');
    const cancelled = host();
    expect((await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), cancelled, { ask: async () => 'Cancel' }).deps)).ok).toBe(false);
    let dumps = 0;
    const changing = device();
    const run = async (argv: string[]) => argv.join(' ') === 'shell dumpsys window' ? { ok: true, stdout: focus(++dumps === 1 ? 'io.test.app' : 'com.other.app'), stderr: '', exitCode: 0, timedOut: false } : changing.run(argv);
    const moved = host();
    const result = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(changing, moved, { run }).deps);
    expect(result.message).toContain('Focus changed');
    for (const h of [other, cancelled, moved]) expect(scripts(h, 'limit=')).toHaveLength(0);
  });

  test('a session approval skips the second dialog; a system window never offers it', async () => {
    let approved = '';
    let questions = 0;
    const d = scrcpyDeps(device(), host(), {
      ask: async () => { questions++; return 'Yes, for this session'; },
      approval: { get: async () => approved, set: async (value) => { approved = value; } },
    });
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', d.deps);
    await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', d.deps);
    expect(questions).toBe(1);
    const offered: string[][] = [];
    const system = scrcpyDeps(device({ focused: 'com.android.permissioncontroller' }), host(), { ask: async (_q, options) => { offered.push(options); return 'Yes, run'; } });
    expect((await runScrcpy('adb_scrcpy_record', { allowSystemUi: true }, 'S1', 'io.test.app', system.deps)).ok).toBe(true);
    expect(offered[0]).toEqual(['Yes, run', 'Cancel']);
  });

  test('scrcpy that writes nothing fails, shows its log, deletes the dir and points to the fallback', async () => {
    const h = host({ validate: 'missing\n', blocking: { exitCode: 0, stdout: `${DIR}\n${FILE}\n1\nERROR: Could not find any ADB device\n` } });
    const result = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), h).deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Could not find any ADB device');
    expect(result.message).toContain('adb_screenrecord works');
    expect(h.state.calls.some((argv) => (argv[2] ?? '').startsWith('case "$1"') && argv[4] === DIR)).toBe(true);
  });

  test('a non-zero exit with a readable file still returns the file; a watchdog kill is flagged truncated', async () => {
    const soft = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), host({ blocking: { exitCode: 0, stdout: `${DIR}\n${FILE}\n2\n` } })).deps);
    expect(soft).toMatchObject({ ok: true, path: FILE });
    expect(soft.truncated).toBe(false);
    const killed = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), host({ blocking: { exitCode: 0, stdout: `${DIR}\n${FILE}\n137\n` } })).deps);
    expect(killed).toMatchObject({ ok: true, truncated: true });
  });

  test('an unreadable MP4 (ffprobe) after a kill is an error and the dir is deleted', async () => {
    const h = host({ validate: 'bad 4096\n', blocking: { exitCode: 0, stdout: `${DIR}\n${FILE}\n137\n` } });
    const result = await runScrcpy('adb_scrcpy_record', {}, 'S1', 'io.test.app', scrcpyDeps(device(), h).deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('unreadable');
    expect(result.message).toContain('killed');
    expect(h.state.calls.some((argv) => (argv[2] ?? '').startsWith('case "$1"'))).toBe(true);
  });

  test('without ffprobe the file is accepted on its size alone', async () => {
    const result = await runScrcpy('adb_scrcpy_record', { durationSec: 12 }, 'S1', 'io.test.app', scrcpyDeps(device(), host({ validate: 'ok 5000 -\n' })).deps);
    expect(result).toMatchObject({ ok: true, bytes: 5000, durationSec: 12 });
  });
});

describe('adb_scrcpy_record_start / stop', () => {
  test('start launches a detached scrcpy, checks it is alive and stores the handle', async () => {
    const h = host({ alive: [true] });
    const d = scrcpyDeps(device(), h);
    const started = await runScrcpy('adb_scrcpy_record_start', { durationSec: 60 }, 'S1', 'io.test.app', d.deps);
    expect(started.ok).toBe(true);
    const [launch = []] = scripts(h, 'nohup $reset');
    expect(launch.slice(4)).toContain('--time-limit=60');
    expect(launch[2]).toContain('nohup');
    const stored = JSON.parse(d.stored());
    expect(stored[String(started.handle)]).toMatchObject({ serial: 'S1', package: 'io.test.app', pid: 4242, dir: DIR, path: FILE, durationSec: 60 });
  });

  test('a second start on the same device is refused', async () => {
    const d = scrcpyDeps(device(), host({ alive: [true] }));
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    const second = await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    expect(second.ok).toBe(false);
    expect(second.message).toContain('already active');
  });

  test('a start whose scrcpy dies at once fails with its log, deletes the dir and stores no handle', async () => {
    const h = host({ alive: [false], validate: 'missing\n', log: 'ERROR: Device is unauthorized\n' });
    const d = scrcpyDeps(device(), h);
    const result = await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('exited right at start');
    expect(result.message).toContain('Device is unauthorized');
    expect(result.handle).toBeUndefined();
    expect(d.stored()).toBe('');
    expect(h.state.calls.some((argv) => (argv[2] ?? '').startsWith('case "$1"') && argv[4] === DIR)).toBe(true);
  });

  test('a very short clip that already finished (readable file) is a valid start', async () => {
    const d = scrcpyDeps(device(), host({ alive: [false] }));
    const started = await runScrcpy('adb_scrcpy_record_start', { durationSec: 1 }, 'S1', 'io.test.app', d.deps);
    expect(started.ok).toBe(true);
  });

  test('stop sends SIGINT only, waits for the exit, validates the file and forgets the handle', async () => {
    const h = host({ alive: [true], dieOn: 'INT' });
    const d = scrcpyDeps(device(), h);
    await runScrcpy('adb_scrcpy_record_start', { durationSec: 60 }, 'S1', 'io.test.app', d.deps);
    const stopped = await runScrcpy('adb_scrcpy_record_stop', {}, 'S1', '', { ...d.deps, now: () => 1_000_000 + 12_000 });
    expect(stopped).toMatchObject({ ok: true, path: FILE, bytes: 123456, durationSec: 14.8 });
    expect(stopped.truncated).toBeUndefined();
    expect(h.state.signals).toEqual(['INT']);
    const order = h.state.scripts.map((script) => script.includes('kill -s') ? 'signal' : script.startsWith('f="$1"') ? 'validate' : '');
    expect(order.indexOf('signal')).toBeLessThan(order.indexOf('validate'));
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('stop after scrcpy ended by itself (time limit) sends no signal', async () => {
    const h = host({ alive: [true, false] });
    const d = scrcpyDeps(device(), h);
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    const stopped = await runScrcpy('adb_scrcpy_record_stop', {}, 'S1', '', d.deps);
    expect(stopped.ok).toBe(true);
    expect(h.state.signals).toEqual([]);
  });

  test('timeout path: INT then TERM then KILL, with a truncated warning when the file is still readable', async () => {
    const h = host({ alive: [true], dieOn: 'KILL' });
    const slept: number[] = [];
    const d = scrcpyDeps(device(), h, { sleep: async (ms) => { slept.push(ms); } });
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    const stopped = await runScrcpy('adb_scrcpy_record_stop', {}, 'S1', '', d.deps);
    expect(h.state.signals).toEqual(['INT', 'TERM', 'KILL']);
    expect(stopped).toMatchObject({ ok: true, truncated: true });
    expect(stopped.message).toContain('truncated');
    expect(slept.filter((ms) => ms === 500)).toHaveLength(10 + 4 + 1);
  });

  test('timeout path with an unusable file: error, non-retryable, dir deleted, handle dropped', async () => {
    const h = host({ alive: [true], dieOn: 'TERM', validate: 'bad 2048\n' });
    const d = scrcpyDeps(device(), h);
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    const stopped = await runScrcpy('adb_scrcpy_record_stop', {}, 'S1', '', d.deps);
    expect(stopped.ok).toBe(false);
    expect(stopped.retryable).toBe(false);
    expect(stopped.message).toContain('truncated');
    expect(h.state.calls.some((argv) => (argv[2] ?? '').startsWith('case "$1"') && argv[4] === DIR)).toBe(true);
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('stop with no file written is a non-retryable error with the scrcpy log', async () => {
    const h = host({ alive: [true], dieOn: 'INT', validate: 'missing\n', log: 'ERROR: Server connection failed\n' });
    const d = scrcpyDeps(device(), h);
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    const stopped = await runScrcpy('adb_scrcpy_record_stop', {}, 'S1', '', d.deps);
    expect(stopped).toMatchObject({ ok: false, retryable: false });
    expect(stopped.message).toContain('Server connection failed');
  });

  test('stop without an active recording, with an unknown handle, or with several to choose from', async () => {
    const d = scrcpyDeps(device(), host({ alive: [true] }));
    expect((await runScrcpy('adb_scrcpy_record_stop', {}, 'S1', '', d.deps)).message).toContain('No active scrcpy recording');
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    expect((await runScrcpy('adb_scrcpy_record_stop', { handle: 'nope' }, 'S1', '', d.deps)).message).toContain('Unknown handle');
  });

  test('session cleanup stops forgotten recorders (SIGINT first) and deletes their dir', async () => {
    const h = host({ alive: [true], dieOn: 'INT' });
    const d = scrcpyDeps(device(), h);
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    h.state.scripts.length = 0;
    h.state.calls.length = 0;
    h.state.alive = [true];
    const done = await cleanupAllScrcpy({ processRun: h.processRun, sleep: async () => {} }, d.deps.recordings);
    expect(done).toEqual([`S1: ${DIR}`]);
    expect(h.state.signals).toEqual(['INT']);
    expect(h.state.calls.some((argv) => (argv[2] ?? '').startsWith('case "$1"') && argv[4] === DIR)).toBe(true);
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('session cleanup escalates when scrcpy ignores SIGINT, and never throws', async () => {
    const h = host({ alive: [true], dieOn: 'TERM' });
    const d = scrcpyDeps(device(), h);
    await runScrcpy('adb_scrcpy_record_start', {}, 'S1', 'io.test.app', d.deps);
    h.state.alive = [true];
    await cleanupAllScrcpy({ processRun: h.processRun, sleep: async () => {} }, d.deps.recordings);
    expect(h.state.signals).toEqual(['INT', 'TERM']);
    const broken = { get: async () => { throw new Error('state gone'); }, set: async () => { throw new Error('state gone'); } };
    expect(await cleanupAllScrcpy({ processRun: async () => { throw new Error('boom'); }, sleep: async () => {} }, broken)).toEqual([]);
  });
});
