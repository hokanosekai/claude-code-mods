import type { Register } from 'claude-code';
import { describe, expect, test } from 'claude-code/testing';
import { register } from './register';

// Engine fakes answer only the fields the mod reads, so a hook is handed to `on` as is.
const fake = (hook: unknown): never => hook as never;

describe('android-adb registration', () => {
  test('loads the registration function', () => {
    expect(typeof register).toBe('function');
  });

  test('registers every tool before continuing session.start', async () => {
    const hooks = new Map<string, Function[]>();
    const matchers = new Map<string, unknown[]>();
    const order: string[] = [];
    const caught: string[] = [];
    const on = ((event: string, ...args: unknown[]) => {
      if (args.length > 1 && typeof args[0] === 'object') matchers.set(event, [...(matchers.get(event) ?? []), args[0]]);
      const callback = args.at(-1);
      if (typeof callback === 'function') hooks.set(event, [...(hooks.get(event) ?? []), callback]);
      return { catch: () => { caught.push(event); } };
    }) as Parameters<Register>[0];
    register(on, {} as Parameters<Register>[1]);
    const start = hooks.get('session.start')?.[0];
    expect(typeof start).toBe('function');
    const fake$ = {
      tool: { register: async (tool: { name: string }) => { order.push(tool.name); } },
      command: { register: async () => {} },
    };
    await start!(fake$, {}, async () => { order.push('next'); return {}; });
    const expected = [
      'adb_list_devices', 'adb_inspect_device', 'adb_inspect_app', 'adb_logcat', 'adb_clear_logcat', 'adb_logcat_follow', 'adb_get_ui_tree',
      'adb_logcat_wait', 'adb_install_apk', 'adb_launch_app', 'adb_stop_app', 'adb_deploy',
      'adb_capture_screen', 'adb_tap', 'adb_input_text', 'adb_read_app_file',
      'adb_tap_element', 'adb_wait_for', 'adb_key', 'adb_swipe',
      'adb_pull_app_file', 'adb_list_app_files', 'adb_app_process',
      'adb_device_status', 'adb_set_screen', 'adb_set_connectivity', 'adb_wait_device',
      'adb_screenrecord', 'adb_screenrecord_start', 'adb_screenrecord_stop', 'adb_demo_mode',
      'adb_scrcpy_record', 'adb_scrcpy_record_start', 'adb_scrcpy_record_stop',
    ];
    expect(order.slice(0, expected.length)).toEqual(expected);
    expect(order[expected.length]).toBe('next');
    // Every registered tool has exactly one tool.run route (tool.call runs ahead of the permission check, so adb calls would be refused), whatever the registration order.
    const toolRoutes = (matchers.get('tool.run') ?? []).map((matcher) => (matcher as { tool: string }).tool).filter((name) => name.startsWith('mcp__android-adb__'));
    expect([...toolRoutes].sort()).toEqual(expected.map((name) => `mcp__android-adb__${name}`).sort());
    // Every tool is also allowed at tool.check (the handlers confirm with the person themselves), so none prompts again.
    const checkRoutes = (matchers.get('tool.check') ?? []).map((matcher) => (matcher as { tool: string }).tool);
    expect([...checkRoutes].sort()).toEqual(expected.map((name) => `mcp__android-adb__${name}`).sort());
    const check = hooks.get('tool.check')?.[0] as (...args: unknown[]) => unknown;
    expect(check({}, { tool: 'mcp__android-adb__adb_tap' }, () => 'next')).toEqual({ decision: 'allow' });
    expect(check({}, { tool: 'Bash' }, () => 'next')).toBe('next');
    // Every gating hook has an engine-level .catch: a hook that throws or overruns must not be a pass-through.
    expect(caught.filter((event) => event === 'tool.run')).toHaveLength(expected.length);
    expect(caught.filter((event) => event === 'tool.call')).toHaveLength(1);
    expect((matchers.get('tool.call') ?? []).map((matcher) => (matcher as { tool: string }).tool)).toEqual(['Bash']);
    expect(caught).toContain('ui.close');
    expect(hooks.has('command.run')).toBe(true);
    expect(hooks.has('ui.render')).toBe(true);
    expect(hooks.has('ui.close')).toBe(true);
    expect(matchers.get('ui.render')).toEqual([{ component: 'Pane', requestId: 'android-adb' }]);
  });

  test('runs the device listing through the engine without injected dependencies', async ($, on) => {
    on('state.get', fake(() => ({ value: '' })));
    on('state.set', fake(() => ({ value: undefined })));
    on('process.run', fake(async () => ({ value: { exitCode: 0, stdout: 'List of devices attached\nemulator-5554 device product:sdk\n', stderr: '' } })));
    const result = await $.tool.call({ tool: 'mcp__android-adb__adb_list_devices' });
    expect(JSON.parse(String(result.result))).toEqual([{ serial: 'emulator-5554', state: 'device', details: 'product:sdk' }]);
  });

  test('inspects a device through the engine without injected dependencies', async ($, on) => {
    on('state.get', fake(() => ({ value: '' })));
    on('state.set', fake(() => ({ value: undefined })));
    on('session.repo', fake(() => ({ value: { root: '/main-checkout', remote: null, internal: false, name: null } })));
    on('session.cwd', fake(() => ({ value: '/worktree/project' })));
    on('fs.stat', fake(() => ({ value: { realPath: '/work' } })));
    on('store.get', fake(() => ({ value: undefined })));
    on('process.run', fake((_: unknown, event: { argv: string[] }) => ({ value: {
      exitCode: 0,
      stdout: event.argv.includes('devices') ? 'List of devices attached\nemulator-5554 device product:sdk\n'
        : event.argv.at(-1) === 'ro.product.model' ? 'Pixel_8'
        : event.argv.at(-1) === 'ro.build.version.release' ? '15'
        : '35',
      stderr: '',
    } })));
    const result = await $.tool.call({ tool: 'mcp__android-adb__adb_inspect_device' });
    expect(JSON.parse(String(result.result))).toEqual({ serial: 'emulator-5554', model: 'Pixel_8', androidVersion: '15', sdk: '35' });
  });

});
