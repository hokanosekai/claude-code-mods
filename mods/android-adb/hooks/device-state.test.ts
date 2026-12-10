import { describe, expect, test } from 'claude-code/testing';
import { readDeviceStatus, restoreAllDeviceState, runDeviceStateTool } from './device-state';

const ok = (stdout: string) => ({ ok: true, stdout, stderr: '', exitCode: 0 });

function world(settings: Record<string, string>, answer = 'Yes, apply') {
  const calls: string[][] = [];
  const state = { ...settings };
  let stored = '';
  const run = async (argv: string[]) => {
    calls.push(argv);
    const joined = argv.join(' ');
    if (argv[1] === 'settings' && argv[2] === 'get') return ok(`${state[`${argv[3]}/${argv[4]}`] ?? 'null'}\n`);
    if (argv[1] === 'settings' && argv[2] === 'put') { state[`${argv[3]}/${argv[4]}`] = argv[5] ?? ''; return ok(''); }
    if (joined.includes('dumpsys battery')) return ok('Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 2\n  level: 73\n  temperature: 312\n');
    if (joined.includes('dumpsys power')) return ok('POWER MANAGER (dumpsys power)\n  mWakefulness=Awake\n');
    if (joined.includes('dumpsys window')) return ok('  mAwake=true\n  mDreamingLockscreen=false\n');
    if (argv[1] === 'df') return ok('Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-9 117000000 90000000 26000000 78% /data\n');
    if (argv[1] === 'date') return ok('1791400000\n');
    if (argv[1] === 'svc') return ok('');
    return ok('');
  };
  const deps = { run, ask: async () => answer, sleep: async () => {}, restore: { get: async () => stored, set: async (value: string) => { stored = value; } } };
  return { deps, calls, state, stored: () => stored };
}

describe('device state', () => {
  test('reads battery, screen, rotation, radios and storage in one status', async () => {
    const w = world({ 'system/accelerometer_rotation': '1', 'system/user_rotation': '0', 'global/stay_on_while_plugged_in': '0', 'global/wifi_on': '1', 'global/mobile_data': '0' });
    const status = await readDeviceStatus('device-1', w.deps.run);
    expect(status.battery).toMatchObject({ level: 73, temperatureC: 31.2, pluggedUsb: true, pluggedAc: false });
    expect(status.screen).toMatchObject({ awake: true, locked: false, autoRotate: true, userRotation: 'portrait', stayOnWhilePluggedIn: false });
    expect(status.radios).toEqual({ wifi: true, mobileData: false });
    expect(status.storage.dataFreeKb).toBe(26000000);
    expect(status.deviceEpoch).toBe(1791400000);
  });

  test('set_screen remembers the initial values, applies, and restores them at session end', async () => {
    const w = world({ 'system/accelerometer_rotation': '1', 'system/user_rotation': '0', 'global/stay_on_while_plugged_in': '0' });
    const result = await runDeviceStateTool('adb_set_screen', { rotation: 'landscape', stayAwake: true }, 'device-1', w.deps);
    expect(result.ok).toBe(true);
    // Rotation goes through the window manager, never through settings put (no WRITE_SETTINGS for the shell).
    expect(result.applied).toEqual(['shell svc power stayon usb', 'shell cmd window user-rotation lock 1']);
    expect(w.calls.some((argv) => argv[1] === 'settings' && argv[2] === 'put')).toBe(false);
    expect(JSON.parse(w.stored())).toEqual({ 'device-1': { stayOn: '0', accelerometerRotation: '1', userRotation: '0' } });
    const restored = await restoreAllDeviceState(w.deps.run, w.deps.restore);
    // Back to auto rotation AND the remembered user_rotation: lock the old value first, then free.
    expect(restored).toEqual(['device-1: shell svc power stayon false', 'device-1: shell cmd window user-rotation lock 0', 'device-1: shell cmd window user-rotation free']);
    expect(w.stored()).toBe('{}');
  });

  test('a declined confirmation changes nothing and remembers nothing', async () => {
    const w = world({ 'global/wifi_on': '1' }, 'Cancel');
    const result = await runDeviceStateTool('adb_set_connectivity', { wifi: false }, 'device-1', w.deps);
    expect(result.ok).toBe(false);
    expect(w.calls.some((argv) => argv[1] === 'svc')).toBe(false);
    expect(w.stored()).toBe('');
  });

  test('restore=true puts the radios back right away', async () => {
    const w = world({ 'global/wifi_on': '1', 'global/mobile_data': '1' });
    await runDeviceStateTool('adb_set_connectivity', { wifi: false, data: false }, 'device-1', w.deps);
    const restored = await runDeviceStateTool('adb_set_connectivity', { restore: true }, 'device-1', w.deps);
    expect(restored.ok).toBe(true);
    expect(w.calls.filter((argv) => argv[1] === 'svc').map((argv) => argv.join(' '))).toEqual(['shell svc wifi disable', 'shell svc data disable', 'shell svc wifi enable', 'shell svc data enable']);
    expect(w.stored()).toBe('{}');
  });

  test('wait_device returns when the serial is authorized again and times out otherwise', async () => {
    let polls = 0;
    let clock = 1_000_000;
    const deps = { run: async () => ok(''), ask: async () => '', now: () => clock, sleep: async (ms: number) => { clock += ms; }, listDevices: async () => { polls++; return polls >= 3 ? [{ serial: 'device-1', state: 'device', details: 'usb:1' }] : [{ serial: 'device-1', state: 'offline', details: '' }]; } };
    const back = await runDeviceStateTool('adb_wait_device', { timeoutMs: 10_000, intervalMs: 1000 }, 'device-1', deps);
    expect(back.ok).toBe(true);
    expect(back.elapsedMs).toBe(2000);
    expect(back.totalElapsedMs).toBe(2000);
    const gone = await runDeviceStateTool('adb_wait_device', { timeoutMs: 2000, intervalMs: 1000 }, 'device-9', deps);
    expect(gone.ok).toBe(false);
    expect(gone.timedOut).toBe(true);
    expect(gone.lastState).toBe('absent');
  });
});
