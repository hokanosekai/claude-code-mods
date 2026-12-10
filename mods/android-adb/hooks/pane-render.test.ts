import type { CommandRunInput, On } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

const SERIAL = 'ABCDEF0123456789';
const PKG = 'com.example.app';
const PANE = { plugin: 'android-adb', component: 'Pane', requestId: 'android-adb', props: { title: 'Android ADB', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 24 }, view: {} }, viewport: { rows: 30, columns: 100 } } as const;
const RUN_ADB: CommandRunInput = { command: 'adb', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } };

// Shapes of a real device (Android 13): 132 third-party packages, focus only in the full `dumpsys window`.
const DEVICES = `List of devices attached\n${SERIAL}       device usb:3-9 product:example_eea model:Example_1 device:example transport_id:15\n\n`;
const PACKAGES = [
  ...Array.from({ length: 129 }, (_, i) => `package:com.vendor.app${String(i).padStart(3, '0')}`),
  `package:${PKG}`, `package:${PKG}.test`, 'package:com.example.sample',
].join('\n') + '\n';
const WINDOW = `WINDOW MANAGER DISPLAY CONTENTS (dumpsys window displays)\n${'x'.repeat(12000)}\n  mCurrentFocus=Window{d7241b5 u0 ${PKG}/${PKG}.MainActivity}\n  mFocusedApp=ActivityRecord{1003e71 u0 ${PKG}/.MainActivity} t795}\n    mAwake=true mScreenOnEarly=true mScreenOnFully=true\n    mShowingDream=false mDreamingLockscreen=false\n`;

function answer(argv: readonly string[]): { exitCode: number; stdout: string; stderr: string } {
  const joined = argv.join(' ');
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });
  if (joined.endsWith('devices -l')) return ok(DEVICES);
  if (joined.includes('getprop ro.build.version.sdk')) return ok('33\n');
  if (joined.includes('getprop ro.product.model')) return ok('Example_1\n');
  if (joined.includes('getprop ro.build.version.release')) return ok('13\n');
  if (joined.includes('pm list packages')) return ok(PACKAGES);
  if (joined.includes('pidof')) return ok('23391\n');
  if (joined.includes('resolve-activity')) return ok(`${PKG}/.MainActivity\n`);
  if (joined.includes('package path')) return ok(`package:/data/app/${PKG}/base.apk\n`);
  if (joined.includes('dumpsys window windows')) return ok('WINDOW MANAGER WINDOWS\n  Window #0 Window{abc u0 NavigationBar0}\n');
  if (joined.includes('dumpsys window displays')) return ok('  mRotation=ROTATION_0\n');
  if (joined.includes('dumpsys window')) return ok(WINDOW);
  if (joined.includes('wm size')) return ok('Physical size: 1080x2400\n');
  if (joined.includes('uiautomator dump')) return ok(`<?xml version='1.0'?><hierarchy rotation="0"><node class="android.widget.FrameLayout" package="${PKG}" bounds="[0,0][1080,2400]" clickable="false" enabled="true"><node class="android.view.View" package="${PKG}" bounds="[0,0][1080,200]" clickable="true" enabled="true"><node text="Open menu" class="android.widget.TextView" package="${PKG}" bounds="[10,10][200,100]" clickable="false" enabled="true"/></node><node text="Good afternoon." class="android.widget.TextView" package="${PKG}" bounds="[0,300][1080,400]" clickable="false" enabled="true"/></node></hierarchy>`);
  // The live capture script: prints the fixed path of the screen file.
  if (argv[0] === 'sh' && argv[3] === 'android-adb-live') return ok('/tmp/android-adb-live01/screen.png\n');
  return ok('');
}

type Answer = (argv: readonly string[]) => { exitCode: number; stdout: string; stderr: string };
function world(on: On, calls: string[], respond: Answer = answer) {
  const clock = mock.clock(on);
  mock.store(on);
  on('process.run', async (_$, e) => {
    calls.push(e.argv.join(' '));
    return { value: { ...respond(e.argv), isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on('ui.open', async () => ({ value: { isPlaced: true } }));
  on('session.repo', async () => ({ value: null }));
  on('session.cwd', async () => ({ value: '/work/no-gradle' }));
  on('fs.list', async () => ({ value: [] }));
  on('fs.stat', (async (_$: unknown, e: { path: string }) => ({ value: { realPath: e.path } })) as never);
  return clock;
}

function selectOptions(drawn: unknown, key: string): string[] {
  const found: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type === 'Select' && node.props?.key === key) found.push(...node.props.options.map((option: { value: string }) => option.value));
    walk(node.children);
  };
  walk(drawn);
  return found;
}

describe('/adb pane through the engine with a real device shape', () => {
  test('Application view stays drawn with 132 installed packages, filter narrows the Select', async ($, on) => {
    const calls: string[] = [];
    const clock = world(on, calls);

    const opened = await $.command.run(RUN_ADB);
    expect(JSON.stringify(opened)).toContain('opened');

    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' });
    let drawn = await ui.drawn();
    expect(`devices after open: ${JSON.stringify(drawn)}`).toContain('device-selector');

    await ui.select({ key: 'device-selector', value: SERIAL });
    await ui.press({ key: 'view-application' });
    drawn = await ui.drawn();
    let text = JSON.stringify(drawn);
    expect(`application view: ${text}`).toContain('"children":["Application"]');
    expect(`application view: ${text}`).toContain('app-filter');
    const all = selectOptions(drawn, 'app-selector');
    expect(all.length).toBeGreaterThan(0);
    expect(all.length).toBeLessThanOrEqual(64);
    expect(`application view: ${text}`).toContain('installed packages hidden');

    await ui.input({ key: 'app-filter', text: 'example', kind: 'change' });
    drawn = await ui.drawn();
    text = JSON.stringify(drawn);
    const filtered = selectOptions(drawn, 'app-selector');
    expect(filtered).toEqual([PKG, `${PKG}.test`, 'com.example.sample']);
    expect(text).not.toContain('installed packages hidden');

    await ui.select({ key: 'app-selector', value: PKG });
    drawn = await ui.drawn();
    text = JSON.stringify(drawn);
    expect(`application selected: ${text}`).toContain(`${PKG} · PID 23391`);

    // Live view: one tick of the mocked clock captures the screen into a fixed file and reads the tree.
    await clock.advance(1000);
    drawn = await ui.drawn();
    text = JSON.stringify(drawn);
    expect(`live view: ${text}`).toContain('"key":"adb-screenshot"');
    expect(`live view: ${text}`).toContain('/tmp/android-adb-live01/screen.png');
    expect(`live view: ${text}`).toContain('"generation":');
    expect(`live view: ${text}`).toContain('"key":"tree-0"');
    expect(`live view: ${text}`).toContain('Good afternoon.');
    const liveCalls = calls.filter((c) => c.includes('android-adb-live')).length;
    await clock.advance(1000);
    expect(calls.filter((c) => c.includes('android-adb-live')).length).toBeGreaterThan(liveCalls);
    // The tree folds: pressing the first node collapses its children.
    await ui.press({ key: 'tree-0' });
    text = JSON.stringify(await ui.drawn());
    expect(`collapsed: ${text}`).not.toContain('Open menu');

    await ui.press({ key: 'view-logs' });
    text = JSON.stringify(await ui.drawn());
    expect(`logs view: ${text}`).toContain('"children":["Logs"]');
    // process.spawn is not answered in this test: the failure must land in the Logs view, not as a rejection.
    expect(`logs view: ${text}`).toContain('Logcat stream unavailable');
    // Leaving the Application view stops the live timer: no new capture after a tick.
    const afterLogs = calls.filter((c) => c.includes('android-adb-live')).length;
    await clock.advance(2000);
    expect(calls.filter((c) => c.includes('android-adb-live')).length).toBe(afterLogs);
    await ui.unmount();
    expect(calls.some((c) => c.includes('pm list packages -3'))).toBe(true);
  });

  test('reports an unplaced pane and starts no polling on a surface without panes', async ($, on) => {
    const calls: string[] = [];
    mock.clock(on);
    mock.store(on);
    on('process.run', async (_$, e) => { calls.push(e.argv.join(' ')); return { value: { ...answer(e.argv), isStdoutTruncated: false, isStderrTruncated: false } }; });
    on('ui.open', async () => ({ value: { isPlaced: false, reason: 'no pane on this surface' } }));
    on('session.repo', async () => ({ value: null }));
    on('session.cwd', async () => ({ value: '/work/no-gradle' }));
    on('fs.list', async () => ({ value: [] }));
    const opened = await $.command.run(RUN_ADB);
    expect(JSON.stringify(opened)).toContain('not shown');
    expect(JSON.stringify(opened)).toContain('no pane on this surface');
    expect(calls.filter((c) => c.endsWith('devices -l'))).toEqual([]);
  });

  test('a pane left open across a plugin reload is adopted by its first render: buttons and live view work again', async ($, on) => {
    // No /adb here: the engine draws the pane that survived the reload, the fresh module has no paneApi yet.
    const calls: string[] = [];
    const clock = world(on, calls);
    // The state the previous module instance left behind, answered from memory beneath the plugin.
    const state: Record<string, unknown> = { view: 'application', serial: SERIAL, package: PKG };
    // `$.state.get` resolves a StateRead { value, isSet, version }: the hook's answer wraps it once more.
    let version = 1;
    on('state.get', async (_$, e) => { const key = (e as { key: string }).key; return { value: { value: state[key], isSet: key in state, version } }; });
    on('state.set', async (_$, e) => { const { key, value } = e as { key: string; value: unknown }; state[key] = value; version += 1; return { value: { isSet: true, version } }; });
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' });
    await clock.advance(1000);
    let text = JSON.stringify(await ui.drawn());
    expect(`adopted live: ${text}`).toContain('"key":"adb-screenshot"');
    expect(`adopted options: ${text}`).toContain('app-selector');
    await ui.press({ key: 'view-devices' });
    text = JSON.stringify(await ui.drawn());
    expect(`adopted devices: ${text}`).toContain('"children":["Devices"]');
    expect(`adopted devices: ${text}`).toContain(SERIAL);
    await ui.unmount();
  });

  test('renders the three views on terminal and desktop with no device at all', async ($, on) => {
    world(on, [], (argv) => ({ exitCode: 1, stdout: '', stderr: argv.join(' ').endsWith('devices -l') ? 'adb: no devices/emulators found' : 'error' }));
    await $.command.run(RUN_ADB);
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface });
      for (const [key, title] of [['view-application', 'Application'], ['view-logs', 'Logs'], ['view-devices', 'Devices']] as const) {
        await ui.press({ key });
        expect(`${surface} ${key}: ${JSON.stringify(await ui.drawn())}`).toContain(`"children":["${title}"]`);
      }
      await ui.unmount();
    }
  });
});
