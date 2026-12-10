// Regressions from the first real-device run of v0.2 (report adb-v02-report.md, 2026-10-07).
import { describe, expect, test } from 'claude-code/testing';
import { installApk } from './controls';
import { classifyBashCommand, stripHeredocs } from './bash-guard';
import { parseUiTree, projectUiXml, treeLabel } from './ui-tree';
import { runUiAction } from './ui-actions';
import { rotationCommands, runDeviceStateTool, readDeviceStatus } from './device-state';
import { logcatWait, snapshotLogcat } from './logcat';
import { runDeploy } from './deploy';
import { YES } from './approval';

const PKG = 'com.example.app';
const ok = (stdout: string) => ({ ok: true, stdout, stderr: '', exitCode: 0 });

describe('fixes after the real-device report', () => {
  test('installApk and deploy accept the repository root as an async function (fs.stat got a function before)', async () => {
    const statted: unknown[] = [];
    const result = await installApk({ serial: 'device-1', package: PKG, path: 'app/build/outputs/apk/debug/app-debug.apk' }, {
      repoPath: async () => '/repo',
      stat: async (path) => { statted.push(path); return { realPath: path }; },
      run: async () => ok(''),
      runInstall: async () => ({ ok: true, stdout: 'Success', stderr: '' }),
      ask: async () => YES,
    });
    expect(result.ok).toBe(true);
    expect(statted.every((path) => typeof path === 'string')).toBe(true);
    expect(statted).toContain('/repo/app/build/outputs/apk/debug/app-debug.apk');
  });

  test('a wait hands back with pending=true before the hook budget runs out', async () => {
    const WINDOW = `mAwake=true\n  mCurrentFocus=Window{a u0 ${PKG}/.Main}\n`;
    const XML = `<hierarchy><node text="Loading" class="android.widget.TextView" package="${PKG}" bounds="[0,0][100,100]" clickable="false" enabled="true"/></hierarchy>`;
    let clock = 10_000_000;
    const sleep = async (ms: number) => { clock += ms; };
    const now = () => clock;
    const deps = {
      run: async () => ok(''),
      uiRun: async (argv: string[]) => argv[1] === 'dumpsys' ? ok(WINDOW) : ok(XML),
      ask: async () => YES,
      sleep,
      now,
      sleepBudgetMs: 2500,
    };
    const first = await runUiAction('adb_wait_for', { text: 'Ready', timeoutMs: 60_000, intervalMs: 1000 }, 'device-1', PKG, deps);
    expect(first.ok).toBe(true);
    expect(first.pending).toBe(true);
    expect(first.elapsedMs).toBe(2000);
    expect(first.message).toContain('Call adb_wait_for again');
    // The same call again resumes the ledger: the total grows, the per-call slice starts over.
    clock += 500;
    const second = await runUiAction('adb_wait_for', { text: 'Ready', timeoutMs: 60_000, intervalMs: 1000 }, 'device-1', PKG, deps);
    expect(second.pending).toBe(true);
    expect(second.elapsedMs).toBe(2000);
    expect(second.totalElapsedMs).toBe(4500);
    // A series that exceeds timeoutMs ends with timedOut, whatever the per-call budget.
    clock += 60_000;
    const last = await runUiAction('adb_wait_for', { text: 'Ready', timeoutMs: 60_000, intervalMs: 1000 }, 'device-1', PKG, deps);
    expect(last.ok).toBe(false);
    expect(last.timedOut).toBe(true);
    expect(last.totalElapsedMs).toBeGreaterThan(60_000);

    const device = await runDeviceStateTool('adb_wait_device', { timeoutMs: 60_000, intervalMs: 2000 }, 'device-9', { run: async () => ok(''), ask: async () => '', sleep, now, sleepBudgetMs: 5000, listDevices: async () => [] });
    expect(device.ok).toBe(true);
    expect(device.pending).toBe(true);
    expect(device.elapsedMs).toBe(4000);

    const run = async (argv: string[]) => { if (argv.includes('pidof')) return ok('4242\n'); if (argv.includes('getprop')) return ok('33\n'); return ok(''); };
    const logs = await logcatWait('device-1', PKG, 'never', { timeoutMs: 60_000, intervalMs: 1500, sleepBudgetMs: 4000, now }, run, sleep);
    expect(logs.ok).toBe(true);
    expect(logs.pending).toBe(true);
    expect(logs.polls).toBe(3);
  });

  test('rotation goes through cmd window user-rotation, stay-awake is skipped when already set', async () => {
    expect(rotationCommands('1')).toEqual([['shell', 'cmd', 'window', 'user-rotation', 'free']]);
    expect(rotationCommands('1', '0')).toEqual([['shell', 'cmd', 'window', 'user-rotation', 'lock', '0'], ['shell', 'cmd', 'window', 'user-rotation', 'free']]);
    expect(rotationCommands('0', '1')).toEqual([['shell', 'cmd', 'window', 'user-rotation', 'lock', '1']]);
    const calls: string[][] = [];
    let stored = '';
    const run = async (argv: string[]) => {
      calls.push(argv);
      if (argv[1] === 'settings' && argv[2] === 'get') return ok(argv[4] === 'stay_on_while_plugged_in' ? '7\n' : argv[4] === 'accelerometer_rotation' ? '1\n' : '0\n');
      return ok('');
    };
    const deps = { run, ask: async () => 'Yes, apply', sleep: async () => {}, restore: { get: async () => stored, set: async (value: string) => { stored = value; } } };
    const skipped = await runDeviceStateTool('adb_set_screen', { stayAwake: true }, 'device-1', deps);
    expect(skipped.ok).toBe(true);
    expect(skipped.message).toContain('already');
    expect(calls.some((argv) => argv[1] === 'svc')).toBe(false);
    const landscape = await runDeviceStateTool('adb_set_screen', { rotation: 'landscape' }, 'device-1', deps);
    expect(landscape.ok).toBe(true);
    expect(landscape.applied).toEqual(['shell cmd window user-rotation lock 1']);
    expect(JSON.parse(stored)).toEqual({ 'device-1': { accelerometerRotation: '1', userRotation: '0' } });
    const restored = await runDeviceStateTool('adb_set_screen', { restore: true }, 'device-1', deps);
    expect(restored.applied).toEqual(['shell cmd window user-rotation lock 0', 'shell cmd window user-rotation free']);
    expect(calls.some((argv) => argv[1] === 'settings' && argv[2] === 'put')).toBe(false);
  });

  test('a failing device command gives a short message with the trace in detail', async () => {
    const run = async (argv: string[]) => argv[1] === 'settings' && argv[2] === 'get' ? ok('1\n') : { ok: false, stdout: '', stderr: 'Exception occurred while executing \'put\':\njava.lang.SecurityException: com.android.shell was not granted this permission: android.permission.WRITE_SETTINGS.\n\tat com.android.providers.settings.SettingsProvider.enforceWritePermission(SettingsProvider.java:2632)', exitCode: 255 };
    const result = await runDeviceStateTool('adb_set_connectivity', { wifi: false }, 'device-1', { run, ask: async () => 'Yes, apply', sleep: async () => {} });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('permission');
    expect(result.message.length).toBeLessThan(200);
    expect(String(result.detail)).toContain('SettingsProvider.java');
  });

  test('device status reads the effective display rotation and a readable battery status', async () => {
    const run = async (argv: string[]) => {
      const joined = argv.join(' ');
      if (joined.includes('dumpsys battery')) return ok('  status: 2\n  level: 99\n  temperature: 332\n  USB powered: true\n  AC powered: false\n');
      if (joined.includes('dumpsys window')) return ok('  mRotation=ROTATION_90\n  mAwake=true\n');
      if (argv[1] === 'settings') return ok(argv[4] === 'user_rotation' ? '0\n' : '1\n');
      return ok('');
    };
    const status = await readDeviceStatus('device-1', run);
    expect(status.battery.status).toBe('charging');
    expect(status.screen.userRotation).toBe('portrait');
    expect(status.screen.displayRotation).toBe('landscape');
  });

  test('the Bash guard ignores heredoc bodies that mention adb or carry a glob', () => {
    const command = "cat >> report.md <<'EOF'\n### adb shell input tap 1 2 refused\nglob * here\nEOF";
    expect(stripHeredocs(command)).toBe('cat >> report.md ');
    expect(classifyBashCommand(command).kind).toBe('unrelated');
    expect(classifyBashCommand('adb shell input tap 1 2').kind).toBe('deny');
    expect((classifyBashCommand('adb shell svc wifi disable') as { reason: string }).reason).toContain('adb_set_connectivity');
    expect((classifyBashCommand('adb shell svc power stayon usb') as { reason: string }).reason).toContain('adb_set_screen');
  });

  test('a Compose clickable without text borrows the label of its first descendant', () => {
    const xml = `<hierarchy><node class="android.view.View" package="${PKG}" bounds="[0,0][400,100]" clickable="true" enabled="true"><node class="android.view.View" package="${PKG}" bounds="[0,0][400,100]" clickable="false" enabled="true"><node text="Load model" class="android.widget.TextView" package="${PKG}" bounds="[10,10][390,90]" clickable="false" enabled="true"/></node></node><node class="android.view.View" package="${PKG}" bounds="[0,200][400,300]" clickable="true" enabled="true"><node text="Delete" class="android.widget.TextView" package="${PKG}" bounds="[10,210][390,290]" clickable="false" enabled="true"/></node></hierarchy>`;
    const lines = projectUiXml(xml).split('\n');
    expect(lines[0]).toBe('View bounds=[0,0][400,100] center=(200,50) clickable label="Load model"');
    expect(lines.find((line) => line.includes('bounds=[0,200]'))).toContain('label="Delete"');
  });

  test('deploy waits for the PID before the follow and keeps ok=true when the follow cannot start', async () => {
    const steps: string[] = [];
    const base = {
      targets: { fs: { list: async () => [], stat: async (path: string) => ({ realPath: path }), read: async () => '' }, session: { repo: async () => ({ root: '/repo' }), cwd: async () => '/repo' }, store: { get: async () => undefined, set: async () => {} } },
      repoRoot: async () => '/repo',
      ask: async () => 'Yes, deploy',
      install: async () => { steps.push('install'); return { ok: true, message: 'ok' }; },
      clearLogcat: async () => { steps.push('clear'); return { ok: true }; },
      launch: async () => { steps.push('launch'); return { ok: true, message: 'ok' }; },
      follow: async () => { steps.push('follow'); return { ok: true }; },
    };
    const noPid = await runDeploy({ apk: '/repo/app.apk', follow: true }, 'device-1', PKG, { ...base, waitForPid: async () => { steps.push('waitpid'); return false; } });
    expect(noPid.ok).toBe(true);
    expect((noPid as { steps?: string[] }).steps).toEqual(['install', 'clear-logcat', 'launch']);
    expect(String((noPid as { followWarning?: string }).followWarning)).toContain('PID');
    expect(steps).toEqual(['install', 'clear', 'launch', 'waitpid']);
    steps.length = 0;
    const withPid = await runDeploy({ apk: '/repo/app.apk', follow: true }, 'device-1', PKG, { ...base, waitForPid: async () => { steps.push('waitpid'); return true; } });
    expect((withPid as { steps?: string[] }).steps).toEqual(['install', 'clear-logcat', 'launch', 'follow']);
    expect(steps).toEqual(['install', 'clear', 'launch', 'waitpid', 'follow']);
  });

  test('a leaf toggle without text takes the label of its sibling', () => {
    const row = `<node class="android.view.View" package="${PKG}" bounds="[0,0][1080,144]" clickable="false" enabled="true"><node text="Thinking" class="android.widget.TextView" package="${PKG}" bounds="[48,40][300,100]" clickable="false" enabled="true"/><node class="android.view.View" package="${PKG}" bounds="[900,20][1040,120]" clickable="true" checked="true" enabled="true"/></node>`;
    const before = `<node class="android.view.View" package="${PKG}" bounds="[0,200][1080,344]" clickable="false" enabled="true"><node class="android.view.View" package="${PKG}" bounds="[900,220][1040,320]" clickable="true" enabled="true"/><node text="Stream" class="android.widget.TextView" package="${PKG}" bounds="[48,240][300,300]" clickable="false" enabled="true"/></node>`;
    const lines = projectUiXml(`<hierarchy>${row}${before}</hierarchy>`).split('\n');
    expect(lines.find((line) => line.includes('bounds=[900,20]'))).toContain('label="Thinking"');
    expect(lines.find((line) => line.includes('bounds=[900,220]'))).toContain('label="Stream"');
  });

  test('a tiny tap target is refused unless forced', async () => {
    const WINDOW = `mAwake=true\n  mCurrentFocus=Window{a u0 ${PKG}/.Main}\n`;
    const XML = `<hierarchy><node content-desc="Import a GGUF file" class="android.view.View" package="${PKG}" bounds="[2280,175][2285,247]" clickable="true" enabled="true"/></hierarchy>`;
    const calls: string[][] = [];
    const deps = { run: async (argv: string[]) => { calls.push(argv); return ok(''); }, uiRun: async (argv: string[]) => argv[1] === 'dumpsys' ? ok(WINDOW) : ok(XML), ask: async () => YES, sleep: async () => {} };
    const refused = await runUiAction('adb_tap_element', { desc: 'Import a GGUF file' }, 'device-1', PKG, deps);
    expect(refused.ok).toBe(false);
    expect(refused.tiny).toBe(true);
    expect(calls.length).toBe(0);
    const forced = await runUiAction('adb_tap_element', { desc: 'Import a GGUF file', force: true }, 'device-1', PKG, deps);
    expect(forced.ok).toBe(true);
  });

  test('an empty tagged snapshot says what window the device tail covered', async () => {
    const run = async (argv: string[]) => { if (argv.includes('pidof')) return ok('4242\n'); if (argv.includes('getprop')) return ok('33\n'); return ok('10-07 14:00:00.000  1  1 I Quality : noise\n10-07 14:05:00.000  1  1 I Quality : noise\n'); };
    const result = await snapshotLogcat('device-1', PKG, 15, run, 200, 8000, 'V', '', ['MyApp:V', '*:S'], true);
    expect(result.lines).toBe('');
    expect(result.coveredFrom).toBe('10-07 14:00:00.000');
  });
});

describe('collapsible UI tree', () => {
  test('parseUiTree keeps the hierarchy children, folds empty wrappers and numbers the paths', () => {
    const P = 'com.example.app';
    const xml = `<?xml version='1.0'?><hierarchy rotation="0"><node class="android.widget.FrameLayout" package="${P}" bounds="[0,0][1080,2400]" clickable="false" enabled="true"><node class="android.view.View" package="${P}" bounds="[0,0][1080,2400]" clickable="false" enabled="true"><node class="android.view.View" package="${P}" bounds="[0,0][1080,200]" clickable="true" enabled="true"><node text="Open menu" class="android.widget.TextView" package="${P}" bounds="[10,10][200,100]" clickable="false" enabled="true"/></node><node text="Good afternoon." class="android.widget.TextView" package="${P}" bounds="[0,300][1080,400]" clickable="false" enabled="true"/><node text="Other app" class="android.widget.TextView" package="com.other" bounds="[0,0][1,1]" clickable="true" enabled="true"/></node></node></hierarchy>`;
    const tree = parseUiTree(xml, P);
    // <hierarchy> and the single-child FrameLayout wrapper vanish: the root is the View holding two children.
    expect(tree).toHaveLength(1);
    expect(tree[0]!.path).toBe('0');
    expect(tree[0]!.children.map((entry) => treeLabel(entry.node))).toEqual(['View ●', 'TextView "Good afternoon."']);
    expect(tree[0]!.children[0]!.path).toBe('0.0');
    expect(tree[0]!.children[0]!.children[0]!.node.text).toBe('Open menu');
    expect(JSON.stringify(tree)).not.toContain('Other app');
  });
});
