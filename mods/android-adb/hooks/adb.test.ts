import { describe, expect, test } from 'claude-code/testing';
import { listAdbDevices, runAdb, runAdbDiagnostic, runAdbInstall } from './adb';

describe('bounded ADB runner', () => {
  test('always passes the selected serial and argv without a shell string', async () => {
    const calls: Array<[string[], { timeoutMs: number }]> = [];
    const processRun = async (argv: string[], options: { timeoutMs: number }) => {
      calls.push([argv, options]);
      return { stdout: 'ok', stderr: '', code: 0 };
    };
    await runAdb(['devices'], 'emulator-5554', { timeoutMs: 10_000, adbPath: '/adb', processRun });
    expect(calls[0]![0]).toEqual(['/adb', '-s', 'emulator-5554', 'devices']);
    expect(calls[0]![1]).toEqual({ timeoutMs: 10_000 });
  });

  test('diagnostics and installs use their fixed timeouts', async () => {
    const calls: Array<[string[], { timeoutMs: number }]> = [];
    const processRun = async (argv: string[], options: { timeoutMs: number }) => {
      calls.push([argv, options]);
      return { stdout: '', stderr: '', code: 0 };
    };
    await runAdbDiagnostic(['get-state'], 'device-1', { processRun });
    await runAdbInstall('app.apk', 'device-1', { processRun });
    expect(calls[0]![1]).toEqual({ timeoutMs: 10_000 });
    expect(calls[1]![1]).toEqual({ timeoutMs: 120_000 });
    expect(calls[1]![0]).toEqual(['adb', '-s', 'device-1', 'install', '-r', 'app.apk']);
  });

  test('lists devices with the only unscoped bootstrap command', async () => {
    const calls: Array<[string[], { timeoutMs: number }]> = [];
    const result = await listAdbDevices({
      adbPath: '/tools/adb',
      processRun: async (argv, options) => {
        calls.push([argv, options]);
        return { stdout: 'serial-1 device', stderr: '', code: 0 };
      },
    });
    expect(calls).toEqual([[['/tools/adb', 'devices', '-l'], { timeoutMs: 10_000 }]]);
    expect(result.ok).toBe(true);
    expect(result.serial).toBe('');
  });

  test('returns structured failure details for nonzero exit and timeout', async () => {
    const failed = await runAdb(['get-state'], 'device-1', {
      timeoutMs: 10_000,
      processRun: async () => ({ stdout: '', stderr: 'device offline', code: 1 }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toBe('device offline');

    const timedOut = await runAdb(['get-state'], 'device-1', {
      timeoutMs: 10_000,
      processRun: async () => { throw new Error('Process timed out'); },
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.timedOut).toBe(true);
  });

  test('returns a bounded, redacted non-timeout failure when the process runner rejects', async () => {
    const result = await runAdb(['get-state'], 'device-1', {
      timeoutMs: 10_000,
      outputMaxChars: 64,
      processRun: async () => { throw new Error(`spawn adb ENOENT token=AKIAIOSFODNN7EXAMPLE ${'x'.repeat(64)}`); },
    });
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.error).toContain('adb process failed: spawn adb ENOENT');
    expect(result.stderr.length).toBe(64);
    expect(result.stderr).not.toContain('AKIA1234567890ABCDEF');
    expect(result.stderr).toContain('[REDACTED:aws-key]');
    expect(result.isStderrTruncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  test('preserves engine truncation flags and bounds sanitized streams', async () => {
    const result = await runAdb(['logcat'], 'device-1', {
      timeoutMs: 10_000,
      outputMaxChars: 12,
      processRun: async () => ({ stdout: '0123456789abcdef', stderr: 'abcdefghijklmnop', code: 0,
        isStdoutTruncated: true, isStderrTruncated: true }),
    });
    expect(result.stdout).toBe('0123456789ab');
    expect(result.stderr).toBe('abcdefghijkl');
    expect(result.isStdoutTruncated).toBe(true);
    expect(result.isStderrTruncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  test('marks locally clipped streams partial', async () => {
    const result = await runAdb(['logcat'], 'device-1', {
      timeoutMs: 10_000,
      outputMaxChars: 4,
      processRun: async () => ({ stdout: 'long output', stderr: '', code: 0 }),
    });
    expect(result.stdout).toBe('long');
    expect(result.isStdoutTruncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  test('redacts an incomplete private-key block from engine-truncated output', async () => {
    const result = await runAdb(['logcat'], 'device-1', {
      timeoutMs: 10_000,
      processRun: async () => ({ stdout: 'prefix\n-----BEGIN PRIVATE KEY-----\nprivate-material', stderr: '', code: 0,
        isStdoutTruncated: true }),
    });
    expect(result.isStdoutTruncated).toBe(true);
    expect(result.stdout).toContain('[REDACTED:private-key]');
    expect(result.stdout).not.toContain('private-material');
    expect(result.complete).toBe(false);
  });
});
