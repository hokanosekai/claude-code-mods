import { describe, expect, test } from 'claude-code/testing';
import { clearLogcat, inspectAndroidDevice, inspectAndroidApp, diagnosticToolSchemas } from './diagnostics';

describe('Android diagnostics', () => {
  test('declares fixed diagnostic tools with optional target arguments', () => {
    const names = diagnosticToolSchemas.map((tool) => tool.name);
    expect(names).toEqual(['adb_list_devices', 'adb_inspect_device', 'adb_inspect_app', 'adb_logcat', 'adb_clear_logcat', 'adb_logcat_follow', 'adb_get_ui_tree']);
    for (const tool of diagnosticToolSchemas) {
      expect(tool.inputSchema.properties.serial?.type).toBe('string');
      if (tool.name === 'adb_logcat_follow') expect(tool.inputSchema.required).toEqual(['action']);
      else expect(tool.inputSchema.required ?? []).toEqual([]);
    }
    expect(diagnosticToolSchemas[2]!.inputSchema.properties.package?.type).toBe('string');
    expect(diagnosticToolSchemas[3]!.inputSchema.properties.level).toEqual({
      type: 'string',
      description: 'Minimum level to include (V, D, I, W, E or F).',
      enum: ['V', 'D', 'I', 'W', 'E', 'F'],
    });
    expect(diagnosticToolSchemas[3]!.inputSchema.properties.tag?.type).toBe('string');
  });

  test('does not clear logcat when confirmation is declined', async () => {
    let executions = 0;
    const result = await clearLogcat('device-1', async (question, options) => {
      expect(question).toContain('adb -s device-1 logcat -c');
      expect(options).toEqual(['Yes, clear', 'Cancel']);
      return 'Cancel';
    }, async () => { executions++; return { ok: true, stdout: '', stderr: '', exitCode: 0 }; });
    expect(result).toEqual({ ok: false, serial: 'device-1', message: 'Action cancelled.' });
    expect(executions).toBe(0);
  });

  test('inspects model, Android version and SDK with the explicit serial', async () => {
    const calls: Array<{ argv: string[]; serial: string }> = [];
    const result = await inspectAndroidDevice({ serial: 'emulator-5554' }, async (argv, serial) => {
      calls.push({ argv, serial });
      const key = argv.at(-1);
      return { ok: true, stdout: key === 'ro.product.model' ? 'Pixel_8' : key === 'ro.build.version.release' ? '15' : '35', stderr: '', exitCode: 0 };
    });
    expect(calls.map((call) => call.serial)).toEqual(['emulator-5554', 'emulator-5554', 'emulator-5554']);
    expect(result).toEqual({ serial: 'emulator-5554', model: 'Pixel_8', androidVersion: '15', sdk: '35' });
  });

  test('inspects installed state, PID and launcher activity for the requested package', async () => {
    const calls: string[][] = [];
    const result = await inspectAndroidApp({ serial: 'wifi:5555', package: 'com.example.app' }, async (argv) => {
      calls.push(argv);
      if (argv.includes('path')) return { ok: true, stdout: 'package:/data/app/com.example.app/base.apk', stderr: '', exitCode: 0 };
      if (argv.includes('pidof')) return { ok: true, stdout: '4242', stderr: '', exitCode: 0 };
      return { ok: true, stdout: 'com.example.app/.MainActivity', stderr: '', exitCode: 0 };
    });
    expect(result).toEqual({ serial: 'wifi:5555', package: 'com.example.app', installed: true, pid: '4242', launcherActivity: 'com.example.app/.MainActivity' });
    expect(calls[0]).toEqual(['shell', 'cmd', 'package', 'path', 'com.example.app']);
    expect(calls[1]).toEqual(['shell', 'pidof', 'com.example.app']);
    expect(calls[2]).toEqual(['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', 'com.example.app']);
  });

  test('treats an explicit no-launcher response as no activity', async () => {
    const result = await inspectAndroidApp({ serial: 'device-1', package: 'com.example.app' }, async (argv) => {
      if (argv.includes('path')) return { ok: true, stdout: 'package:/data/app/base.apk', stderr: '', exitCode: 0 };
      if (argv.includes('pidof')) return { ok: true, stdout: '', stderr: '', exitCode: 0 };
      return { ok: true, stdout: 'No activity found', stderr: '', exitCode: 0 };
    });
    expect(result.launcherActivity).toBe(null);
  });

  test('keeps an installed stopped app with no PID and preserves its launcher activity', async () => {
    const result = await inspectAndroidApp({ serial: 'device-1', package: 'com.example.app' }, async (argv) => {
      if (argv.includes('path')) return { ok: true, stdout: 'package:/data/app/base.apk', stderr: '', exitCode: 0 };
      if (argv.includes('pidof')) return { ok: false, stdout: '', stderr: '', exitCode: 1, error: 'adb exited with status 1' };
      return { ok: true, stdout: 'com.example.app/.MainActivity', stderr: '', exitCode: 0 };
    });
    expect(result).toEqual({
      serial: 'device-1', package: 'com.example.app', installed: true,
      pid: null, launcherActivity: 'com.example.app/.MainActivity',
    });
  });
});
