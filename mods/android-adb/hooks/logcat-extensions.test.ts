import { describe, expect, test } from 'claude-code/testing';
import { filterspecTags, logcatWait, snapshotLogcat, validateFilterspecs } from './logcat';

const PKG = 'com.example.app';
const ok = (stdout: string) => ({ ok: true, stdout, stderr: '', exitCode: 0 });
const ROWS = '10-07 12:00:00.000  4242  4242 I MyApp: loadModel start\n10-07 12:00:01.000  4242  4300 I MyLib: kv ready\n10-07 12:00:02.000  9999  9999 W llama.cpp: other process\n10-07 12:00:03.000  4242  4242 I MyApp: loadModel OK n_ctx=4096\n';

describe('logcat filterspecs and wait', () => {
  test('validates filterspecs and lists their tags', () => {
    expect(() => validateFilterspecs(['MyApp:V', 'AndroidRuntime:E', '*:S'])).not.toThrow();
    expect(() => validateFilterspecs(['MyApp'])).toThrow();
    expect(() => validateFilterspecs(['Tag:Z'])).toThrow();
    expect(filterspecTags(['MyApp:V', '*:S', 'MyLib:I'])).toEqual(['MyApp', 'MyLib']);
  });

  test('passes filterspecs to the device and can drop the PID filter for native logs of other processes', async () => {
    const calls: string[][] = [];
    const run = async (argv: string[]) => { calls.push(argv); if (argv.includes('pidof')) return ok('4242\n'); if (argv.includes('getprop')) return ok('33\n'); return ok(ROWS); };
    const filtered = await snapshotLogcat('device-1', PKG, 100, run, 200, 8000, 'V', '', ['MyApp:V', 'llama.cpp:W', '*:S'], true);
    const logcatArgv = calls.find((argv) => argv[0] === 'logcat')!;
    expect(logcatArgv).toContain('--pid=4242');
    // A wide device tail: `-t N` is applied before the tag filter on the device.
    expect(Number(logcatArgv[logcatArgv.indexOf('-t') + 1])).toBeGreaterThanOrEqual(2000);
    expect(logcatArgv.slice(logcatArgv.indexOf('-s'))).toEqual(['-s', 'MyApp:V', 'llama.cpp:W', '*:S']);
    expect(filtered.lines).not.toContain('other process');
    const unfiltered = await snapshotLogcat('device-1', PKG, 100, run, 200, 8000, 'V', '', ['llama.cpp:W'], false);
    const last = calls.filter((argv) => argv[0] === 'logcat').at(-1)!;
    expect(last.some((arg) => arg.startsWith('--pid='))).toBe(false);
    expect(unfiltered.lines).toContain('other process');
  });

  test('the requested line count is applied locally after filtering', async () => {
    const run = async (argv: string[]) => { if (argv.includes('pidof')) return ok('4242\n'); if (argv.includes('getprop')) return ok('33\n'); return ok(ROWS); };
    const two = await snapshotLogcat('device-1', PKG, 2, run, 200, 8000, 'V', '', [], true);
    expect(two.lines.split('\n')).toEqual(['10-07 12:00:01.000  4242  4300 I MyLib: kv ready', '10-07 12:00:03.000  4242  4242 I MyApp: loadModel OK n_ctx=4096']);
  });

  test('logcat_wait returns the matching lines once they appear and times out otherwise', async () => {
    let reads = 0;
    const run = async (argv: string[]) => { if (argv.includes('pidof')) return ok('4242\n'); if (argv.includes('getprop')) return ok('33\n'); reads++; return ok(reads >= 2 ? ROWS : ROWS.split('\n').slice(0, 2).join('\n')); };
    let clock = 5_000_000;
    const sleep = async (ms: number) => { clock += ms; };
    const now = () => clock;
    const found = await logcatWait('device-1', PKG, 'loadModel OK|unable to load', { timeoutMs: 10_000, intervalMs: 1000, now }, run, sleep);
    expect(found.ok).toBe(true);
    expect(found.matches).toEqual(['10-07 12:00:03.000  4242  4242 I MyApp: loadModel OK n_ctx=4096']);
    expect(found.totalElapsedMs).toBe(1000);
    const missing = await logcatWait('device-1', PKG, 'nativePrefill', { timeoutMs: 2000, intervalMs: 1000, now }, run, sleep);
    expect(missing.ok).toBe(false);
    expect(missing.timedOut).toBe(true);
    expect(missing.polls).toBe(3);
  });

  test('logcat_wait keeps waiting while the app has no PID yet', async () => {
    let calls = 0;
    const run = async (argv: string[]) => { if (argv.includes('pidof')) { calls++; return calls >= 2 ? ok('4242\n') : { ok: false, stdout: '', stderr: '', exitCode: 1, error: 'no pid' }; } if (argv.includes('getprop')) return ok('33\n'); return ok(ROWS); };
    let clock = 0;
    const found = await logcatWait('device-1', PKG, 'kv ready', { timeoutMs: 5000, intervalMs: 1000, now: () => clock }, run, async (ms) => { clock += ms; });
    expect(found.ok).toBe(true);
    expect(found.polls).toBe(2);
  });
});
