import { describe, expect, test } from 'claude-code/testing';
import { installApk, launchApp, stopApp } from './controls';

describe('explicit Android app controls', () => {
  const base = {
    repoPath: '/repo',
    stat: async (path: string) => ({ realPath: path }),
    runInstall: async (_path: string, _serial: string) => ({ ok: true, stdout: 'Success', stderr: '' }),
    run: async (_argv: string[], _serial: string) => ({ ok: true, stdout: '', stderr: '' }),
    ask: async (_question: string, _options: string[]) => 'Cancel',
    preConfirmed: true,
  };

  test('rejects APKs outside the canonical repo, including symlink escapes', async () => {
    const outside = await installApk({ path: '/outside/app.apk', serial: 'device-1' }, base);
    const symlinkEscape = await installApk({ path: '/repo/link.apk', serial: 'device-1' }, {
      ...base,
      stat: async (path: string) => ({ realPath: path === '/repo/link.apk' ? '/outside/secret.apk' : path }),
    });
    expect(outside.ok).toBe(false);
    expect(symlinkEscape.ok).toBe(false);
  });

  test('installs a canonical in-repo APK through the -r runner', async () => {
    const calls: string[][] = [];
    const result = await installApk({ path: 'app/build/outputs/app.apk', serial: 'wifi:5555' }, {
      ...base,
      stat: async (path: string) => ({ realPath: path }),
      runInstall: async (path, serial) => {
        calls.push([path, serial]);
        return { ok: true, stdout: 'Success', stderr: '', command: ['/tools/adb', '-s', serial, 'install', '-r', path], exitCode: 0, timedOut: false, isStdoutTruncated: true, isStderrTruncated: false, complete: false };
      },
    });
    expect(calls).toEqual([['/repo/app/build/outputs/app.apk', 'wifi:5555']]);
    expect(result.ok).toBe(true);
    expect(result.tool).toBe('adb_install_apk');
    expect(result.command).toEqual(['/tools/adb', '-s', 'wifi:5555', 'install', '-r', '/repo/app/build/outputs/app.apk']);
    expect(result.isStdoutTruncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  test('asks before retrying test-only APK with -t, and does not retry on rejection', async () => {
    const calls: string[][] = [];
    const denied = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, {
      ...base,
      runInstall: async (path, serial, testOnly = false) => {
        calls.push([path, serial, String(testOnly)]);
        return { ok: false, stdout: '', stderr: 'INSTALL_FAILED_TEST_ONLY' };
      },
      ask: async (question) => { expect(question).toContain('device-1'); return 'Cancel'; },
    });
    expect(denied.ok).toBe(false);
    expect(calls).toEqual([['/repo/app.apk', 'device-1', 'false']]);

    calls.length = 0;
    const dismissed = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, {
      ...base,
      runInstall: async (path, serial, testOnly = false) => {
        calls.push([path, serial, String(testOnly)]);
        return { ok: false, stdout: '', stderr: 'INSTALL_FAILED_TEST_ONLY', exitCode: 1, error: 'install rejected' };
      },
      ask: async () => { throw new Error('dialog dismissed'); },
    });
    expect(dismissed.ok).toBe(false);
    expect(dismissed.message).toContain('Confirmation unavailable');
    expect(calls).toEqual([['/repo/app.apk', 'device-1', 'false']]);

    calls.length = 0;
    const accepted = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, {
      ...base,
      runInstall: async (path, serial, testOnly = false) => {
        calls.push([path, serial, String(testOnly)]);
        return testOnly ? { ok: true, stdout: 'Success', stderr: '' } : { ok: false, stdout: '', stderr: 'INSTALL_FAILED_TEST_ONLY' };
      },
      ask: async () => 'Yes, install as a test APK',
    });
    expect(accepted.ok).toBe(true);
    expect(calls).toEqual([['/repo/app.apk', 'device-1', 'false'], ['/repo/app.apk', 'device-1', 'true']]);
  });

  test('explains signature mismatch without attempting uninstall', async () => {
    const calls: string[][] = [];
    const result = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, {
      ...base,
      runInstall: async () => ({ ok: false, stdout: '', stderr: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' }),
      run: async (argv) => { calls.push(argv); return { ok: true, stdout: '', stderr: '' }; },
    });
    expect(result.message).toContain('Uninstall it manually');
    expect(calls).toEqual([]);
  });

  test('resolves the launcher with MAIN/LAUNCHER and falls back to monkey', async () => {
    const calls: string[][] = [];
    const result = await launchApp({ package: 'com.example.app', serial: 'device-1' }, {
      ...base,
      run: async (argv) => {
        calls.push(argv);
        return argv.includes('resolve-activity')
          ? { ok: true, stdout: 'No activity found', stderr: '' }
          : { ok: true, stdout: 'Events injected: 1', stderr: '' };
      },
    });
    expect(calls[0]).toEqual(['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', 'com.example.app']);
    expect(calls[1]).toEqual(['shell', 'monkey', '-p', 'com.example.app', '-c', 'android.intent.category.LAUNCHER', '1']);
    expect(result.ok).toBe(true);
  });

  test('does not run monkey after launcher resolution fails or times out', async () => {
    const calls: string[][] = [];
    const result = await launchApp({ package: 'com.example.app', serial: 'device-1' }, {
      ...base,
      run: async (argv) => {
        calls.push(argv);
        return { ok: false, stdout: '', stderr: '', exitCode: null, timedOut: true, error: 'adb command timed out', isStdoutTruncated: false, isStderrTruncated: false, complete: true };
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('resolve-activity');
    expect(result.timedOut).toBe(true);
    expect(result.command).toContain('resolve-activity');
  });

  test('keeps structured command errors and includes the exit code when stderr is empty', async () => {
    const result = await stopApp({ package: 'com.example.app', serial: 'device-1' }, {
      ask: async () => 'Yes, run',
      run: async () => ({ ok: false, stdout: '', stderr: '', exitCode: 7, error: 'device unauthorized', timedOut: false, isStdoutTruncated: false, isStderrTruncated: false, complete: true }),
    });
    expect(result.message).toContain('device unauthorized');
    expect(result.tool).toBe('adb_stop_app');
    expect(result.exitCode).toBe(7);
    expect(result.command).toContain('force-stop');
  });

  test('force-stops only the selected package and never clears data', async () => {
    const calls: string[][] = [];
    await stopApp({ package: 'com.example.app', serial: 'device-1' }, {
      ask: async () => 'Yes, run',
      run: async (argv) => { calls.push(argv); return { ok: true, stdout: '', stderr: '' }; },
    });
    expect(calls).toEqual([['shell', 'am', 'force-stop', 'com.example.app']]);
  });

  describe('confirmations', () => {
    const stopArgs = { package: 'com.example.app', serial: 'device-1' };

    test('adb_install_apk asks with the exact APK path and serial, and a declined dialog installs nothing', async () => {
      const installs: string[] = [];
      const questions: string[] = [];
      const deps = { ...base, preConfirmed: false, runInstall: async (path: string) => { installs.push(path); return { ok: true, stdout: 'Success', stderr: '' }; } };
      const declined = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, { ...deps, ask: async (question: string) => { questions.push(question); return 'Cancel'; } });
      expect(declined.ok).toBe(false);
      expect(installs).toEqual([]);
      expect(questions[0]).toContain('/repo/app.apk');
      expect(questions[0]).toContain('device-1');
      const failed = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, { ...deps, ask: async () => { throw new Error('no UI'); } });
      expect(failed.ok).toBe(false);
      const noUi = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, { ...deps, ask: undefined });
      expect(noUi.ok).toBe(false);
      expect(installs).toEqual([]);
      const accepted = await installApk({ path: '/repo/app.apk', serial: 'device-1' }, { ...deps, ask: async () => 'Yes, run' });
      expect(accepted.ok).toBe(true);
      expect(installs).toEqual(['/repo/app.apk']);
    });

    test('adb_stop_app asks first; declined, dismissed or no dialog means nothing runs', async () => {
      const calls: string[][] = [];
      const run = async (argv: string[]) => { calls.push(argv); return { ok: true, stdout: '', stderr: '' }; };
      expect((await stopApp(stopArgs, { run, ask: async () => 'Cancel' })).ok).toBe(false);
      expect((await stopApp(stopArgs, { run, ask: async () => { throw new Error('dismissed'); } })).ok).toBe(false);
      expect((await stopApp(stopArgs, { run })).ok).toBe(false);
      expect(calls).toEqual([]);
      expect((await stopApp(stopArgs, { run, ask: async () => 'Yes, run' })).ok).toBe(true);
      expect(calls).toHaveLength(1);
    });

    test('adb_stop_app session approval is keyed serial|package', async () => {
      let stored = '';
      const approval = { get: async () => stored, set: async (value: string) => { stored = value; } };
      let asked = 0;
      const ask = async () => { asked += 1; return 'Yes, for this session'; };
      const run = async () => ({ ok: true, stdout: '', stderr: '' });
      await stopApp(stopArgs, { run, ask, approval });
      expect(stored).toBe('device-1|com.example.app');
      await stopApp(stopArgs, { run, ask, approval });
      expect(asked).toBe(1);
      await stopApp({ package: 'com.other.app', serial: 'device-1' }, { run, ask, approval });
      await stopApp({ package: 'com.example.app', serial: 'device-2' }, { run, ask, approval });
      expect(asked).toBe(3);
    });
  });
});
