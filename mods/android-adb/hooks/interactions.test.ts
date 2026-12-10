import { describe, expect, test } from 'claude-code/testing';
import { runInteraction } from './interactions';

const focused = { ok: true, stdout: 'mCurrentFocus=Window{a u0 com.example.app/.MainActivity}', stderr: '', exitCode: 0 };

describe('Android app interactions', () => {
  test('refuses taps when another app is foreground, before asking or sending input', async () => {
    let asked = false;
    let executed = false;
    const result = await runInteraction('adb_tap', { package: 'com.example.app', x: 10, y: 20 }, 'device-1', '', {
      run: async () => ({ ...focused, stdout: 'mCurrentFocus=Window{a u0 com.android.launcher3/.Launcher}' }),
      processRun: async () => { executed = true; return { exitCode: 0, stdout: '', stderr: '' }; },
      ask: async () => { asked = true; return 'Yes, run'; },
    });
    expect(result.ok).toBe(false);
    expect(asked).toBe(false);
    expect(executed).toBe(false);
  });

  test('asks before tapping and sends only fixed input arguments', async () => {
    const calls: string[][] = [];
    let question = '';
    const result = await runInteraction('adb_tap', { package: 'com.example.app', x: 10, y: 20 }, 'device-1', '', {
      run: async (argv) => { calls.push(argv); return focused; },
      processRun: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      ask: async (value) => { question = value; return 'Yes, run'; },
    });
    expect(result.ok).toBe(true);
    expect(calls).toEqual([['shell', 'dumpsys', 'window'], ['shell', 'dumpsys', 'window'], ['shell', 'input', 'tap', '10', '20']]);
    expect(question.includes('adb -s device-1 shell input tap 10 20')).toBe(true);
  });

  test('rechecks foreground after confirmation and refuses a tap if focus changed', async () => {
    let calls = 0;
    let executed = false;
    const result = await runInteraction('adb_tap', { package: 'com.example.app', x: 10, y: 20 }, 'device-1', '', {
      run: async () => {
        calls++;
        return calls === 1 ? focused : { ...focused, stdout: 'mCurrentFocus=Window{a u0 com.android.launcher3/.Launcher}' };
      },
      processRun: async () => { executed = true; return { exitCode: 0, stdout: '', stderr: '' }; },
      ask: async () => 'Yes, run',
    });
    expect(result.ok).toBe(false);
    expect(calls).toBe(2);
    expect(executed).toBe(false);
  });

  test('writes a bounded screenshot to a local file and returns only its path and size', async () => {
    let command: string[] = [];
    const result = await runInteraction('adb_capture_screen', { package: 'com.example.app' }, 'device-1', '', {
      run: async () => focused,
      processRun: async (argv) => { command = argv; return { exitCode: 0, stdout: '/tmp/android-adb-abcdef/screen.png\n4096\n', stderr: '' }; },
      ask: async () => 'Yes, run',
      adbPath: '/opt/android/platform-tools/adb',
    });
    expect(result.ok).toBe(true);
    expect(result.path).toBe('/tmp/android-adb-abcdef/screen.png');
    expect(result.bytes).toBe(4096);
    expect(JSON.stringify(result).includes('base64')).toBe(false);
    expect(command[0]).toBe('sh');
    expect(command[4]).toBe('/opt/android/platform-tools/adb');
    expect(command[2]).toContain('mktemp -d');
  });

  test('uses an untruncated window dump when checking screenshot focus', async () => {
    let normalChecks = 0;
    let focusChecks = 0;
    const result = await runInteraction('adb_capture_screen', { package: 'com.example.app' }, 'device-1', '', {
      run: async () => { normalChecks++; return { ...focused, stdout: 'truncated before focus' }; },
      focusRun: async () => { focusChecks++; return focused; },
      processRun: async () => ({ exitCode: 0, stdout: '/tmp/android-adb-abcdef/screen.png\n4096\n', stderr: '' }),
      ask: async () => 'Yes, run',
    });
    expect(result.ok).toBe(true);
    expect(normalChecks).toBe(0);
    expect(focusChecks).toBe(1);
  });

  test('rejects accented text before confirmation or input', async () => {
    let asked = false;
    let inputSent = false;
    const result = await runInteraction('adb_input_text', { package: 'com.example.app', text: 'café' }, 'device-1', '', {
      run: async () => focused,
      processRun: async () => { inputSent = true; return { exitCode: 0, stdout: '', stderr: '' }; },
      ask: async () => { asked = true; return 'Yes, run'; },
    });
    expect(result.ok).toBe(false);
    expect(asked).toBe(false);
    expect(inputSent).toBe(false);
  });

  test('does not send input when confirmation is declined', async () => {
    let inputSent = false;
    const result = await runInteraction('adb_input_text', { package: 'com.example.app', text: 'hello' }, 'device-1', '', {
      run: async (argv) => { if (argv[1] === 'input') inputSent = true; return focused; },
      processRun: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      ask: async () => 'Cancel',
    });
    expect(result.ok).toBe(false);
    expect(inputSent).toBe(false);
  });

  test('escapes percent and spaces for Android input text', async () => {
    const commands: string[][] = [];
    const result = await runInteraction('adb_input_text', { package: 'com.example.app', text: 'a b%20' }, 'device-1', '', {
      run: async (argv) => { commands.push(argv); return focused; },
      processRun: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      ask: async () => 'Yes, run',
    });
    expect(result.ok).toBe(true);
    expect(commands.at(-1)).toEqual(['shell', 'input', 'text', "'a%sb%2520'"]);
  });

  test('rejects traversal paths before confirmation and shell execution', async () => {
    let calls = 0;
    const result = await runInteraction('adb_read_app_file', { package: 'com.example.app', path: 'files/../../secret' }, 'device-1', '', {
      run: async () => { calls++; return focused; },
      processRun: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      ask: async () => 'Yes, run',
    });
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });

  test('redacts and bounds private app file contents', async () => {
    let question = '';
    const result = await runInteraction('adb_read_app_file', { package: 'com.example.app', path: 'files/config.txt' }, 'device-1', '', {
      run: async () => ({ ...focused, stdout: 'token=ghp_abcdefghijklmnopqrstuvwxyz123456' }),
      processRun: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      ask: async (value) => { question = value; return 'Yes, run'; },
      outputMaxChars: 80,
    });
    expect(question.includes('run-as com.example.app cat files/config.txt')).toBe(true);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result).includes('ghp_abcdefghijklmnopqrstuvwxyz')).toBe(false);
  });
});
