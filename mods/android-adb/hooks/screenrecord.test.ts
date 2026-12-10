import { describe, expect, test } from 'claude-code/testing';
import { cleanupAllRecordings, demoEnterCommands, restoreAllDemoMode, runDemoMode, runScreenrecord, screenrecordArgs, type ScreenrecordDeps } from './screenrecord';

type Reply = { ok: boolean; stdout?: string; stderr?: string; timedOut?: boolean };
const isRecord = (argv: string[]) => argv.includes('screenrecord') && !argv.includes('-v');
const focus = (pkg: string) => `mCurrentFocus=Window{1a2b u0 ${pkg}/${pkg}.MainActivity}\nmFocusedApp=ActivityRecord{1 u0 ${pkg}/.Main t1}`;

function device(options: { focused?: string; answers?: (argv: string[]) => Reply | undefined } = {}) {
  const calls: string[][] = [];
  const run = async (argv: string[]) => {
    calls.push(argv);
    const custom = options.answers?.(argv);
    if (custom) return { ok: custom.ok, stdout: custom.stdout ?? '', stderr: custom.stderr ?? '', exitCode: custom.ok ? 0 : 1, timedOut: custom.timedOut ?? false };
    if (argv.join(' ') === 'shell command -v screenrecord') return { ok: true, stdout: '/system/bin/screenrecord\n', stderr: '', exitCode: 0, timedOut: false };
    if (argv.join(' ') === 'shell dumpsys window') return { ok: true, stdout: focus(options.focused ?? 'io.test.app'), stderr: '', exitCode: 0, timedOut: false };
    return { ok: true, stdout: '', stderr: '', exitCode: 0, timedOut: false };
  };
  return { calls, run };
}

function recordDeps(dev: ReturnType<typeof device>, extra: Partial<ScreenrecordDeps> = {}) {
  let stored = '';
  const asked: string[] = [];
  const processCalls: string[][] = [];
  const deps: ScreenrecordDeps = {
    run: dev.run,
    runLong: async (argv, _serial, timeoutMs) => { dev.calls.push([...argv, `timeout=${timeoutMs}`]); return { ok: true, stdout: '', stderr: '', exitCode: 0, timedOut: false }; },
    processRun: async (argv) => { processCalls.push(argv); return { exitCode: 0, stdout: '/tmp/android-adb-X1/screenrecord.mp4\n123456\n' }; },
    adbPath: 'adb',
    ask: async (question) => { asked.push(question); return 'Yes, run'; },
    recordings: { get: async () => stored, set: async (value) => { stored = value; } },
    sleep: async () => {},
    now: () => 1_000_000,
    presence: new Map(),
    ...extra,
  };
  return { deps, asked, processCalls, stored: () => stored };
}

const shell = (dev: ReturnType<typeof device>) => dev.calls.filter((argv) => argv[0] === 'shell' && argv[1] !== 'dumpsys').map((argv) => argv.join(' '));

describe('screenrecordArgs', () => {
  test('builds the argv with defaults and options, never --bugreport', () => {
    expect(screenrecordArgs({}, '/data/local/tmp/x.mp4')).toEqual({ argv: ['screenrecord', '--time-limit', '15', '/data/local/tmp/x.mp4'], durationSec: 15 });
    const full = screenrecordArgs({ durationSec: 30, bitRate: 8_000_000, size: '1080x2400' }, '/data/local/tmp/x.mp4');
    expect(full).toEqual({ argv: ['screenrecord', '--time-limit', '30', '--bit-rate', '8000000', '--size', '1080x2400', '/data/local/tmp/x.mp4'], durationSec: 30 });
    expect(JSON.stringify(full)).not.toContain('bugreport');
  });

  test('rejects out-of-range or malformed parameters', () => {
    for (const args of [{ durationSec: 0 }, { durationSec: 181 }, { durationSec: Number.NaN }, { bitRate: 10 }, { bitRate: 1.5e6 + 0.5 }, { size: '1080;rm' }, { size: '10x10' }]) {
      expect('error' in screenrecordArgs(args, '/p.mp4')).toBe(true);
    }
  });
});

describe('adb_screenrecord (blocking)', () => {
  test('records, pulls into a local temp file and deletes the device file', async () => {
    const dev = device();
    const { deps, asked, processCalls } = recordDeps(dev);
    const result = await runScreenrecord('adb_screenrecord', { durationSec: 20 }, 'S1', 'io.test.app', deps);
    expect(result.ok).toBe(true);
    expect(result.path).toBe('/tmp/android-adb-X1/screenrecord.mp4');
    expect(result.bytes).toBe(123456);
    expect(result.durationSec).toBe(20);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('screenrecord --time-limit 20');
    const record = dev.calls.find(isRecord)!;
    expect(record.at(-1)).toBe('timeout=30000');
    const devicePath = record.at(-2)!;
    expect(devicePath).toMatch(/^\/data\/local\/tmp\/android-adb-rec-[a-z0-9]+\.mp4$/);
    expect(processCalls[0]).toContain(devicePath);
    expect(shell(dev)).toContain(`shell rm -f ${devicePath}`);
  });

  test('refuses when another app is on top, without asking or recording', async () => {
    const dev = device({ focused: 'com.other.app' });
    const { deps, asked } = recordDeps(dev);
    const result = await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('recording refused');
    expect(asked).toHaveLength(0);
    expect(dev.calls.some(isRecord)).toBe(false);
  });

  test('refuses a system dialog unless allowSystemUi, and then never offers the session answer', async () => {
    const dev = device({ focused: 'com.android.permissioncontroller' });
    const refused = await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', recordDeps(dev).deps);
    expect(refused.ok).toBe(false);
    const options: string[][] = [];
    const accepted = recordDeps(dev, { ask: async (_question, offered) => { options.push(offered); return 'Yes, run'; } });
    const result = await runScreenrecord('adb_screenrecord', { allowSystemUi: true }, 'S1', 'io.test.app', accepted.deps);
    expect(result.ok).toBe(true);
    expect(options[0]).toEqual(['Yes, run', 'Cancel']);
  });

  test('a cancelled confirmation records nothing', async () => {
    const dev = device();
    const { deps } = recordDeps(dev, { ask: async () => 'Cancel' });
    const result = await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps);
    expect(result.ok).toBe(false);
    expect(dev.calls.some(isRecord)).toBe(false);
  });

  test('a session approval skips the second dialog', async () => {
    const dev = device();
    let approved = '';
    let questions = 0;
    const { deps } = recordDeps(dev, {
      ask: async () => { questions++; return 'Yes, for this session'; },
      approval: { get: async () => approved, set: async (value) => { approved = value; } },
    });
    await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps);
    await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps);
    expect(questions).toBe(1);
  });

  test('a focus change after the confirmation aborts before recording', async () => {
    let dumps = 0;
    const answering = device({ answers: (argv) => argv.join(' ') === 'shell dumpsys window' ? { ok: true, stdout: focus(++dumps === 1 ? 'io.test.app' : 'com.other.app') } : undefined });
    const { deps } = recordDeps(answering);
    const result = await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Focus changed');
    expect(answering.calls.some(isRecord)).toBe(false);
  });

  test('a timeout kills the remote screenrecord and deletes the device file', async () => {
    const dev = device();
    const { deps } = recordDeps(dev, { runLong: async (argv) => { dev.calls.push(argv); return { ok: false, stdout: '', stderr: 'timed out', exitCode: null, timedOut: true }; } });
    const result = await runScreenrecord('adb_screenrecord', { durationSec: 5 }, 'S1', 'io.test.app', deps);
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    const commands = shell(dev);
    expect(commands.some((command) => command.startsWith('shell pkill -2 -f /data/local/tmp/android-adb-rec-'))).toBe(true);
    expect(commands.some((command) => command.startsWith('shell rm -f /data/local/tmp/android-adb-rec-'))).toBe(true);
  });

  test('a throwing runner still deletes the device file', async () => {
    const dev = device();
    const { deps } = recordDeps(dev, { runLong: async () => { throw new Error('boom'); } });
    await expect(runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps)).rejects.toThrow('boom');
    expect(shell(dev).some((command) => command.startsWith('shell rm -f /data/local/tmp/android-adb-rec-'))).toBe(true);
  });

  test('a failed pull reports the failure and still deletes the device file', async () => {
    const dev = device();
    const { deps } = recordDeps(dev, { processRun: async () => ({ exitCode: 1, stdout: '' }) });
    const result = await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', deps);
    expect(result.ok).toBe(false);
    expect(shell(dev).some((command) => command.startsWith('shell rm -f '))).toBe(true);
  });
});

describe('adb_screenrecord_start / stop', () => {
  test('start runs detached, stores the handle; stop kills, pulls, deletes and forgets it', async () => {
    const dev = device();
    const rec = recordDeps(dev);
    const started = await runScreenrecord('adb_screenrecord_start', { durationSec: 60 }, 'S1', 'io.test.app', rec.deps);
    expect(started.ok).toBe(true);
    const handle = String(started.handle);
    const launch = shell(dev).find((command) => command.includes('nohup screenrecord'))!;
    expect(launch).toContain('--time-limit 60');
    expect(launch.endsWith('&')).toBe(true);
    expect(Object.keys(JSON.parse(rec.stored()))).toEqual([handle]);

    const stopped = await runScreenrecord('adb_screenrecord_stop', {}, 'S1', '', { ...rec.deps, now: () => 1_000_000 + 12_000 });
    expect(stopped.ok).toBe(true);
    expect(stopped.path).toBe('/tmp/android-adb-X1/screenrecord.mp4');
    expect(stopped.durationSec).toBeGreaterThanOrEqual(0);
    const commands = shell(dev);
    expect(commands.some((command) => command.startsWith('shell pkill -2 -f /data/local/tmp/android-adb-'))).toBe(true);
    expect(commands.some((command) => command.startsWith('shell rm -f /data/local/tmp/android-adb-'))).toBe(true);
    expect(JSON.parse(rec.stored())).toEqual({});
  });

  test('a second start on the same device is refused', async () => {
    const dev = device();
    const rec = recordDeps(dev);
    await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    const second = await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    expect(second.ok).toBe(false);
    expect(second.message).toContain('already active');
  });

  test('a failed pull keeps the entry for a retry', async () => {
    const dev = device();
    let pulls = 0;
    const rec = recordDeps(dev, { processRun: async () => (++pulls === 1 ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: '/tmp/android-adb-X2/screenrecord.mp4\n999\n' }) });
    await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    const first = await runScreenrecord('adb_screenrecord_stop', {}, 'S1', '', rec.deps);
    expect(first.ok).toBe(false);
    expect(first.retryable).toBe(true);
    expect(shell(dev).some((command) => command.startsWith('shell rm -f '))).toBe(false);
    const retry = await runScreenrecord('adb_screenrecord_stop', {}, 'S1', '', rec.deps);
    expect(retry.ok).toBe(true);
    expect(retry.path).toBe('/tmp/android-adb-X2/screenrecord.mp4');
  });

  test('stop without an active recording says so', async () => {
    const result = await runScreenrecord('adb_screenrecord_stop', {}, 'S1', '', recordDeps(device()).deps);
    expect(result.ok).toBe(false);
  });

  test('session cleanup kills and deletes what a forgotten start left', async () => {
    const dev = device();
    const rec = recordDeps(dev);
    await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    dev.calls.length = 0;
    const done = await cleanupAllRecordings({ run: dev.run, sleep: async () => {} }, rec.deps.recordings);
    expect(done).toHaveLength(1);
    expect(shell(dev).some((command) => command.startsWith('shell pkill -2 -f '))).toBe(true);
    expect(shell(dev).some((command) => command.startsWith('shell rm -f '))).toBe(true);
    expect(JSON.parse(rec.stored())).toEqual({});
  });
});

describe('screenrecord on a device without the binary or with a dying one', () => {
  const absentProbe = (argv: string[]) => argv.join(' ') === 'shell command -v screenrecord' ? { ok: false, stdout: '', stderr: '' } : undefined;

  test('a missing binary fails fast with the scrcpy pointer, before any dialog, and leaves no handle', async () => {
    for (const name of ['adb_screenrecord', 'adb_screenrecord_start']) {
      const dev = device({ answers: absentProbe });
      const rec = recordDeps(dev);
      const result = await runScreenrecord(name, {}, 'S1', 'io.test.app', rec.deps);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('screenrecord is missing');
      expect(result.message).toContain('adb_scrcpy_record');
      expect(result.handle).toBeUndefined();
      expect(rec.asked).toHaveLength(0);
      expect(rec.stored()).toBe('');
      expect(dev.calls.some(isRecord)).toBe(false);
    }
  });

  test('the probe is cached per device and an unreadable answer is not cached', async () => {
    const dev = device({ answers: absentProbe });
    const presence = new Map<string, boolean>();
    await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', recordDeps(dev, { presence }).deps);
    await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', recordDeps(dev, { presence }).deps);
    expect(dev.calls.filter((argv) => argv.join(' ') === 'shell command -v screenrecord')).toHaveLength(1);
    const offline = device({ answers: (argv) => argv.join(' ') === 'shell command -v screenrecord' ? { ok: false, stderr: 'error: device offline' } : undefined });
    const unknown = new Map<string, boolean>();
    const result = await runScreenrecord('adb_screenrecord', {}, 'S1', 'io.test.app', recordDeps(offline, { presence: unknown }).deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Cannot check');
    expect(unknown.size).toBe(0);
  });

  test('a start whose process dies at once fails with the remote error, cleans up and gives no handle', async () => {
    const dev = device({ answers: (argv) => {
      const line = argv.join(' ');
      if (line === 'shell pidof screenrecord') return { ok: false, stdout: '' };
      if (line.startsWith('shell ls ')) return { ok: false, stderr: 'ls: No such file or directory' };
      if (line.startsWith('shell cat ')) return { ok: true, stdout: 'ERROR: unable to configure encoder\n' };
      return undefined;
    } });
    const rec = recordDeps(dev);
    const result = await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('unable to configure encoder');
    expect(result.handle).toBeUndefined();
    expect(rec.stored()).toBe('');
    expect(shell(dev).some((command) => /^shell rm -f \/data\/local\/tmp\/android-adb-rec-\w+\.mp4$/.test(command))).toBe(true);
    expect(shell(dev).some((command) => /^shell rm -f \/data\/local\/tmp\/android-adb-rec-\w+\.mp4\.log$/.test(command))).toBe(true);
  });

  test('a stop with no device file is not retryable and drops the handle', async () => {
    let missing = false;
    const dev = device({ answers: (argv) => {
      const line = argv.join(' ');
      if (missing && line.startsWith('shell ls ')) return { ok: false, stderr: 'ls: /data/local/tmp/x.mp4: No such file or directory' };
      if (line.startsWith('shell cat ')) return { ok: true, stdout: 'screenrecord: not found\n' };
      return undefined;
    } });
    const rec = recordDeps(dev);
    await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    missing = true;
    const result = await runScreenrecord('adb_screenrecord_stop', {}, 'S1', '', rec.deps);
    expect(result.ok).toBe(false);
    expect(result.retryable).toBe(false);
    expect(result.message).toContain('never produced a file');
    expect(result.message).toContain('adb_scrcpy_record');
    expect(JSON.parse(rec.stored())).toEqual({});
    expect(rec.processCalls).toHaveLength(0);
  });

  test('a stop that cannot tell whether the file exists keeps the handle and stays retryable', async () => {
    let offline = false;
    const dev = device({ answers: (argv) => offline && argv.join(' ').startsWith('shell ls ') ? { ok: false, stderr: 'error: device offline' } : undefined });
    const rec = recordDeps(dev);
    await runScreenrecord('adb_screenrecord_start', {}, 'S1', 'io.test.app', rec.deps);
    offline = true;
    const result = await runScreenrecord('adb_screenrecord_stop', {}, 'S1', '', rec.deps);
    expect(result.ok).toBe(false);
    expect(result.retryable).toBe(true);
    expect(Object.keys(JSON.parse(rec.stored()))).toHaveLength(1);
  });
});

describe('adb_demo_mode', () => {
  function demo(dev: ReturnType<typeof device>, answer = 'Yes, enable') {
    let stored = '';
    const asked: string[] = [];
    return {
      asked,
      stored: () => stored,
      deps: { run: dev.run, ask: async (question: string) => { asked.push(question); return answer; }, store: { get: async () => stored, set: async (value: string) => { stored = value; } } },
    };
  }
  const allowedRead = (value: string) => (argv: string[]) => argv.join(' ') === 'shell settings get global sysui_demo_allowed' ? { ok: true, stdout: `${value}\n` } : undefined;

  test('enter reads the previous value, enables the setting then sends the broadcast sequence', async () => {
    const dev = device({ answers: allowedRead('0') });
    const d = demo(dev);
    const result = await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    expect(result.ok).toBe(true);
    const commands = dev.calls.map((argv) => argv.join(' '));
    expect(commands[0]).toBe('shell settings get global sysui_demo_allowed');
    expect(commands[1]).toBe('shell settings put global sysui_demo_allowed 1');
    expect(commands).toContain('shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941');
    expect(commands).toContain('shell am broadcast -a com.android.systemui.demo -e command battery -e level 100 -e plugged false');
    expect(commands).toContain('shell am broadcast -a com.android.systemui.demo -e command notifications -e visible false');
    expect(commands).toContain('shell am broadcast -a com.android.systemui.demo -e command bars -e mode transparent');
    expect(commands.filter((command) => command.includes('command network'))).toHaveLength(2);
    expect(JSON.parse(d.stored())).toEqual({ S1: { previous: '0' } });
    expect(d.asked[0]).toContain('sysui_demo_allowed');
    expect(d.asked[0]).toContain('puts sysui_demo_allowed back to 0');
  });

  test('enter asks every time and a refusal changes nothing', async () => {
    const dev = device({ answers: allowedRead('0') });
    const d = demo(dev, 'Cancel');
    const result = await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    expect(result.ok).toBe(false);
    expect(dev.calls.some((argv) => argv.includes('put'))).toBe(false);
    expect(d.stored()).toBe('');
  });

  test('exit restores the previous value read at enter', async () => {
    const dev = device({ answers: allowedRead('1') });
    const d = demo(dev, 'Yes, enable');
    await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    dev.calls.length = 0;
    const exit = await runDemoMode({ action: 'exit' }, 'S1', { ...d.deps, ask: async (question: string) => { d.asked.push(question); return 'Yes, leave'; } });
    expect(exit.ok).toBe(true);
    const commands = dev.calls.map((argv) => argv.join(' '));
    expect(commands).toEqual(['shell am broadcast -a com.android.systemui.demo -e command exit', 'shell settings put global sysui_demo_allowed 1']);
    expect(JSON.parse(d.stored())).toEqual({});
    expect(d.asked).toHaveLength(2);
  });

  test('exit with an unknown previous value sets 0', async () => {
    const dev = device({ answers: allowedRead('null') });
    const d = demo(dev);
    await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    dev.calls.length = 0;
    await runDemoMode({ action: 'exit' }, 'S1', { ...d.deps, ask: async () => 'Yes, leave' });
    expect(dev.calls.map((argv) => argv.join(' '))).toContain('shell settings put global sysui_demo_allowed 0');
  });

  test('a second enter keeps the original previous value', async () => {
    const dev = device({ answers: allowedRead('0') });
    const d = demo(dev);
    await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    const again = device({ answers: allowedRead('1') });
    await runDemoMode({ action: 'enter' }, 'S1', { ...d.deps, run: again.run });
    expect(JSON.parse(d.stored())).toEqual({ S1: { previous: '0' } });
  });

  test('a refused settings put rolls back and forgets the state', async () => {
    const dev = device({ answers: (argv) => argv.join(' ') === 'shell settings put global sysui_demo_allowed 1' ? { ok: false, stderr: 'SecurityException: WRITE_SECURE_SETTINGS' } : allowedRead('0')(argv) });
    const d = demo(dev);
    const result = await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('permission');
    expect(result.message).toContain('post-production');
    expect(dev.calls.map((argv) => argv.join(' '))).toContain('shell settings put global sysui_demo_allowed 0');
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('a put that fails with an opaque OEM exception still says to clean the bar in post-production', async () => {
    const dev = device({ answers: (argv) => argv.join(' ') === 'shell settings put global sysui_demo_allowed 1' ? { ok: false, stderr: "Exception occurred while executing 'put':" } : allowedRead('0')(argv) });
    const d = demo(dev);
    const result = await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('post-production');
    expect(result.message).toContain('some OEM builds');
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('a failing broadcast undoes the mode and restores the setting', async () => {
    const dev = device({ answers: (argv) => argv.includes('clock') ? { ok: false, stderr: 'boom' } : allowedRead('1')(argv) });
    const d = demo(dev);
    const result = await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    expect(result.ok).toBe(false);
    const commands = dev.calls.map((argv) => argv.join(' '));
    expect(commands.at(-2)).toContain('command exit');
    expect(commands.at(-1)).toBe('shell settings put global sysui_demo_allowed 1');
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('a failed restore keeps the state for the session-end retry', async () => {
    const dev = device({ answers: (argv) => argv.join(' ') === 'shell settings put global sysui_demo_allowed 0' ? { ok: false, stderr: 'nope' } : allowedRead('0')(argv) });
    const d = demo(dev);
    await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    const exit = await runDemoMode({ action: 'exit' }, 'S1', { ...d.deps, ask: async () => 'Yes, leave' });
    expect(exit.ok).toBe(false);
    expect(JSON.parse(d.stored())).toEqual({ S1: { previous: '0' } });
  });

  test('session end restores a forgotten demo mode', async () => {
    const dev = device({ answers: allowedRead('1') });
    const d = demo(dev);
    await runDemoMode({ action: 'enter' }, 'S1', d.deps);
    dev.calls.length = 0;
    const done = await restoreAllDemoMode(dev.run, d.deps.store);
    expect(done).toEqual(['S1: sysui_demo_allowed=1']);
    expect(dev.calls.map((argv) => argv.join(' '))).toEqual(['shell am broadcast -a com.android.systemui.demo -e command exit', 'shell settings put global sysui_demo_allowed 1']);
    expect(JSON.parse(d.stored())).toEqual({});
  });

  test('rejects an unknown action', async () => {
    expect((await runDemoMode({ action: 'toggle' }, 'S1', demo(device()).deps)).ok).toBe(false);
  });

  test('the enter sequence starts with the enter command', () => {
    expect(demoEnterCommands()[0]!.join(' ')).toBe('shell am broadcast -a com.android.systemui.demo -e command enter');
  });
});
