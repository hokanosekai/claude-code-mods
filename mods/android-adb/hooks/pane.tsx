import type { Elements, EngineInterface, RenderInput } from 'claude-code';
import { inspectAndroidApp, inspectAndroidDevice, listAndroidDevices } from './diagnostics';
import { startLogcatStream, type LogcatSpawn, type LogcatStream } from './logcat';
import { getRepoSelection, parseInstalledPackages, resolveCurrentRepoVariants, setRepoSelection, type AndroidDevice, type TargetsModApi } from './targets';
import { checkForeground, nodeCenter, parseUiTree, treeLabel, type UiTreeNode } from './ui-tree';
import type { ProcessRun, RunResult } from './adb';

export type PaneView = 'devices' | 'application' | 'logs';
export type PaneStream = Pick<LogcatStream, 'refreshPid' | 'close' | 'readNext' | 'closed'>;
export type PaneTimer = { cancel(): void };
export type PaneDependencies = {
  open(options: { id: string; title: string; focus?: true }): Promise<unknown>;
  render(): void;
  startTimer(ms: number, tick: () => Promise<void>): PaneTimer;
  startStream(): Promise<PaneStream | null>;
  consumeStream?(stream: PaneStream): void;
  refreshDevices?(): Promise<void>;
  onClose(handler: (event: { id: string; origin: unknown }) => Promise<void>): void;
  invalidate(): void;
  /** Called when the view changes and when the pane opens or closes, to start or stop the live capture. */
  onViewChange?(view: PaneView, open: boolean): void;
};

export function createPaneLifecycle(deps: PaneDependencies) {
  let paneOpen = false;
  let paneGeneration = 0;
  let view: PaneView = 'devices';
  let timer: PaneTimer | null = null;
  let stream: PaneStream | null = null;
  let streamGeneration = 0;
  let openingStream: { generation: number; promise: Promise<void> } | null = null;

  const ensureStream = async () => {
    if (stream) return;
    const generation = streamGeneration;
    if (openingStream?.generation === generation) return openingStream.promise;
    const pending = (async () => {
      const candidate = await deps.startStream();
      if (!candidate) return;
      if (!paneOpen || view !== 'logs' || generation !== streamGeneration) {
        void candidate.close().catch(() => {});
        return;
      }
      stream = candidate;
      deps.consumeStream?.(candidate);
    })();
    const entry = { generation, promise: pending.finally(() => {
      if (openingStream === entry) openingStream = null;
    }) };
    openingStream = entry;
    return entry.promise;
  };

  const stopStream = () => {
    streamGeneration++;
    const current = stream;
    stream = null;
    if (current) void current.close().catch(() => {});
  };

  const tick = async () => {
    if (!paneOpen) return;
    await deps.refreshDevices?.();
    if (view === 'logs') {
      if (stream) {
        if (await stream.refreshPid()) deps.consumeStream?.(stream);
      } else {
        await ensureStream();
      }
    }
    deps.invalidate();
  };

  const onClose = async (event: { id: string; origin: unknown }) => {
    if (!paneOpen || event.id !== 'android-adb') return;
    paneOpen = false;
    paneGeneration++;
    timer?.cancel();
    timer = null;
    stopStream();
    deps.onViewChange?.(view, false);
  };
  deps.onClose(onClose);

  return {
    async open() {
      if (paneOpen) {
        // A second /adb raises and refocuses the pane that is already open; timer and stream stay as they are.
        await deps.open({ id: 'android-adb', title: 'Android ADB', focus: true });
        deps.render();
        return;
      }
      paneOpen = true;
      const generation = ++paneGeneration;
      try {
        await deps.open({ id: 'android-adb', title: 'Android ADB', focus: true });
      } catch (error) {
        if (generation === paneGeneration) paneOpen = false;
        throw error;
      }
      if (!paneOpen || generation !== paneGeneration) return;
      if (!timer) timer = deps.startTimer(10_000, tick);
      if (view === 'logs') await ensureStream();
      deps.onViewChange?.(view, true);
      deps.render();
    },
    async selectView(next: PaneView) {
      view = next;
      if (!paneOpen) return;
      if (next === 'logs') await ensureStream();
      else stopStream();
      deps.onViewChange?.(next, true);
      deps.invalidate();
    },
    async restartStream() {
      stopStream();
      if (paneOpen && view === 'logs') await ensureStream();
    },
    isOpen: () => paneOpen,
    currentView: () => view,
    onClose,
    tick,
  };
}

type Selection = { serial?: string; package?: string };
type Run = (argv: string[], serial: string) => Promise<RunResult>;
type PaneApi = {
  ui: {
    open(options: { id: string; title: string; focus?: true }): Promise<unknown>;
    invalidate(event: 'ui.render'): void;
    resolve: EngineInterface['ui']['resolve'];
  };
  clock: { every(ms: number, callback: () => void | Promise<void>): PaneTimer };
  state: {
    get(ref: { plugin: 'android-adb'; key: string }): Promise<{ value?: string }>;
    set(ref: { plugin: 'android-adb'; key: string }, value: string): Promise<unknown>;
  };
  config?: { get(key: string): string | number | undefined };
  processRun: ProcessRun;
  spawn: LogcatSpawn;
  run: Run;
  /** Same as run with a 4 MiB output bound: dumpsys window and the UI XML do not fit 8 000 characters. */
  wideRun?: Run;
  targets: TargetsModApi;
};
let paneApi: PaneApi | null = null;
let activeView: PaneView = 'devices';
let deviceRows: string[] = [];
let devices: AndroidDevice[] = [];
let appOptions: Array<{ label: string; value: string }> = [];
let gradleAppOptions: Array<{ label: string; value: string }> = [];
const installedPackageCache = new Map<string, string[]>();
let appOptionsLoaded = false;
let appOptionsError = '';
let appRows: string[] = [];
let logRows: string[] = [];
let currentStream: PaneStream | null = null;
let streamReader: Promise<void> | null = null;
let pendingStreamReader: PaneStream | null = null;
let activeTimer: PaneTimer | null = null;
let activePaneId: string | null = null;
let screenshotPath = '';
let appFilter = '';
let hiddenAppCount = 0;
// The engine refuses a Select with more than 64 options (the whole tree is then dropped and the
// pane goes blank), so installed packages only enter the list behind the filter, up to this cap.
const maxSelectOptions = 64;

// Live view of the Application tab: the screen captured on a timer, the UI tree beside it.
const live = {
  enabled: true,
  timer: null as PaneTimer | null,
  busy: false,
  tick: 0,
  directory: '',
  path: '',
  generation: 0,
  status: '',
  focused: '',
  lastCaptureAt: 0,
};
let uiTree: UiTreeNode[] = [];
let uiTreeError = '';
let treeStale = true;
const expanded = new Set<string>();
let expandedSeeded = false;
let screenSize: { width: number; height: number } | null = null;
let screenLandscape = false;
const DEFAULT_LIVE_MS = 1000;
const TREE_EVERY_TICKS = 3;

function liveIntervalMs(): number {
  const configured = Number(paneApi?.config?.get('live_capture_ms'));
  return Number.isFinite(configured) && configured >= 500 ? Math.floor(configured) : DEFAULT_LIVE_MS;
}

function recomputeAppOptions(serial: string, selectedPackage: string): void {
  const merged = new Map<string, { label: string; value: string }>();
  for (const option of gradleAppOptions) merged.set(option.value, option);
  if (selectedPackage && !merged.has(selectedPackage)) merged.set(selectedPackage, { label: `${selectedPackage} (selected)`, value: selectedPackage });
  const installed = serial ? installedPackageCache.get(serial) ?? [] : [];
  const needle = appFilter.trim().toLowerCase();
  const matching = installed.filter((value) => !merged.has(value) && (!needle || value.toLowerCase().includes(needle)));
  const room = Math.max(0, maxSelectOptions - merged.size);
  for (const value of matching.slice(0, room)) merged.set(value, { label: `${value} (installed)`, value });
  hiddenAppCount = Math.max(0, matching.length - room);
  appOptions = [...merged.values()].slice(0, maxSelectOptions);
}

async function selectedTargets(): Promise<{ serial: string; packageName: string }> {
  const { value: serial = '' } = await paneApi?.state.get({ plugin: 'android-adb', key: 'serial' }) ?? {};
  const { value: packageName = '' } = await paneApi?.state.get({ plugin: 'android-adb', key: 'package' }) ?? {};
  return { serial, packageName };
}

/** One live tick: focus gate, screenshot into a fixed file (new generation), UI tree every few ticks. */
async function liveTick(): Promise<void> {
  if (!paneApi || !live.enabled || live.busy || activeView !== 'application' || !activePane.isOpen()) return;
  live.busy = true;
  try {
    const { serial, packageName } = await selectedTargets();
    if (!serial || !packageName) { live.status = 'Select a device and a package for the live view.'; return; }
    const wide = paneApi.wideRun ?? paneApi.run;
    const screen = await checkForeground(packageName, (argv) => wide(argv, serial));
    if (!screen.ok) { live.status = screen.message; live.focused = screen.focused ?? ''; return; }
    live.focused = screen.focused;
    if (!screenSize) {
      const size = await paneApi.run(['shell', 'wm', 'size'], serial);
      const match = size.stdout.match(/Override size:\s*(\d+)x(\d+)/) ?? size.stdout.match(/Physical size:\s*(\d+)x(\d+)/);
      if (match) screenSize = { width: Number(match[1]), height: Number(match[2]) };
    }
    const rotation = await wide(['shell', 'dumpsys', 'window', 'displays'], serial).catch(() => null);
    if (rotation?.ok) screenLandscape = /mRotation=ROTATION_(?:90|270)|mCurrentRotation=[13]/.test(rotation.stdout);
    // Atomic replace of the same file: the pane reads it by path, `generation` tells it the content changed.
    const script = 'umask 077; dir="$3"; if [ -z "$dir" ]; then base=${TMPDIR:-/tmp}; case "$base" in /*) ;; *) base=/tmp ;; esac; dir=$(mktemp -d "$base/android-adb-XXXXXX") || exit 1; fi; "$1" -s "$2" exec-out screencap -p > "$dir/screen.png.part" || { rm -f -- "$dir/screen.png.part"; exit 1; }; mv -f -- "$dir/screen.png.part" "$dir/screen.png" || exit 1; printf "%s\\n" "$dir/screen.png"';
    const adbPath = String(paneApi.config?.get('adb_path') ?? 'adb');
    const output = await paneApi.processRun(['sh', '-c', script, 'android-adb-live', adbPath, serial, live.directory], { timeoutMs: 8000 });
    const path = (output.stdout ?? '').trim().split(/\r?\n/)[0] ?? '';
    if ((output.exitCode ?? output.code) !== 0 || !path.startsWith('/')) { live.status = 'Capture unavailable.'; return; }
    live.path = path;
    live.directory = path.slice(0, -'/screen.png'.length);
    trackCaptureDirectory(path);
    live.generation += 1;
    live.lastCaptureAt = Date.now();
    live.status = '';
    live.tick += 1;
    if (treeStale || live.tick % TREE_EVERY_TICKS === 1) {
      const dump = await wide(['exec-out', 'uiautomator', 'dump', '/dev/tty'], serial);
      if (dump.ok && /<(?:hierarchy|node)\b/.test(dump.stdout)) {
        uiTree = parseUiTree(dump.stdout, packageName);
        uiTreeError = '';
        treeStale = false;
        if (!expandedSeeded) { seedExpanded(uiTree, 0); expandedSeeded = true; }
      } else {
        uiTreeError = dump.timedOut ? 'UI tree: capture timed out.' : 'UI tree unavailable (secure screen?).';
      }
    }
  } catch (error) {
    live.status = `Live view:${error instanceof Error ? error.message : String(error)}`;
  } finally {
    live.busy = false;
    paneApi?.ui.invalidate('ui.render');
  }
}

function seedExpanded(nodes: UiTreeNode[], depth: number): void {
  for (const entry of nodes) {
    if (depth < 2 && entry.children.length) { expanded.add(entry.path); seedExpanded(entry.children, depth + 1); }
  }
}

function startLive(): void {
  if (!paneApi || live.timer) return;
  live.timer = paneApi.clock.every(liveIntervalMs(), () => { void liveTick(); });
  void liveTick();
}

function stopLive(): void {
  live.timer?.cancel();
  live.timer = null;
}

function toggleLive(): void {
  live.enabled = !live.enabled;
  if (live.enabled) { treeStale = true; void liveTick(); }
  paneApi?.ui.invalidate('ui.render');
}

function toggleNode(path: string): void {
  if (expanded.has(path)) expanded.delete(path); else expanded.add(path);
  paneApi?.ui.invalidate('ui.render');
}

type VisibleLine = { path: string; depth: number; entry: UiTreeNode; open: boolean };
function visibleTree(nodes: UiTreeNode[], depth: number, out: VisibleLine[], limit: number): void {
  for (const entry of nodes) {
    if (out.length >= limit) return;
    const open = entry.children.length > 0 && expanded.has(entry.path);
    out.push({ path: entry.path, depth, entry, open });
    if (open) visibleTree(entry.children, depth + 1, out, limit);
  }
}

const paneRuntime: PaneDependencies = {
  async open(options) {
    if (!paneApi) throw new Error('Pane API unavailable.');
    activePaneId = options.id;
    const placed = await paneApi.ui.open(options) as { isPlaced?: boolean; reason?: string } | undefined;
    // A surface that places no pane (`claude -p`, VS Code, a narrow terminal) must not start polling.
    if (placed && placed.isPlaced === false) throw new Error(`pane not shown on this surface${placed.reason ? ` (${placed.reason})` : ''}`);
  },
  render() { paneApi?.ui.invalidate('ui.render'); },
  startTimer(ms, callback) {
    if (!paneApi) throw new Error('Timer API unavailable.');
    activeTimer = paneApi.clock.every(ms, callback);
    return activeTimer;
  },
  onViewChange(view, open) {
    if (open && view === 'application') startLive(); else stopLive();
  },
  async startStream() {
    if (!paneApi) return null;
    const { serial, packageName } = await selectedTargets();
    if (!serial || !packageName) return null;
    const config = paneApi.config;
    let stream: LogcatStream;
    try {
      const device = await inspectAndroidDevice({ serial }, paneApi.run, serial);
      stream = await startLogcatStream(serial, packageName, Number(device.sdk), {
        spawn: (argv) => paneApi!.spawn(argv),
        getPid: async () => {
          const app = await inspectAndroidApp({ serial, package: packageName }, paneApi!.run, serial, packageName);
          return app.pid;
        },
        adbPath: String(config?.get('adb_path') ?? 'adb'),
        onLine: (line) => { logRows.push(line); logRows = logRows.slice(-200); paneApi?.ui.invalidate('ui.render'); },
      });
    } catch (error) {
      // A stream that cannot start must show in the Logs view, never surface as an unhandled rejection.
      logRows = [`Logcat stream unavailable:${error instanceof Error ? error.message : String(error)}`];
      paneApi.ui.invalidate('ui.render');
      return null;
    }
    const managed: PaneStream = {
      get closed() { return stream.closed; },
      readNext: () => stream.readNext(),
      refreshPid: () => stream.refreshPid(),
      async close() {
        await stream.close();
        if (currentStream === managed) currentStream = null;
      },
    };
    currentStream = managed;
    return managed;
  },
  consumeStream(stream) {
    if (streamReader) {
      pendingStreamReader = stream;
      return;
    }
    const reader = (async () => {
      try {
        while (!stream.closed && await stream.readNext()) { /* read until the process needs a PID refresh */ }
      } catch (error) {
        // A reader failure (spawn refused, adb gone) shows in the Logs view instead of rejecting unobserved.
        logRows = [`Logcat stream unavailable:${error instanceof Error ? error.message : String(error)}`];
        void stream.close().catch(() => {});
        paneApi?.ui.invalidate('ui.render');
      }
    })();
    let currentReader: Promise<void>;
    currentReader = reader.finally(() => {
      if (streamReader !== currentReader) return;
      streamReader = null;
      const pending = pendingStreamReader;
      pendingStreamReader = null;
      if (pending && !pending.closed && currentStream === pending) paneRuntime.consumeStream?.(pending);
    });
    streamReader = currentReader;
  },
  async refreshDevices() {
    // One refresh at a time: ticks, selections and cache invalidations all land here and each does several adb calls.
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
    const { serial, packageName } = await selectedTargets();
    try {
      devices = await listAndroidDevices({ processRun: paneApi!.processRun });
      deviceRows = devices.map((device) => `${device.serial}  ${device.state}${device.details ? `  ${device.details}` : ''}`);
      if (!devices.length) deviceRows = ['No device listed by adb: cable, USB debugging, authorization on the phone.'];
    } catch (error) {
      // The Application view still needs its options and rows: never return before computing them.
      devices = [];
      deviceRows = [error instanceof Error ? error.message : String(error)];
    }
    if (serial && !installedPackageCache.has(serial) && devices.some((device) => device.serial === serial && device.state === 'device')) {
      try {
        const result = await paneApi!.run(['shell', 'pm', 'list', 'packages', '-3'], serial);
        installedPackageCache.set(serial, result.ok ? parseInstalledPackages(result.stdout) : []);
      } catch { installedPackageCache.set(serial, []); }
    }
    recomputeAppOptions(serial, packageName);
    if (serial && packageName) {
      try {
        const app = await inspectAndroidApp({ serial, package: packageName }, paneApi!.run, serial, packageName);
        appRows = [`${packageName} · ${app.installed ? (app.pid ? `PID ${app.pid}` : 'installed, stopped') : 'not installed'} · ${serial}`];
      } catch (error) {
        appRows = [`${packageName} on ${serial}:${error instanceof Error ? error.message : String(error)}`];
      }
    } else {
      appRows = [serial ? 'Pick a package in the list.' : 'Pick a device in the Devices tab.'];
    }
    })().finally(() => { refreshInFlight = null; });
    return refreshInFlight;
  },
  onClose(handler) { paneCloseHandler = handler; },
  invalidate() { paneApi?.ui.invalidate('ui.render'); },
};

let paneCloseHandler: ((event: { id: string; origin: unknown }) => Promise<void>) | null = null;
let refreshInFlight: Promise<void> | null = null;
const activePane = createPaneLifecycle(paneRuntime);

export function invalidateInstalledPackageCache(serial: string): void {
  installedPackageCache.delete(serial);
  if (activePane.isOpen()) {
    void paneRuntime.refreshDevices?.().then(() => paneRuntime.invalidate());
  }
}

export async function openAdbPane(api: PaneApi): Promise<void> {
  paneApi = api;
  const wasOpen = activePane.isOpen();
  if (!appOptionsLoaded) {
    appOptionsLoaded = true;
    void resolveCurrentRepoVariants(String(api.config?.get('app_id_override') ?? ''), api.targets).then(async (variants) => {
      gradleAppOptions = 'unresolved' in variants
        ? []
        : [...new Set(variants.map((variant) => variant.applicationId))].map((value) => ({ label: value, value }));
      const { serial, packageName } = await selectedTargets();
      recomputeAppOptions(serial, packageName);
      appOptionsError = 'unresolved' in variants ? `Unresolved applicationId: ${variants.reason}` : '';
      api.ui.invalidate('ui.render');
    }).catch((error) => {
      appOptionsError = error instanceof Error ? error.message : String(error);
      api.ui.invalidate('ui.render');
    });
  }
  // The stored view decides whether the live capture starts right away.
  const { value: storedView = '' } = await api.state.get({ plugin: 'android-adb', key: 'view' });
  if (storedView === 'application' || storedView === 'logs' || storedView === 'devices') {
    activeView = storedView;
    if (!wasOpen) await activePane.selectView(storedView);
  }
  await activePane.open();
  if (!wasOpen) {
    void paneRuntime.refreshDevices?.().then(() => api.ui.invalidate('ui.render'));
  }
}

export async function closeAdbPane(event: { id: string; origin: unknown }): Promise<void> {
  // Compare with the constant id: the module variable is null after a hot reload while the pane is still open.
  if (event.id !== 'android-adb') return;
  await paneCloseHandler?.(event);
  stopLive();
  activePaneId = null;
  activeTimer = null;
  currentStream = null;
  streamReader = null;
  pendingStreamReader = null;
}

async function showView(view: PaneView) {
  activeView = view;
  // The view is state, not a module variable: a hot reload keeps it and the render subscribes to it.
  await paneApi?.state.set({ plugin: 'android-adb', key: 'view' }, view);
  await activePane.selectView(view);
}

async function selectSerial(serial: string) {
  if (!paneApi) return;
  setPaneScreenshot('');
  installedPackageCache.delete(serial);
  screenSize = null;
  treeStale = true;
  await paneApi.state.set({ plugin: 'android-adb', key: 'serial' }, serial);
  const previous = await getRepoSelection<Selection>(paneApi.targets) ?? {};
  await setRepoSelection({ ...previous, serial }, paneApi.targets);
  await paneRuntime.refreshDevices?.();
  await activePane.restartStream();
  paneApi.ui.invalidate('ui.render');
}

function applyAppFilter(value: string, serial: string, selectedPackage: string): void {
  appFilter = value;
  recomputeAppOptions(serial, selectedPackage);
  paneApi?.ui.invalidate('ui.render');
}

async function selectPackage(packageName: string) {
  if (!paneApi) return;
  setPaneScreenshot('');
  treeStale = true;
  expanded.clear();
  expandedSeeded = false;
  await paneApi.state.set({ plugin: 'android-adb', key: 'package' }, packageName);
  const previous = await getRepoSelection<Selection>(paneApi.targets) ?? {};
  await setRepoSelection({ ...previous, package: packageName }, paneApi.targets);
  await paneRuntime.refreshDevices?.();
  await activePane.restartStream();
  void liveTick();
  paneApi.ui.invalidate('ui.render');
}

let adopting = false;

/**
 * A pane that the engine kept open across a plugin reload reaches a fresh module: no paneApi, a
 * lifecycle that believes the pane closed, no timer. The first render adopts it: reopen the same id
 * (the engine just refocuses it), restart the refresh and the live view, so the buttons work again.
 */
function adoptOpenPane(api: PaneApi): void {
  if (activePane.isOpen() || adopting) return;
  adopting = true;
  void openAdbPane(api).catch(() => { /* a surface without panes answers isPlaced:false; nothing to adopt */ }).finally(() => { adopting = false; });
}

export async function renderAdbPane(api: PaneApi, event: RenderInput<'Pane'>) {
  // The pane lives in the terminal side panel, the only surface with Input, Select and Image.
  const { Box, Text, Button, Select, Input, Image } = api.ui.resolve(event) as Elements['terminal'];
  adoptOpenPane(api);
  const { value: storedView = '' } = await api.state.get({ plugin: 'android-adb', key: 'view' });
  const view: PaneView = storedView === 'application' || storedView === 'logs' || storedView === 'devices' ? storedView : activeView;
  activeView = view;
  const title = view === 'devices' ? 'Devices' : view === 'application' ? 'Application' : 'Logs';
  const { value: selectedSerial = '' } = await api.state.get({ plugin: 'android-adb', key: 'serial' });
  const { value: selectedPackage = '' } = await api.state.get({ plugin: 'android-adb', key: 'package' });
  const availableDevices = devices.filter((device) => device.state === 'device');
  const bodyColumns = Math.max(1, Math.min(255, event.props?.bodyColumns ?? event.viewport?.columns ?? 64));
  const totalRows = Math.max(6, event.viewport?.rows ?? 24);

  const header = [
    <Box flexDirection="row">
      <Button key="view-devices" label="Devices" hotkey="d" onPress={() => { void showView('devices'); }} />
      <Button key="view-application" label="Application" hotkey="a" onPress={() => { void showView('application'); }} />
      <Button key="view-logs" label="Logs" hotkey="l" onPress={() => { void showView('logs'); }} />
    </Box>,
    <Text bold>{title}</Text>,
  ];

  if (view !== 'application') {
    const rows = view === 'devices' ? deviceRows : logRows;
    return (
      <Box flexDirection="column">
        {header}
        {view === 'devices' && availableDevices.length > 0 ? <Select key="device-selector" label="Active device" options={availableDevices.map((device) => ({ label: `${device.serial} (${device.details || device.state})`, value: device.serial }))} value={availableDevices.some((device) => device.serial === selectedSerial) ? selectedSerial : undefined} onSelect={(value: string) => { void selectSerial(value); }} /> : null}
        {rows.length ? rows.slice(-Math.max(1, totalRows - 4)).map((row) => <Text wrap="truncate-end">{row}</Text>) : <Text dimColor>No data available.</Text>}
      </Box>
    );
  }

  // Application view: controls on top, then the live screen on the left and the collapsible tree on the right.
  const controls = [
    <Input key="app-filter" label="Filter" placeholder="part of the package name" value={appFilter} onInput={(value: string) => applyAppFilter(value, selectedSerial, selectedPackage)} onSubmit={(value: string) => applyAppFilter(value, selectedSerial, selectedPackage)} />,
    appOptions.length > 0
      ? <Select key="app-selector" label="Active application" options={appOptions} value={appOptions.some((option) => option.value === selectedPackage) ? selectedPackage : undefined} onSelect={(value: string) => { void selectPackage(value); }} />
      : <Text dimColor>{selectedSerial ? 'No package to offer: widen the filter.' : 'No device selected: Devices tab, or adb_list_devices.'}</Text>,
    hiddenAppCount > 0 ? <Text dimColor>{`${hiddenAppCount} installed packages hidden, narrow the filter.`}</Text> : null,
    appOptionsError ? <Text dimColor wrap="truncate-end">{appOptionsError}</Text> : null,
    <Box flexDirection="row">
      <Button key="live-toggle" label={live.enabled ? `Live ${Math.round(liveIntervalMs() / 1000)}s: on` : 'Live: off'} hotkey="v" onPress={toggleLive} />
      <Button key="tree-refresh" label="Refresh tree" hotkey="r" onPress={() => { treeStale = true; void liveTick(); }} />
      <Text dimColor wrap="truncate-end">{`  ${appRows[0] ?? ''}${live.status ? `  ·  ${live.status}` : ''}`}</Text>
    </Box>,
  ];
  const headerLines = 2 + controls.filter(Boolean).length;
  const bodyRows = Math.max(4, Math.min(255, totalRows - headerLines - 1));
  const imagePath = live.enabled && live.path ? live.path : screenshotPath;

  // Image box sized from the device's aspect ratio (a terminal cell is about twice as tall as wide), bounded by the width left.
  const aspect = screenSize ? (screenLandscape ? screenSize.height / screenSize.width : screenSize.width / screenSize.height) : 0.45;
  const sideBySide = bodyColumns >= 70 && event.surface === 'terminal';
  const maxImageColumns = sideBySide ? Math.max(12, Math.floor(bodyColumns * 0.45)) : bodyColumns;
  let imageRows = bodyRows;
  let imageColumns = Math.max(4, Math.round(imageRows * 2 * aspect));
  if (imageColumns > maxImageColumns) { imageColumns = maxImageColumns; imageRows = Math.max(4, Math.round(imageColumns / (2 * aspect))); }
  const treeColumns = Math.max(20, bodyColumns - imageColumns - 2);

  const lines: VisibleLine[] = [];
  visibleTree(uiTree, 0, lines, bodyRows);
  const treeView = (
    <Box flexDirection="column" width={treeColumns}>
      {uiTreeError ? <Text dimColor wrap="truncate-end">{uiTreeError}</Text> : null}
      {lines.length === 0 && !uiTreeError ? <Text dimColor>{live.enabled ? 'Reading the UI tree…' : 'UI tree: turn on live view or refresh.'}</Text> : null}
      {lines.map(({ path, depth, entry, open }) => {
        const indent = '  '.repeat(Math.min(depth, 12));
        const label = `${indent}${entry.children.length ? (open ? '▾' : '▸') : '·'} ${treeLabel(entry.node)}`.slice(0, Math.max(8, treeColumns - 2));
        return entry.children.length
          ? <Button key={`tree-${path}`} plain label={label} onPress={() => toggleNode(path)} />
          : <Text key={`treeleaf-${path}`} wrap="truncate-end">{label}</Text>;
      })}
      {lines.length >= bodyRows ? <Text dimColor>…</Text> : null}
    </Box>
  );

  const imageView = imagePath
    ? (event.surface === 'terminal'
      ? <Image key="adb-screenshot" source={{ file: imagePath, format: 'png', generation: live.generation }} columns={imageColumns} rows={imageRows} alt={`Capture ${selectedPackage || ''}`} />
      : <Text dimColor wrap="truncate-end">{`Capture: ${imagePath}`}</Text>)
    : <Text dimColor>{live.enabled ? 'Capture in progress…' : 'Live view off.'}</Text>;

  return (
    <Box flexDirection="column">
      {header}
      {controls}
      {sideBySide
        ? <Box flexDirection="row" gap={2}><Box flexDirection="column" width={imageColumns}>{imageView}</Box>{treeView}</Box>
        : <Box flexDirection="column">{imageView}{treeView}</Box>}
    </Box>
  );
}

// Every capture directory this session created, whether or not the pane shows it, so session.end removes them all.
const captureDirectories = new Set<string>();

export function trackCaptureDirectory(path: string): void {
  const directory = captureDirectoryOf(path);
  if (directory) captureDirectories.add(directory);
}

export function setPaneScreenshot(path: string, processRun?: ProcessRun): void {
  const previous = screenshotPath;
  screenshotPath = path;
  trackCaptureDirectory(path);
  if (previous && previous !== path && previous !== live.path) void removeScreenshotDirectory(previous, processRun ?? paneApi?.processRun);
  paneApi?.ui.invalidate('ui.render');
}

function captureDirectoryOf(path: string): string | null {
  if (!path.endsWith('/screen.png')) return null;
  const directory = path.slice(0, -'/screen.png'.length);
  return /^android-adb-[A-Za-z0-9]{6}$/.test(directory.split('/').at(-1) ?? '') ? directory : null;
}

async function removeScreenshotDirectory(path: string, processRun: ProcessRun | undefined = paneApi?.processRun): Promise<void> {
  const directory = captureDirectoryOf(path);
  if (!processRun || !directory) return;
  captureDirectories.delete(directory);
  await processRun(['rm', '-rf', '--', directory], { timeoutMs: 1000 }).catch(() => {});
}

export async function clearPaneScreenshot(processRun?: ProcessRun): Promise<void> {
  stopLive();
  screenshotPath = '';
  live.path = '';
  live.directory = '';
  const run = processRun ?? paneApi?.processRun;
  const pending = [...captureDirectories].map((directory) => removeScreenshotDirectory(`${directory}/screen.png`, run));
  paneApi?.ui.invalidate('ui.render');
  await Promise.all(pending);
}

export function paneLifecycleIsOpen(): boolean {
  return activePane.isOpen();
}

export function paneModuleHandles() {
  return { timer: activeTimer, stream: currentStream, reader: streamReader, paneId: activePaneId, live: live.timer };
}

export { nodeCenter };
