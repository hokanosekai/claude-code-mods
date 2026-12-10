// Device state: one read-only status call (battery, screen, rotation, radios, storage), two
// mutating calls (screen: stay-awake and rotation; connectivity: wifi and mobile data) that
// remember the initial values and restore them at session end, and a bounded wait for the
// selected device to come back after a replug.
//
// Seen on some OEM builds (Android 13): the shell has neither WRITE_SETTINGS nor
// WRITE_SECURE_SETTINGS, so `settings put` fails for both namespaces; `cmd window user-rotation
// lock N | free` works; `svc power stayon` hangs when the value is already set.

import { redact } from './redact';
import type { DiagnosticRun } from './diagnostics';
import type { Ask } from './approval';
import { parseAdbDevices, type AndroidDevice } from './targets';
import { beginWait, endWait, totalElapsed, waitFields, waitKey } from './waits';

const serialProp = { serial: { type: 'string', description: 'Target ADB serial.' } } as const;

export const deviceStateToolSchemas = [
  {
    name: 'adb_device_status',
    description: 'Device state in one call: battery (level, temperature, plugged), screen (on, locked, set and effective rotation), wifi and mobile data, free space of /data, time. Read-only.',
    inputSchema: { type: 'object', properties: { ...serialProp }, additionalProperties: false },
  },
  {
    name: 'adb_set_screen',
    description: 'Call only after an explicit user request. Keeps the screen on over USB (stayAwake) or sets the rotation (auto, portrait, landscape) through cmd window user-rotation. Initial values are remembered and restored at the end of the session, or right away with restore=true. Asks for confirmation.',
    inputSchema: { type: 'object', properties: { ...serialProp, stayAwake: { type: 'boolean', description: 'Keep the screen on while the device is plugged in over USB.' }, rotation: { type: 'string', description: 'Forced orientation.', enum: ['auto', 'portrait', 'landscape'] }, restore: { type: 'boolean', description: 'Restore the initial values of this device now.' } }, additionalProperties: false },
  },
  {
    name: 'adb_set_connectivity',
    description: 'Call only after an explicit user request. Turns wifi and mobile data on or off (offline tests). Initial values are restored at the end of the session, or right away with restore=true. Asks for confirmation.',
    inputSchema: { type: 'object', properties: { ...serialProp, wifi: { type: 'boolean', description: 'Wifi on or off.' }, data: { type: 'boolean', description: 'Mobile data on or off.' }, restore: { type: 'boolean', description: 'Restore the initial values of this device now.' } }, additionalProperties: false },
  },
  {
    name: 'adb_wait_device',
    description: 'Waits until the selected device (or the given serial) is authorized by adb again, after an unplug for example. Read-only. One call waits 8 s at most: if the result carries pending=true, call the tool again; timeoutMs bounds the declared total (120 s max).',
    inputSchema: { type: 'object', properties: { ...serialProp, timeoutMs: { type: 'number', description: 'Maximum delay (120000 max, 60000 by default).' }, intervalMs: { type: 'number', description: 'Interval between two reads (1000 minimum, 2000 by default).' } }, additionalProperties: false },
  },
] as const;

export type DeviceRestore = {
  stayOn?: string;
  accelerometerRotation?: string;
  userRotation?: string;
  wifiOn?: string;
  mobileData?: string;
};
export type RestoreStore = { get(): Promise<string>; set(value: string): Promise<void> };
export type DeviceStateDeps = {
  run: DiagnosticRun;
  ask: Ask;
  restore?: RestoreStore;
  sleep: (ms: number) => Promise<void>;
  listDevices?: () => Promise<AndroidDevice[]>;
  /** Milliseconds of sleep this call may still spend (a hook has 10 s of own time, sleeps count). */
  sleepBudgetMs?: number;
  /** Milliseconds since the epoch, for the wait ledger (Date.now() by default). */
  now?: () => number;
};
type Args = Record<string, unknown>;
type Result = { tool: string; ok: boolean; message: string; serial: string; [key: string]: unknown };

const BATTERY_STATUS: Record<string, string> = { '1': 'unknown', '2': 'charging', '3': 'discharging', '4': 'not-charging', '5': 'full' };
const ROTATIONS = ['portrait', 'landscape', 'portrait-inverted', 'landscape-inverted'];

async function setting(run: DiagnosticRun, serial: string, namespace: string, key: string): Promise<string | null> {
  const result = await run(['shell', 'settings', 'get', namespace, key], serial);
  if (!result.ok) return null;
  const value = result.stdout.trim();
  return value === 'null' ? null : value;
}

async function readRestore(store: RestoreStore | undefined): Promise<Record<string, DeviceRestore>> {
  if (!store) return {};
  try { return JSON.parse((await store.get()) || '{}') as Record<string, DeviceRestore>; } catch { return {}; }
}

async function writeRestore(store: RestoreStore | undefined, value: Record<string, DeviceRestore>): Promise<void> {
  if (!store) return;
  try { await store.set(JSON.stringify(value)); } catch { /* restore map not persisted */ }
}

/**
 * Rotation through the window manager shell command: the only route without WRITE_SETTINGS.
 * `free` alone leaves `user_rotation` at its last locked value, so a restore to auto first locks the
 * remembered orientation, then frees: both settings come back as they were.
 */
export function rotationCommands(accelerometerRotation: string, userRotation?: string): string[][] {
  const locked = userRotation !== undefined && /^[0-3]$/.test(userRotation) ? userRotation : undefined;
  if (accelerometerRotation !== '0') {
    return locked !== undefined
      ? [['shell', 'cmd', 'window', 'user-rotation', 'lock', locked], ['shell', 'cmd', 'window', 'user-rotation', 'free']]
      : [['shell', 'cmd', 'window', 'user-rotation', 'free']];
  }
  return [['shell', 'cmd', 'window', 'user-rotation', 'lock', locked ?? '0']];
}

function stayOnCommand(on: boolean): string[] {
  return ['shell', 'svc', 'power', 'stayon', on ? 'usb' : 'false'];
}

function shortError(result: { stderr: string; error?: string; stdout?: string; exitCode?: number | null }): { message: string; detail: string } {
  const raw = redact(result.stderr || result.error || result.stdout || '').trim();
  const first = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !/^\s*at /.test(line)) ?? `exit code ${String(result.exitCode ?? 'unknown')}`;
  const message = result.exitCode === 137 ? 'command killed (timed out)' : /WRITE_SETTINGS|WRITE_SECURE_SETTINGS/.test(raw) ? 'the adb shell lacks the permission to write this setting on this device' : first.slice(0, 160);
  return { message, detail: raw.slice(0, 1500) };
}

export async function readDeviceStatus(serial: string, run: DiagnosticRun) {
  const [battery, power, window, accel, userRotation, stayOn, wifiOn, mobileData, df, date] = await Promise.all([
    run(['shell', 'dumpsys', 'battery'], serial),
    run(['shell', 'dumpsys', 'power'], serial),
    run(['shell', 'dumpsys', 'window'], serial),
    setting(run, serial, 'system', 'accelerometer_rotation'),
    setting(run, serial, 'system', 'user_rotation'),
    setting(run, serial, 'global', 'stay_on_while_plugged_in'),
    setting(run, serial, 'global', 'wifi_on'),
    setting(run, serial, 'global', 'mobile_data'),
    run(['shell', 'df', '-k', '/data'], serial),
    run(['shell', 'date', '+%s'], serial),
  ]);
  const grab = (source: string, key: string) => source.match(new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm'))?.[1]?.trim() ?? null;
  const batteryText = battery.ok ? battery.stdout : '';
  const temperature = grab(batteryText, 'temperature');
  const statusCode = grab(batteryText, 'status');
  const windowText = window.ok ? window.stdout : '';
  const rotationDegrees = windowText.match(/mRotation=ROTATION_(\d+)/)?.[1];
  const displayRotation = rotationDegrees !== undefined ? String(Number(rotationDegrees) / 90) : windowText.match(/mCurrentRotation=(\d)/)?.[1] ?? null;
  const dfFields = df.ok ? (df.stdout.trim().split(/\r?\n/).at(-1) ?? '').split(/\s+/) : [];
  const freeKb = dfFields.length >= 4 ? Number(dfFields[3]) : NaN;
  return {
    battery: {
      level: grab(batteryText, 'level') ? Number(grab(batteryText, 'level')) : null,
      temperatureC: temperature ? Number(temperature) / 10 : null,
      status: statusCode ? BATTERY_STATUS[statusCode] ?? statusCode : null,
      pluggedUsb: grab(batteryText, 'USB powered') === 'true',
      pluggedAc: grab(batteryText, 'AC powered') === 'true',
    },
    screen: {
      awake: power.ok ? /mWakefulness=Awake/.test(power.stdout) || /mAwake=true/.test(windowText) : null,
      locked: /mDreamingLockscreen=true|mKeyguardShowing=true|isStatusBarKeyguard=true/i.test(windowText),
      autoRotate: accel === null ? null : accel === '1',
      /** The orientation the person locked (meaningful when autoRotate is false). */
      userRotation: userRotation === null ? null : ROTATIONS[Number(userRotation)] ?? userRotation,
      /** What the display shows right now, whatever the setting. */
      displayRotation: displayRotation === null ? null : ROTATIONS[Number(displayRotation)] ?? displayRotation,
      stayOnWhilePluggedIn: stayOn === null ? null : stayOn !== '0',
    },
    radios: { wifi: wifiOn === null ? null : wifiOn === '1', mobileData: mobileData === null ? null : mobileData === '1' },
    storage: { dataFreeKb: Number.isFinite(freeKb) ? freeKb : null },
    deviceEpoch: date.ok ? Number(date.stdout.trim()) || null : null,
  };
}

export async function runDeviceStateTool(name: string, args: Args, serial: string, deps: DeviceStateDeps): Promise<Result> {
  const failure = (message: string, extra: Record<string, unknown> = {}): Result => ({ tool: name, ok: false, serial, message, ...extra });

  if (name === 'adb_device_status') {
    const status = await readDeviceStatus(serial, deps.run);
    return { tool: name, ok: true, serial, message: 'State read.', ...status };
  }

  if (name === 'adb_set_screen' || name === 'adb_set_connectivity') {
    const restoreMap = await readRestore(deps.restore);
    const saved = restoreMap[serial] ?? {};
    const commands: string[][] = [];
    const described: string[] = [];
    const skipped: string[] = [];
    if (args.restore === true) {
      if (name === 'adb_set_screen') {
        if (saved.stayOn !== undefined) commands.push(stayOnCommand(saved.stayOn !== '0'));
        if (saved.accelerometerRotation !== undefined) commands.push(...rotationCommands(saved.accelerometerRotation, saved.userRotation ?? '0'));
        delete saved.stayOn; delete saved.accelerometerRotation; delete saved.userRotation;
      } else {
        if (saved.wifiOn !== undefined) commands.push(['shell', 'svc', 'wifi', saved.wifiOn === '1' ? 'enable' : 'disable']);
        if (saved.mobileData !== undefined) commands.push(['shell', 'svc', 'data', saved.mobileData === '1' ? 'enable' : 'disable']);
        delete saved.wifiOn; delete saved.mobileData;
      }
      if (!commands.length) return { tool: name, ok: true, serial, message: 'Nothing to restore for this device.' };
      described.push('Restoring initial values');
    } else if (name === 'adb_set_screen') {
      if (typeof args.stayAwake === 'boolean') {
        const current = (await setting(deps.run, serial, 'global', 'stay_on_while_plugged_in')) ?? '0';
        const alreadyOn = current !== '0';
        if (alreadyOn === args.stayAwake) {
          skipped.push(`screen already ${args.stayAwake ? 'kept on' : 'free to turn off'} (stay_on_while_plugged_in=${current})`);
        } else {
          if (saved.stayOn === undefined) saved.stayOn = current;
          commands.push(stayOnCommand(args.stayAwake));
          described.push(`screen ${args.stayAwake ? 'kept on over USB' : 'allowed to turn off'}`);
        }
      }
      const rotation = typeof args.rotation === 'string' ? args.rotation : '';
      if (rotation) {
        if (!['auto', 'portrait', 'landscape'].includes(rotation)) return failure('rotation must be auto, portrait or landscape.');
        if (saved.accelerometerRotation === undefined) saved.accelerometerRotation = (await setting(deps.run, serial, 'system', 'accelerometer_rotation')) ?? '1';
        if (saved.userRotation === undefined) saved.userRotation = (await setting(deps.run, serial, 'system', 'user_rotation')) ?? '0';
        commands.push(...(rotation === 'auto' ? rotationCommands('1') : rotationCommands('0', rotation === 'portrait' ? '0' : '1')));
        described.push(`rotation ${rotation}`);
      }
      if (!commands.length) {
        if (skipped.length) return { tool: name, ok: true, serial, message: `Nothing to change: ${skipped.join(', ')}.`, skipped };
        return failure('Give stayAwake, rotation or restore=true.');
      }
    } else {
      if (typeof args.wifi === 'boolean') {
        if (saved.wifiOn === undefined) saved.wifiOn = (await setting(deps.run, serial, 'global', 'wifi_on')) ?? '1';
        commands.push(['shell', 'svc', 'wifi', args.wifi ? 'enable' : 'disable']);
        described.push(`wifi ${args.wifi ? 'on' : 'off'}`);
      }
      if (typeof args.data === 'boolean') {
        if (saved.mobileData === undefined) saved.mobileData = (await setting(deps.run, serial, 'global', 'mobile_data')) ?? '1';
        commands.push(['shell', 'svc', 'data', args.data ? 'enable' : 'disable']);
        described.push(`mobile data ${args.data ? 'on' : 'off'}`);
      }
      if (!commands.length) return failure('Give wifi, data or restore=true.');
    }
    const question = [`Commands:`, ...commands.map((argv) => `  adb -s ${serial} ${argv.join(' ')}`), `Target serial: ${serial}`, args.restore === true ? 'Confirm the restore?' : `Confirm (${described.join(', ')})? Initial values will be restored at the end of the session.`].join('\n');
    let answer = '';
    try { answer = await deps.ask(question, ['Yes, apply', 'Cancel']); } catch { return failure('Action cancelled or confirmation unavailable.'); }
    if (answer !== 'Yes, apply') return failure('Action cancelled.');
    const applied: string[] = [];
    for (const argv of commands) {
      const result = await deps.run(argv, serial);
      if (!result.ok) {
        const { message, detail } = shortError(result);
        if (applied.length && Object.keys(saved).length) { restoreMap[serial] = saved; await writeRestore(deps.restore, restoreMap); }
        return failure(`${argv.join(' ')} failed: ${message}.`, { detail, applied, willRestore: applied.length > 0 });
      }
      applied.push(argv.join(' '));
    }
    if (Object.keys(saved).length) restoreMap[serial] = saved; else delete restoreMap[serial];
    await writeRestore(deps.restore, restoreMap);
    return { tool: name, ok: true, serial, message: `${described.join(', ')}${skipped.length ? ` ; ${skipped.join(', ')}` : ''}.`, applied, ...(skipped.length ? { skipped } : {}), willRestore: Object.keys(saved).length > 0 };
  }

  if (name === 'adb_wait_device') {
    const timeoutMs = Math.min(120_000, Math.max(1000, Number(args.timeoutMs) || 60_000));
    const intervalMs = Math.min(10_000, Math.max(1000, Number(args.intervalMs) || 2000));
    const sleepBudget = Math.max(1000, deps.sleepBudgetMs ?? 8000);
    const now = deps.now ?? (() => Date.now());
    const ticket = beginWait(waitKey(['wait_device', serial]), now());
    const list = deps.listDevices ?? (async () => { const result = await deps.run(['devices', '-l'], ''); return result.ok ? parseAdbDevices(result.stdout) : []; });
    let elapsed = 0;
    let slept = 0;
    let lastState = 'absent';
    while (true) {
      let devices: AndroidDevice[] = [];
      try { devices = await list(); } catch { devices = []; }
      const device = devices.find((entry) => entry.serial === serial);
      lastState = device?.state ?? 'absent';
      if (device?.state === 'device') {
        endWait(ticket);
        return { tool: name, ok: true, serial, message: `Device ${serial} is back after ${totalElapsed(ticket, now())} ms.`, ...waitFields(ticket, now(), elapsed, false), found: true, details: device.details };
      }
      if (totalElapsed(ticket, now()) + intervalMs > timeoutMs) break;
      if (slept + intervalMs > sleepBudget) {
        return { tool: name, ok: true, serial, message: `Device ${serial} is still ${lastState} after ${totalElapsed(ticket, now())} ms in total. Call adb_wait_device again with the same arguments to continue.`, ...waitFields(ticket, now(), elapsed, true), found: false, lastState };
      }
      await deps.sleep(intervalMs);
      slept += intervalMs;
      elapsed += intervalMs;
    }
    endWait(ticket);
    return failure(`Device ${serial} is still ${lastState} after ${timeoutMs} ms.`, { timedOut: true, ...waitFields(ticket, now(), elapsed, false), lastState, found: false });
  }

  return failure(`Unknown tool: ${name}`);
}

/** Restores every remembered value, for session.end. Best effort, never throws. */
export async function restoreAllDeviceState(run: DiagnosticRun, store: RestoreStore | undefined): Promise<string[]> {
  const restoreMap = await readRestore(store);
  const done: string[] = [];
  for (const [serial, saved] of Object.entries(restoreMap)) {
    const commands: string[][] = [];
    if (saved.stayOn !== undefined) commands.push(stayOnCommand(saved.stayOn !== '0'));
    if (saved.accelerometerRotation !== undefined) commands.push(...rotationCommands(saved.accelerometerRotation, saved.userRotation ?? '0'));
    if (saved.wifiOn !== undefined) commands.push(['shell', 'svc', 'wifi', saved.wifiOn === '1' ? 'enable' : 'disable']);
    if (saved.mobileData !== undefined) commands.push(['shell', 'svc', 'data', saved.mobileData === '1' ? 'enable' : 'disable']);
    for (const argv of commands) {
      try { await run(argv, serial); done.push(`${serial}: ${argv.join(' ')}`); } catch { /* device gone */ }
    }
  }
  await writeRestore(store, {});
  return done;
}
