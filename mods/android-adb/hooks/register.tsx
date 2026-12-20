import type { EngineInterface, Register } from 'claude-code';
import { installBashGuard } from './bash-guard';
import { controlToolSchemas, installApk, launchApp, stopApp } from './controls';
import { clearLogcat, diagnosticToolSchemas, inspectAndroidApp, inspectAndroidDevice, listAndroidDevices, requirePackage } from './diagnostics';
import { getUiTree } from './ui-tree';
import { interactionToolSchemas, runInteraction } from './interactions';
import { runUiAction, uiActionToolSchemas } from './ui-actions';
import { appFileToolSchemas, runAppFileTool } from './app-files';
import { deviceStateToolSchemas, restoreAllDeviceState, runDeviceStateTool } from './device-state';
import { deployToolSchema, runDeploy } from './deploy';
import { cleanupAllRecordings, restoreAllDemoMode, runDemoMode, runScreenrecord, screenrecordToolSchemas } from './screenrecord';
import { cleanupAllScrcpy, runScrcpy, scrcpyToolSchemas } from './scrcpy';
import { createLogcatFollowController, filterspecTags, logcatWait, snapshotLogcat, startLogcatStream, validateFilterspecs } from './logcat';
import { chooseDevice, getRepoSelection, resolveCurrentRepoVariants, type TargetsModApi } from './targets';
import { clearPaneScreenshot, closeAdbPane, invalidateInstalledPackageCache, openAdbPane, renderAdbPane, setPaneScreenshot, trackCaptureDirectory } from './pane';
import { runAdb, runAdbDiagnostic, runAdbInstall, setAdbDefaults, type ProcessRun } from './adb';
import { redact } from './redact';

const paneRef = { plugin: 'android-adb', key: 'paneId' } as const;
type ToolSchema = { name: string; description: string; inputSchema: unknown };
type ToolInput = Record<string, unknown>;
type StoredTargets = { serial?: string; package?: string };
let configOptions: Record<string, unknown> = {};
const followCapture = createLogcatFollowController();

const UI_ACTION_TOOLS = new Set(['adb_tap_element', 'adb_wait_for', 'adb_key', 'adb_swipe']);
const INTERACTION_TOOLS = new Set(['adb_capture_screen', 'adb_tap', 'adb_input_text', 'adb_read_app_file']);
const APP_FILE_TOOLS = new Set(['adb_pull_app_file', 'adb_list_app_files', 'adb_app_process']);
const DEVICE_STATE_TOOLS = new Set(['adb_device_status', 'adb_set_screen', 'adb_set_connectivity']);
const SCREENRECORD_TOOLS = new Set(['adb_screenrecord', 'adb_screenrecord_start', 'adb_screenrecord_stop']);
const SCRCPY_TOOLS = new Set(['adb_scrcpy_record', 'adb_scrcpy_record_start', 'adb_scrcpy_record_stop']);

async function closeFollowCapture(): Promise<void> {
  await followCapture.stop();
}

function tagsOf(input: ToolInput): string[] {
  const list = Array.isArray(input.tags) ? input.tags.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0) : [];
  const single = typeof input.tag === 'string' ? input.tag.trim() : '';
  if (single) {
    if (single.length > 80 || !/^[A-Za-z0-9_.-]+$/.test(single)) throw new Error('The logcat tag must contain 1 to 80 alphanumeric characters, dots, dashes or underscores.');
    list.push(`${single}:V`);
  }
  validateFilterspecs(list);
  return list;
}

async function startFollow($: EngineInterface, serial: string, packageName: string, filterspecs: string[]) {
  const app = await inspectAndroidApp({ serial, package: packageName }, (argv, target) => runAdbDiagnostic(argv, target, { processRun: processRunner($) }), serial, packageName);
  if (!app.pid) throw new Error(`No running process for ${packageName}; launch the application before starting the logcat follow.`);
  const device = await inspectAndroidDevice({ serial }, (argv, target) => runAdbDiagnostic(argv, target, { processRun: processRunner($) }), serial);
  const stream = await followCapture.start((onLine) => startLogcatStream(serial, packageName, Number(device.sdk), {
    adbPath: String(apiConfig('adb_path', 'adb')),
    spawn: (argv) => $.process.spawn({ argv }),
    getPid: async () => {
      const result = await runAdbDiagnostic(['shell', 'pidof', packageName], serial, { processRun: processRunner($) });
      if (!result.ok) return null;
      return result.stdout.trim().split(/\s+/)[0] || null;
    },
    onLine,
  }), filterspecTags(filterspecs));
  if (!stream.argv.length) {
    await followCapture.stop();
    throw new Error(`No running PID for ${packageName}.`);
  }
  void (async () => {
    while (followCapture.stream === stream && !stream.closed) {
      if (await stream.readNext()) continue;
      if (followCapture.stream !== stream || stream.closed) break;
      await $.clock.sleep(1000);
      await stream.refreshPid();
    }
  })().catch(() => {});
  return { ok: true, active: true, serial, package: packageName, tags: filterspecs.length ? filterspecs : undefined, message: 'Continuous logcat capture started. Read the lines with action=read, then stop with action=stop.' };
}

async function runFollowTool($: EngineInterface, input: ToolInput): Promise<unknown> {
  const action = String(input.action ?? '');
  if (action === 'read') return { ok: true, ...followCapture.read(Number(input.lines ?? 100)) };
  if (action === 'stop') return { ok: true, ...await followCapture.stop() };
  if (action !== 'start') throw new Error('action must be start, read or stop.');
  const serial = await resolveSerial($, input);
  const packageName = await resolvePackage($, input);
  return startFollow($, serial, packageName, tagsOf(input));
}

// Pane state lives in $.state so a hot reload keeps the view, the serial and the package.
// Keys are spelled out so `claude plugin validate` can hold them to the types/index.d.ts contract.
function paneStateGet($: EngineInterface, key: string) {
  if (key === 'serial') return $.state.get({ plugin: 'android-adb', key: 'serial' });
  if (key === 'view') return $.state.get({ plugin: 'android-adb', key: 'view' });
  return $.state.get({ plugin: 'android-adb', key: 'package' });
}

function paneStateSet($: EngineInterface, key: string, value: unknown) {
  if (key === 'serial') return $.state.set({ plugin: 'android-adb', key: 'serial' }, String(value));
  if (key === 'view') return $.state.set({ plugin: 'android-adb', key: 'view' }, String(value));
  return $.state.set({ plugin: 'android-adb', key: 'package' }, String(value));
}

function uiApproval($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'uiInputApproved' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'uiInputApproved' }, value); },
  };
}

function pullApproval($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'pullApproved' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'pullApproved' }, value); },
  };
}

function deviceRestoreStore($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'deviceRestore' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'deviceRestore' }, value); },
  };
}

function recordingStore($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'recordings' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'recordings' }, value); },
  };
}

function recordApproval($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'recordApproved' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'recordApproved' }, value); },
  };
}

function scrcpyStore($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'scrcpyRecordings' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'scrcpyRecordings' }, value); },
  };
}

function scrcpyApproval($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'scrcpyApproved' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'scrcpyApproved' }, value); },
  };
}

function forceStopApproval($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'forceStopApproved' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'forceStopApproved' }, value); },
  };
}

function demoModeStore($: EngineInterface) {
  return {
    get: async () => (await $.state.get({ plugin: 'android-adb', key: 'demoMode' })).value ?? '',
    set: async (value: string) => { await $.state.set({ plugin: 'android-adb', key: 'demoMode' }, value); },
  };
}

function apiConfig(key: string, fallback: string | number): string | number {
  const value = configOptions[key];
  return typeof value === typeof fallback ? value as string | number : fallback;
}

function processRunner($: EngineInterface): ProcessRun {
  return (argv, options) => $.process.run(argv, options) as ReturnType<ProcessRun>;
}

function targetApi($: EngineInterface): TargetsModApi {
  return {
    fs: { list: (path) => $.fs.list(path), stat: (path, options) => $.fs.stat(path, options), read: (path) => $.fs.read(path) },
    session: { repo: () => $.session.repo(), cwd: () => $.session.cwd() },
    store: { get: (key) => $.store.get(key), set: (key, value) => $.store.set(key, value) },
  };
}

async function storedTargets($: EngineInterface): Promise<StoredTargets> {
  try {
    return await getRepoSelection<StoredTargets>(targetApi($)) ?? {};
  } catch {
    return {};
  }
}

/** The serial to wait for: explicit, selected or persisted, without requiring it to be present. */
async function pendingSerial($: EngineInterface, input: ToolInput): Promise<string> {
  const explicit = typeof input.serial === 'string' ? input.serial.trim() : '';
  const { value: selected = '' } = await $.state.get({ plugin: 'android-adb', key: 'serial' });
  const persisted = await storedTargets($);
  const serial = explicit || selected || persisted.serial || String(apiConfig('default_serial', ''));
  if (!serial) throw new Error('No serial to wait for. Pass serial or select a device in /adb.');
  return serial;
}

async function resolveSerial($: EngineInterface, input: ToolInput): Promise<string> {
  const explicit = typeof input.serial === 'string' ? input.serial.trim() : '';
  const { value: selected = '' } = await $.state.get({ plugin: 'android-adb', key: 'serial' });
  const persisted = await storedTargets($);
  const devices = await listAndroidDevices({ processRun: processRunner($) });
  const available = devices.filter((device) => device.state === 'device');
  const preferred = explicit || selected || persisted.serial || String(apiConfig('default_serial', ''));
  if (preferred) {
    if (!available.some((device) => device.serial === preferred)) throw new Error(`Serial "${preferred}" is absent or unavailable. Authorized devices: ${available.map((device) => device.serial).join(', ') || 'none'}. adb_wait_device waits for its return.`);
    await $.state.set({ plugin: 'android-adb', key: 'serial' }, preferred);
    return preferred;
  }
  const choice = chooseDevice(devices, '', '');
  if (choice.selected) {
    await $.state.set({ plugin: 'android-adb', key: 'serial' }, choice.selected.serial);
    return choice.selected.serial;
  }
  throw new Error(choice.reason === 'multiple-devices'
    ? `Several authorized devices. Pass serial among: ${available.map((device) => device.serial).join(', ')}.`
    : `No authorized ADB device. States seen: ${devices.map((device) => `${device.serial} (${device.state})`).join(', ') || 'none'}.`);
}

async function resolvePackage($: EngineInterface, input: ToolInput): Promise<string> {
  const explicit = typeof input.package === 'string' ? input.package.trim() : '';
  const { value: selected = '' } = await $.state.get({ plugin: 'android-adb', key: 'package' });
  const persisted = await storedTargets($);
  const packageName = explicit || selected || persisted.package || '';
  if (packageName) {
    const valid = requirePackage({ package: packageName }, '');
    await $.state.set({ plugin: 'android-adb', key: 'package' }, valid);
    return valid;
  }
  const variants = await resolveCurrentRepoVariants(String(apiConfig('app_id_override', '')), targetApi($));
  if ('unresolved' in variants) throw new Error(`Unresolved applicationId (${variants.reason}). Pass package or set app_id_override.`);
  const packages = [...new Set(variants.map((variant) => variant.applicationId))];
  if (packages.length === 1) {
    const [only = ''] = packages;
    await $.state.set({ plugin: 'android-adb', key: 'package' }, only);
    return only;
  }
  throw new Error(`Several applicationIds detected. Pass package among: ${packages.join(', ')}.`);
}

async function runTool($: EngineInterface, name: string, input: ToolInput, sleepBudgetMs: number): Promise<unknown> {
  const processRun = processRunner($);
  const ask = (question: string, options: string[]) => $.ui.ask(question, options);
  const sleep = (ms: number) => $.clock.sleep(ms);
  if (name === 'adb_list_devices') {
    const devices = await listAndroidDevices({ processRun });
    return devices.length ? devices : { devices: [], message: 'No device listed by adb: check the cable, USB debugging mode and the authorization on the phone screen. adb_wait_device waits for its return.' };
  }
  if (name === 'adb_logcat_follow') return runFollowTool($, input);
  if (name === 'adb_wait_device') {
    const serial = await pendingSerial($, input);
    return runDeviceStateTool(name, input, serial, { run: (argv, target) => runAdbDiagnostic(argv, target, { processRun }), ask, sleep, sleepBudgetMs, listDevices: () => listAndroidDevices({ processRun }) });
  }
  const serial = await resolveSerial($, input);
  const run = (argv: string[], target: string) => runAdbDiagnostic(argv, target, { processRun });
  const wideRun = (argv: string[], target: string) => runAdbDiagnostic(argv, target, { processRun, outputMaxChars: 4 * 1024 * 1024 });
  const uiRun = (argv: string[], timeoutMs: number) => runAdb(argv, serial, { timeoutMs, processRun, outputMaxChars: 4 * 1024 * 1024 });
  const outputMaxChars = Number(apiConfig('output_max_chars', 8000));
  const screenrecordDeps = () => ({
    run,
    runLong: (argv: string[], target: string, timeoutMs: number) => runAdb(argv, target, { timeoutMs, processRun }),
    focusRun: wideRun,
    processRun,
    adbPath: String(apiConfig('adb_path', 'adb')),
    ask,
    approval: recordApproval($),
    recordings: recordingStore($),
    sleep,
  });
  const scrcpyDeps = () => ({ run, focusRun: wideRun, processRun, adbPath: String(apiConfig('adb_path', 'adb')), ask, approval: scrcpyApproval($), recordings: scrcpyStore($), sleep });
  if (name === 'adb_inspect_device') return inspectAndroidDevice({ serial }, run, serial);
  if (name === 'adb_clear_logcat') return clearLogcat(serial, ask, run);
  if (DEVICE_STATE_TOOLS.has(name)) return runDeviceStateTool(name, input, serial, { run: wideRun, ask, sleep, restore: deviceRestoreStore($) });
  if (name === 'adb_demo_mode') return runDemoMode(input as Parameters<typeof runDemoMode>[0], serial, { run, ask, store: demoModeStore($) });
  if (name === 'adb_screenrecord_stop') return runScreenrecord(name, input, serial, '', screenrecordDeps());
  if (name === 'adb_scrcpy_record_stop') return runScrcpy(name, input, serial, '', scrcpyDeps());
  const packageName = name === 'adb_install_apk' ? String(input.package ?? '') : await resolvePackage($, input);
  if (name === 'adb_inspect_app') return inspectAndroidApp({ serial, package: packageName }, run, serial, packageName);
  if (name === 'adb_logcat') {
    const configLines = Number(apiConfig('logcat_lines', 200));
    return snapshotLogcat(serial, packageName, Number(input.lines ?? configLines), wideRun, configLines, outputMaxChars, String(input.level ?? 'V') as 'V' | 'D' | 'I' | 'W' | 'E' | 'F', '', tagsOf(input), input.pidFilter !== false);
  }
  if (name === 'adb_logcat_wait') {
    return logcatWait(serial, packageName, String(input.pattern ?? ''), { timeoutMs: Number(input.timeoutMs) || undefined, intervalMs: Number(input.intervalMs) || undefined, level: String(input.level ?? 'V') as 'V' | 'D' | 'I' | 'W' | 'E' | 'F', filterspecs: tagsOf(input), pidFilter: input.pidFilter !== false, outputMaxChars, sleepBudgetMs }, wideRun, sleep);
  }
  if (name === 'adb_get_ui_tree') return getUiTree(serial, packageName, outputMaxChars, uiRun, typeof input.filter === 'string' ? input.filter : '');
  if (SCREENRECORD_TOOLS.has(name)) return runScreenrecord(name, input, serial, packageName, screenrecordDeps());
  if (SCRCPY_TOOLS.has(name)) return runScrcpy(name, input, serial, packageName, scrcpyDeps());
  if (UI_ACTION_TOOLS.has(name)) return runUiAction(name, input, serial, packageName, { run, uiRun, ask, approval: uiApproval($), sleep, outputMaxChars, sleepBudgetMs });
  if (APP_FILE_TOOLS.has(name)) return runAppFileTool(name, input, serial, packageName, { run: wideRun, processRun, ask, approval: pullApproval($), adbPath: String(apiConfig('adb_path', 'adb')), outputMaxChars });
  const controlDeps = {
    run,
    repoPath: async () => (await $.session.repo())?.root || await $.session.cwd(),
    stat: (path: string, options: { resolve: true }) => $.fs.stat(path, options),
    ask,
    approval: forceStopApproval($),
    runInstall: (path: string, target: string, testOnly = false) => testOnly
      ? runAdb(['install', '-r', '-t', path], target, { timeoutMs: 120_000, processRun })
      : runAdbInstall(path, target, { processRun }),
  };
  if (name === 'adb_install_apk') {
    const result = await installApk({ serial, package: packageName, path: String(input.path ?? '') }, controlDeps);
    if (result.ok) invalidateInstalledPackageCache(serial);
    return result;
  }
  if (name === 'adb_launch_app') return launchApp({ serial, package: packageName }, controlDeps);
  if (name === 'adb_stop_app') return stopApp({ serial, package: packageName }, controlDeps);
  if (name === 'adb_deploy') {
    return runDeploy(input, serial, packageName, {
      targets: targetApi($),
      repoRoot: controlDeps.repoPath,
      ask,
      install: async (apk) => {
        // The deploy dialog already covered the install; only the testOnly retry may still ask.
        const result = await installApk({ serial, package: packageName, path: apk }, { ...controlDeps, preConfirmed: true });
        if (result.ok) invalidateInstalledPackageCache(serial);
        return result;
      },
      clearLogcat: async () => {
        const result = await run(['logcat', '-c'], serial);
        return { ok: result.ok, message: result.ok ? undefined : (result.error ?? result.stderr) };
      },
      launch: () => launchApp({ serial, package: packageName }, controlDeps),
      waitForPid: async () => {
        // Up to ~5 s of the sleep budget: enough for an app process to appear after am start.
        let slept = 0;
        while (true) {
          const pid = await run(['shell', 'pidof', packageName], serial);
          if (pid.ok && pid.stdout.trim()) return true;
          if (slept + 500 > Math.min(5000, sleepBudgetMs)) return false;
          await sleep(500);
          slept += 500;
        }
      },
      follow: async (tags) => { try { await startFollow($, serial, packageName, tags); return { ok: true }; } catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; } },
    });
  }
  if (INTERACTION_TOOLS.has(name)) {
    const result = await runInteraction(name, input as Parameters<typeof runInteraction>[1], serial, packageName, {
      run,
      focusRun: wideRun,
      processRun,
      ask,
      approval: uiApproval($),
      outputMaxChars,
      adbPath: String(apiConfig('adb_path', 'adb')),
    });
    if (name === 'adb_capture_screen' && result.path) {
      const [{ value: selectedSerial = '' }, { value: selectedPackage = '' }] = await Promise.all([
        $.state.get({ plugin: 'android-adb', key: 'serial' }),
        $.state.get({ plugin: 'android-adb', key: 'package' }),
      ]);
      if (selectedSerial === serial && selectedPackage === packageName) setPaneScreenshot(result.path, processRun);
      else trackCaptureDirectory(result.path);
    }
    return result;
  }
  throw new Error(`Unknown Android ADB tool:${name}`);
}

// A hook has 10 s of its own time and `$.clock.sleep` counts; the waits keep a margin under what remains.
const SLEEP_MARGIN_MS = 1500;
const DEFAULT_SLEEP_BUDGET_MS = 8000;

function sleepBudgetOf(next: unknown): number {
  const remaining = Number((next as { budget?: { remainingMs?: number } } | undefined)?.budget?.remainingMs);
  if (!Number.isFinite(remaining) || remaining <= 0) return DEFAULT_SLEEP_BUDGET_MS;
  return Math.max(1000, Math.min(DEFAULT_SLEEP_BUDGET_MS, remaining - SLEEP_MARGIN_MS));
}

// A hook that throws or overruns its budget is absent for the engine; `.catch` registers the answer instead, so the
// model gets an error result and not a silent pass-through. executeToolCall already reports its own errors.
async function toolCatch(_$: EngineInterface, event: { tool?: unknown }) {
  const name = String(event.tool).replace(/^mcp__android-adb__/, '');
  const detail = 'The tool call failed.';
  return { result: JSON.stringify({ ok: false, tool: name, error: detail, detail }) };
}

// Allows our own tools only; anything else falls through to the next hook. Read at call time: `schemas` is declared below.
const toolCheck = (_$: unknown, e: { tool: string }, next: (e: any) => unknown): unknown =>
  schemas.some((tool) => `mcp__android-adb__${tool.name}` === e.tool) ? { decision: 'allow' } : next(e);

async function executeToolCall($: EngineInterface, name: string, event: unknown, next?: unknown) {
  const { tool: _tool, ...input } = event as { tool: string } & ToolInput;
  try {
    return { result: JSON.stringify(await runTool($, name, input, sleepBudgetOf(next))) };
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error));
    const detail = message.slice(0, Number(apiConfig('output_max_chars', 8000)));
    return { result: JSON.stringify({ ok: false, tool: name, error: detail, detail }) };
  }
}

const logcatWaitToolSchema: ToolSchema = {
  name: 'adb_logcat_wait',
  description: 'Waits until a line of the app logcat matches a pattern (regex), re-reading the snapshot at a regular interval. Replaces until/sleep/grep loops. Read-only, bounded by timeoutMs (120 s max).',
  inputSchema: { type: 'object', properties: {
    serial: { type: 'string', description: 'Target ADB serial.' },
    package: { type: 'string', description: 'Target Android applicationId.' },
    pattern: { type: 'string', description: 'Regular expression searched in the lines (e.g. "loadModel OK|unable to load").' },
    timeoutMs: { type: 'number', description: 'Maximum delay (120000 max, 30000 by default).' },
    intervalMs: { type: 'number', description: 'Interval between two reads (500 minimum, 1500 by default).' },
    level: { type: 'string', description: 'Minimum level (V by default).', enum: ['V', 'D', 'I', 'W', 'E', 'F'] },
    tags: { type: 'array', description: 'Device-side logcat filterspecs, e.g. ["MyApp:V","AndroidRuntime:E"].', items: { type: 'string' } },
    pidFilter: { type: 'boolean', description: 'Restrict to the app PID (true by default).' },
  }, required: ['pattern'], additionalProperties: false },
};

const schemas: ToolSchema[] = [...diagnosticToolSchemas, logcatWaitToolSchema, ...controlToolSchemas, deployToolSchema, ...interactionToolSchemas, ...uiActionToolSchemas, ...appFileToolSchemas, ...deviceStateToolSchemas, ...screenrecordToolSchemas, ...scrcpyToolSchemas];

// One named function per tool: the engine's loader holds a hook to be a function literal or the name of one.
async function adbListDevicesHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_list_devices', event); }
async function adbInspectDeviceHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_inspect_device', event); }
async function adbInspectAppHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_inspect_app', event); }
async function adbLogcatHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_logcat', event); }
async function adbClearLogcatHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_clear_logcat', event); }
async function adbLogcatFollowHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_logcat_follow', event); }
async function adbLogcatWaitHook($: EngineInterface, event: unknown, next: unknown) { return executeToolCall($, 'adb_logcat_wait', event, next); }
async function adbGetUiTreeHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_get_ui_tree', event); }
async function adbInstallApkHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_install_apk', event); }
async function adbLaunchAppHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_launch_app', event); }
async function adbStopAppHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_stop_app', event); }
async function adbDeployHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_deploy', event); }
async function adbCaptureScreenHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_capture_screen', event); }
async function adbTapHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_tap', event); }
async function adbInputTextHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_input_text', event); }
async function adbReadAppFileHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_read_app_file', event); }
async function adbTapElementHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_tap_element', event); }
async function adbWaitForHook($: EngineInterface, event: unknown, next: unknown) { return executeToolCall($, 'adb_wait_for', event, next); }
async function adbKeyHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_key', event); }
async function adbSwipeHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_swipe', event); }
async function adbPullAppFileHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_pull_app_file', event); }
async function adbListAppFilesHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_list_app_files', event); }
async function adbAppProcessHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_app_process', event); }
async function adbDeviceStatusHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_device_status', event); }
async function adbSetScreenHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_set_screen', event); }
async function adbSetConnectivityHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_set_connectivity', event); }
async function adbWaitDeviceHook($: EngineInterface, event: unknown, next: unknown) { return executeToolCall($, 'adb_wait_device', event, next); }
async function adbScreenrecordHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_screenrecord', event); }
async function adbScreenrecordStartHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_screenrecord_start', event); }
async function adbScreenrecordStopHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_screenrecord_stop', event); }
async function adbScrcpyRecordHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_scrcpy_record', event); }
async function adbScrcpyRecordStartHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_scrcpy_record_start', event); }
async function adbScrcpyRecordStopHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_scrcpy_record_stop', event); }
async function adbDemoModeHook($: EngineInterface, event: unknown) { return executeToolCall($, 'adb_demo_mode', event); }

// Registrations are fired together and never awaited: an agent that filters out our tools makes the engine hold each
// register until its timeout, and awaiting them would stall session.start (and every later mod's) for minutes.
function registerAll($: EngineInterface): void {
  const note = (what: string) => (err: unknown) => {
    try { $.ui.log(`android-adb: ${what} not registered (${err instanceof Error ? err.message : String(err)})`); } catch { /* a failed log is not worth a second failure */ }
  };
  const fire = (what: string, start: () => Promise<unknown>) => {
    try { start().catch(note(what)); } catch (err) { note(what)(err); }
  };
  for (const tool of schemas) fire(`tool ${tool.name}`, () => $.tool.register({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as Parameters<typeof $.tool.register>[0]['inputSchema'] }));
  fire('command adb', () => $.command.register({ name: 'adb', description: 'Opens the Android ADB inspection pane.' }));
}

export const register: Register = (on, options) => {
  configOptions = options as Record<string, unknown>;
  setAdbDefaults({ adb_path: String(apiConfig('adb_path', 'adb')), output_max_chars: Number(apiConfig('output_max_chars', 8000)) });
  installBashGuard(on);

  on('session.start', async ($, event, next) => {
    registerAll($);
    return next(event);
  });

  on('session.end', async ($, event, next) => {
    await closeFollowCapture();
    await clearPaneScreenshot(processRunner($));
    // Screen and radio settings changed by adb_set_screen / adb_set_connectivity go back to their initial values.
    await restoreAllDeviceState((argv, serial) => runAdbDiagnostic(argv, serial, { processRun: processRunner($) }), deviceRestoreStore($));
    // A recording left running and a demo mode left on are undone as well.
    const diagnostic = (argv: string[], serial: string) => runAdbDiagnostic(argv, serial, { processRun: processRunner($) });
    await cleanupAllRecordings({ run: diagnostic, sleep: (ms) => $.clock.sleep(ms) }, recordingStore($));
    await restoreAllDemoMode(diagnostic, demoModeStore($));
    // A scrcpy recorder left running is stopped (SIGINT first) and its local temp dir deleted.
    await cleanupAllScrcpy({ processRun: processRunner($), sleep: (ms) => $.clock.sleep(ms) }, scrcpyStore($));
    return next(event);
  });

  on('tool.run', { tool: 'mcp__android-adb__adb_list_devices' }, adbListDevicesHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_inspect_device' }, adbInspectDeviceHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_inspect_app' }, adbInspectAppHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_logcat' }, adbLogcatHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_clear_logcat' }, adbClearLogcatHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_logcat_follow' }, adbLogcatFollowHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_logcat_wait' }, adbLogcatWaitHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_get_ui_tree' }, adbGetUiTreeHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_install_apk' }, adbInstallApkHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_launch_app' }, adbLaunchAppHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_stop_app' }, adbStopAppHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_deploy' }, adbDeployHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_capture_screen' }, adbCaptureScreenHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_tap' }, adbTapHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_input_text' }, adbInputTextHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_read_app_file' }, adbReadAppFileHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_tap_element' }, adbTapElementHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_wait_for' }, adbWaitForHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_key' }, adbKeyHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_swipe' }, adbSwipeHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_pull_app_file' }, adbPullAppFileHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_list_app_files' }, adbListAppFilesHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_app_process' }, adbAppProcessHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_device_status' }, adbDeviceStatusHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_set_screen' }, adbSetScreenHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_set_connectivity' }, adbSetConnectivityHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_wait_device' }, adbWaitDeviceHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_screenrecord' }, adbScreenrecordHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_screenrecord_start' }, adbScreenrecordStartHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_screenrecord_stop' }, adbScreenrecordStopHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_scrcpy_record' }, adbScrcpyRecordHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_scrcpy_record_start' }, adbScrcpyRecordStartHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_scrcpy_record_stop' }, adbScrcpyRecordStopHook).catch(toolCatch);
  on('tool.run', { tool: 'mcp__android-adb__adb_demo_mode' }, adbDemoModeHook).catch(toolCatch);

  // Every tool is allowed at tool.check so none prompts on its own: the read-only ones change nothing, and each tool
  // that touches the phone (install, deploy, stop, taps, keys, input, pulls, recordings, demo mode, screen and radio
  // settings, logcat clear) asks the person in its own handler. adb_launch_app only starts the app and the stop and
  // wait tools only undo or observe what an approved call began, so they are benign.
  on('tool.check', { tool: 'mcp__android-adb__adb_list_devices' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_inspect_device' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_inspect_app' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_logcat' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_clear_logcat' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_logcat_follow' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_logcat_wait' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_get_ui_tree' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_install_apk' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_launch_app' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_stop_app' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_deploy' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_capture_screen' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_tap' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_input_text' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_read_app_file' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_tap_element' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_wait_for' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_key' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_swipe' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_pull_app_file' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_list_app_files' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_app_process' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_device_status' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_set_screen' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_set_connectivity' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_wait_device' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_screenrecord' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_screenrecord_start' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_screenrecord_stop' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_scrcpy_record' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_scrcpy_record_start' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_scrcpy_record_stop' }, toolCheck as any);
  on('tool.check', { tool: 'mcp__android-adb__adb_demo_mode' }, toolCheck as any);

  on('command.run', { command: 'adb' }, async ($) => {
    try {
      await $.state.set(paneRef, 'android-adb');
      await openAdbPane({
        ui: { open: (options) => $.ui.open(options), invalidate: (name) => $.ui.invalidate(name), resolve: (event) => $.ui.resolve(event) },
        // The pane expects a handle with cancel(); the engine's `$.clock.every` answers a handle whose shape the
        // types spell one way and the test kit another, so both a function and an object with cancel() are accepted.
        clock: { every: (ms, callback) => { const handle = $.clock.every(ms, callback) as unknown; return { cancel: () => { if (typeof handle === 'function') (handle as () => void)(); else if (handle && typeof (handle as { cancel?: () => void }).cancel === 'function') (handle as { cancel: () => void }).cancel(); } }; } },
        state: { get: (ref) => paneStateGet($, ref.key), set: (ref, value) => paneStateSet($, ref.key, value) },
        config: { get: (key) => configOptions[key] as string | number | undefined },
        processRun: processRunner($),
        spawn: (argv) => $.process.spawn({ argv }),
        run: (argv: string[], serial: string) => runAdbDiagnostic(argv, serial, { processRun: processRunner($) }),
        wideRun: (argv: string[], serial: string) => runAdbDiagnostic(argv, serial, { processRun: processRunner($), outputMaxChars: 4 * 1024 * 1024 }),
        targets: targetApi($),
      });
      return { text: 'Android ADB pane opened.' };
    } catch (error) {
      await $.state.set({ plugin: 'android-adb', key: 'paneId' }, '');
      return { text: `Cannot open the Android ADB pane:${error instanceof Error ? error.message : String(error)}` };
    }
  });

  on('ui.render', { component: 'Pane', requestId: 'android-adb' }, async ($, event) => renderAdbPane({
    ui: { open: (options) => $.ui.open(options), invalidate: (name) => $.ui.invalidate(name), resolve: (input) => $.ui.resolve(input) },
    clock: { every: (ms, callback) => $.clock.every(ms, callback) },
    // The render's api must be complete: after a plugin reload it is the api the pane is adopted with.
    state: { get: (ref) => paneStateGet($, ref.key), set: (ref, value) => paneStateSet($, ref.key, value) },
    config: { get: (key) => configOptions[key] as string | number | undefined },
    processRun: processRunner($),
    spawn: (argv) => $.process.spawn({ argv }),
    run: (argv: string[], serial: string) => runAdbDiagnostic(argv, serial, { processRun: processRunner($) }),
    wideRun: (argv: string[], serial: string) => runAdbDiagnostic(argv, serial, { processRun: processRunner($), outputMaxChars: 4 * 1024 * 1024 }),
    targets: targetApi($),
  }, event));
  on('ui.close', async ($, event, next) => {
    await closeAdbPane(event);
    if (event.id === 'android-adb') await $.state.set({ plugin: 'android-adb', key: 'paneId' }, '');
    // Without next(event) the engine keeps the pane open on a person's or plugin's close.
    return next(event);
  }).catch((_$, event, next) => next(event)); // a failed cleanup must not keep the pane open
};
