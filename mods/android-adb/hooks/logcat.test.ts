import { describe, expect, test } from 'claude-code/testing';
import { appendBoundedLogcatLine, createLogcatFollowController, parseThreadtimePid, parseThreadtimePriority, parseThreadtimeTag, snapshotLogcat, startLogcatStream, closeLogcatStream, type LogcatStream } from './logcat';

describe('Android logcat', () => {
  test('parses PIDs from threadtime rows and drops other processes', () => {
    const rows = '10-06 12:00:00.000  4242  4242 I App: visible\n10-06 12:00:00.001  9000  9000 E Other: hidden';
    expect(parseThreadtimePid(rows, '4242')).toBe('10-06 12:00:00.000  4242  4242 I App: visible');
  });

  test('parses Android priorities and applies a minimum level threshold', () => {
    const rows = [
      '10-06 12:00:00.000  4242  4242 V App: verbose',
      '10-06 12:00:00.001  4242  4242 D App: debug',
      '10-06 12:00:00.002  4242  4242 I App: info',
      '10-06 12:00:00.003  4242  4242 W App: warning',
      '10-06 12:00:00.004  4242  4242 E App: error',
      '10-06 12:00:00.005  4242  4242 F App: fatal',
    ].join('\n');
    expect(parseThreadtimePriority(rows.split('\n')[3] ?? '')).toBe('W');
    expect(parseThreadtimePid(rows, '4242', 'W')).toBe(rows.split('\n').slice(3).join('\n'));
  });

  test('parses the threadtime tag column', () => {
    expect(parseThreadtimeTag('10-06 12:00:00.000  4242  4242 I MainActivity: ready')).toBe('MainActivity');
  });

  test('keeps continuous logcat output in a 500-line ring buffer', () => {
    const buffer: string[] = [];
    for (let index = 0; index < 501; index += 1) appendBoundedLogcatLine(buffer, `line-${index}`);
    expect(buffer).toHaveLength(500);
    expect(buffer[0]).toBe('line-1');
    expect(buffer.at(-1)).toBe('line-500');
  });

  test('starts, reads, filters and stops the follow capture', async () => {
    const controller = createLogcatFollowController();
    let closed = false;
    const stream: LogcatStream = {
      argv: ['adb', '-s', 'device-1', 'logcat'],
      get closed() { return closed; },
      async readNext() { return true; },
      async refreshPid() { return false; },
      async close() { closed = true; },
    };
    await controller.start(async (onLine) => {
      onLine('10-06 12:00:00.000  4242  4242 I Wanted: visible');
      onLine('10-06 12:00:00.001  4242  4242 I Other: hidden');
      return stream;
    }, ['Wanted']);
    expect(controller.read()).toEqual({ active: true, lines: '10-06 12:00:00.000  4242  4242 I Wanted: visible', count: 1 });
    expect(await controller.stop()).toEqual({ active: false, stopped: true, bufferedLines: 1 });
    expect(closed).toBe(true);
    expect(controller.read().active).toBe(false);
  });

  test('uses the device PID filter on API 24+ before applying the line bound', async () => {
    const calls: string[][] = [];
    const result = await snapshotLogcat('device-1', 'com.example.app', 200, async (argv) => {
      calls.push(argv);
      if (argv.includes('pidof')) return { ok: true, stdout: '4242', stderr: '', exitCode: 0 };
      if (argv.includes('getprop')) return { ok: true, stdout: '34', stderr: '', exitCode: 0 };
      return { ok: true, stdout: '10-06 12:00:00.000  4242  4242 I App: info\n10-06 12:00:00.001  4242  4242 E App: error', stderr: '', exitCode: 0 };
    }, 200, 8000, 'E');
    expect(calls[2]).toEqual(['logcat', '-v', 'threadtime', '-d', '--pid=4242', '-t', '2000']);
    expect(result.pid).toBe('4242');
    expect(result.lines).toBe('10-06 12:00:00.001  4242  4242 E App: error');
  });

  test('keeps client PID filtering on API 23', async () => {
    const calls: string[][] = [];
    const result = await snapshotLogcat('legacy-device', 'com.example.legacy', 12, async (argv) => {
      calls.push(argv);
      if (argv.includes('pidof')) return { ok: true, stdout: '700', stderr: '', exitCode: 0 };
      if (argv.includes('getprop')) return { ok: true, stdout: '23', stderr: '', exitCode: 0 };
      return { ok: true, stdout: '10-06 12:00:00.000  700  700 I App: visible\n10-06 12:00:00.001  701  701 E Other: hidden', stderr: '', exitCode: 0 };
    });
    expect(calls[2]).toEqual(['logcat', '-v', 'threadtime', '-d', '-t', '2000']);
    expect(result.lines).toContain('App: visible');
    expect(result.lines).not.toContain('Other: hidden');
  });

  test('recovers from an empty device PID-filtered snapshot and filters by tag locally', async () => {
    const calls: string[][] = [];
    const result = await snapshotLogcat('device-1', 'com.example.app', 20, async (argv) => {
      calls.push(argv);
      if (argv.includes('pidof')) return { ok: true, stdout: '4242', stderr: '', exitCode: 0 };
      if (argv.includes('getprop')) return { ok: true, stdout: '34', stderr: '', exitCode: 0 };
      if (argv.includes('--pid=4242')) return { ok: true, stdout: '', stderr: '', exitCode: 0 };
      return { ok: true, stdout: '10-06 12:00:00.000  4242  4242 I MainActivity: visible\n10-06 12:00:00.001  4242  4242 E OtherTag: hidden', stderr: '', exitCode: 0 };
    }, 200, 8000, 'V', 'MainActivity');
    expect(calls.some((argv) => argv[0] === 'logcat' && !argv.some((value) => value.startsWith('--pid=')))).toBe(true);
    expect(result.lines).toContain('MainActivity: visible');
    expect(result.lines).not.toContain('OtherTag');
  });

  test('streams by PID on API 24+, refreshes PID after the child exits, and closes its iterator', async () => {
    const calls: string[][] = [];
    const yields: string[] = [];
    let pid = '10';
    let returned = false;
    let spawnCount = 0;
    const spawn = (argv: string[]) => {
      calls.push(argv);
      spawnCount++;
      const line = spawnCount === 1 ? '10-06 12:00:00.000  10  10 I App: old\n' : '10-06 12:00:01.000  20  20 I App: new\n';
      let used = false;
      const iterator = {
        async next() {
          if (used) return { done: true as const, value: undefined };
          used = true;
          return { done: false as const, value: line };
        },
        async return() { returned = true; return { done: true as const, value: undefined }; },
        [Symbol.asyncIterator](): AsyncIterator<string> { return this; },
      };
      return iterator;
    };
    const stream = await startLogcatStream('device-1', 'com.example.app', 35, {
      getPid: async () => { const current = pid; pid = '20'; return current; },
      spawn,
      onLine: (line) => { yields.push(line); },
    });
    await stream.readNext();
    await stream.readNext();
    expect(calls).toEqual([
      ['adb', '-s', 'device-1', 'logcat', '-v', 'threadtime', '--pid=10'],
      ['adb', '-s', 'device-1', 'logcat', '-v', 'threadtime', '--pid=20'],
    ]);
    expect(yields).toEqual(['10-06 12:00:00.000  10  10 I App: old', '10-06 12:00:01.000  20  20 I App: new']);
    await closeLogcatStream(stream);
    expect(returned).toBe(true);
  });

  test('filters pre-24 streams by threadtime PID in the mod', async () => {
    const lines: string[] = [];
    const stream = await startLogcatStream('device-1', 'com.example.app', 23, {
      getPid: async () => '4242',
      level: 'W',
      spawn: () => ({ async *[Symbol.asyncIterator]() { yield '10-06 12:00:00.000  4242  4242 I App: below\n10-06 12:00:00.001  4242  4242 W App: yes\n10-06 12:00:00.002  9000  9000 W Other: no'; } }),
      onLine: (line) => lines.push(line),
    });
    await stream.readNext();
    expect(lines).toEqual(['10-06 12:00:00.001  4242  4242 W App: yes']);
    expect(stream.argv).toEqual(['adb', '-s', 'device-1', 'logcat', '-v', 'threadtime']);
  });

  test('reads stdout text chunks returned by the Claude process spawn API', async () => {
    const lines: string[] = [];
    const stream = await startLogcatStream('device-1', 'com.example.app', 35, {
      getPid: async () => '4242',
      spawn: () => ({ async *[Symbol.asyncIterator]() {
        yield { stream: 'stderr', text: 'ignored warning\n' };
        yield { stream: 'stdout', text: '10-06 12:00:00.000  4242  4242 I MyApp: visible\n' };
      } }),
      onLine: (line) => lines.push(line),
    });
    await stream.readNext();
    await stream.readNext();
    expect(lines).toEqual(['10-06 12:00:00.000  4242  4242 I MyApp: visible']);
    await closeLogcatStream(stream);
  });

  test('restarts a pre-24 stream after its child exits while the PID stays the same', async () => {
    let spawns = 0;
    const stream = await startLogcatStream('device-1', 'com.example.app', 23, {
      getPid: async () => '4242',
      spawn: () => {
        spawns++;
        let sent = false;
        const iterator: AsyncIterableIterator<string> = {
          async next() {
            if (sent) return { done: true as const, value: undefined };
            sent = true;
            return { done: false as const, value: '10-06 12:00:00.000  4242  4242 I App: line\\n' };
          },
          async return() { return { done: true as const, value: undefined }; },
          [Symbol.asyncIterator]() { return iterator; },
        };
        return iterator;
      },
      onLine: () => {},
    });
    await stream.readNext();
    await stream.readNext();
    expect(await stream.refreshPid()).toBe(true);
    expect(spawns).toBe(2);
    await closeLogcatStream(stream);
  });

  test('refreshes a still-running --pid stream when the app restarts', async () => {
    let pid = '10';
    let oldStreamClosed = false;
    const calls: string[][] = [];
    const stream = await startLogcatStream('device-1', 'com.example.app', 35, {
      getPid: async () => pid,
      spawn: (argv) => {
        calls.push(argv);
        let sent = false;
        const iterator: AsyncIterableIterator<string> = {
          async next() {
            if (sent) return new Promise(() => {});
            sent = true;
            return { done: false as const, value: '10-06 12:00:00.000  10  10 I App: live\n' };
          },
          async return() { oldStreamClosed = true; return { done: true as const, value: undefined }; },
          [Symbol.asyncIterator]() { return iterator; },
        };
        return iterator;
      },
      onLine: () => {},
    });
    pid = '20';
    expect(await stream.refreshPid()).toBe(true);
    expect(oldStreamClosed).toBe(true);
    expect(calls[1]?.at(-1)).toBe('--pid=20');
    await closeLogcatStream(stream);
  });

  test('invalidates a pending read on PID refresh and keeps one active reader', async () => {
    let pid = '10';
    let resolveRead: ((value: IteratorResult<string>) => void) | undefined;
    let spawns = 0;
    const lines: string[] = [];
    const stream = await startLogcatStream('device-1', 'com.example.app', 35, {
      getPid: async () => pid,
      spawn: () => {
        spawns++;
        let first = true;
        const iterator: AsyncIterableIterator<string> = {
          next() {
            if (first) {
              first = false;
              return new Promise<IteratorResult<string>>((resolve) => { resolveRead = resolve; });
            }
            return new Promise<IteratorResult<string>>(() => {});
          },
          async return() { return { done: true as const, value: undefined }; },
          [Symbol.asyncIterator]() { return iterator; },
        };
        return iterator;
      },
      onLine: (line) => lines.push(line),
    });
    const pendingRead = stream.readNext();
    pid = '20';
    expect(await stream.refreshPid()).toBe(true);
    resolveRead?.({ done: false, value: '10-06 12:00:00.000  10  10 I App: stale\n' });
    await pendingRead;
    expect(lines).toEqual([]);
    expect(spawns).toBe(2);
    await closeLogcatStream(stream);
  });
});
