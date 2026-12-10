import { listAdbDevices, runAdbDiagnostic } from './adb';
import { parseAdbDevices, runSelectedAdbDiagnostic } from './targets';
import type { RunResult } from './adb';

export type LogLevel = 'V' | 'D' | 'I' | 'W' | 'E' | 'F';
export type DiagnosticArgs = { serial?: string; package?: string; lines?: number; level?: LogLevel; tag?: string };
export type DiagnosticRun = (argv: string[], serial: string) => Promise<RunResult>;

type ToolSchema = {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: 'string' | 'number' | 'boolean' | 'array'; description: string; enum?: string[]; items?: { type: 'string' } }>; required?: string[]; additionalProperties: false };
};

const targetProperties = {
  serial: { type: 'string' as const, description: 'ADB serial to target. Uses the active selection when absent.' },
};
const appProperties = {
  ...targetProperties,
  package: { type: 'string' as const, description: 'Installed applicationId. Uses the active selection when absent.' },
};

export const diagnosticToolSchemas: ToolSchema[] = [
  { name: 'adb_list_devices', description: 'Lists Android devices and their ADB state.', inputSchema: { type: 'object', properties: targetProperties, additionalProperties: false } },
  { name: 'adb_inspect_device', description: 'Reads the model and Android version of the selected device.', inputSchema: { type: 'object', properties: targetProperties, additionalProperties: false } },
  { name: 'adb_inspect_app', description: 'Checks the presence, PID and launcher activity of an Android package.', inputSchema: { type: 'object', properties: appProperties, additionalProperties: false } },
  { name: 'adb_logcat', description: 'Returns a recent logcat excerpt filtered by PID, optional filterspecs (tags) and minimum level.', inputSchema: { type: 'object', properties: { ...appProperties, lines: { type: 'number', description: 'Maximum number of lines (capped by logcat_lines).' }, level: { type: 'string', description: 'Minimum level to include (V, D, I, W, E or F).', enum: ['V', 'D', 'I', 'W', 'E', 'F'] }, tag: { type: 'string', description: 'Exact Android tag to filter on (shortcut for tags: ["TAG:V"]).' }, tags: { type: 'array', description: 'Device-side logcat filterspecs, e.g. ["MyApp:V","MyLib:I","*:S"].', items: { type: 'string' } }, pidFilter: { type: 'boolean', description: 'Restrict to the app PID (true by default; false to see native logs of other processes).' } }, additionalProperties: false } },
  { name: 'adb_clear_logcat', description: 'Clears the device logcat buffers after confirmation.', inputSchema: { type: 'object', properties: targetProperties, additionalProperties: false } },
  { name: 'adb_logcat_follow', description: 'Starts, reads or stops a continuous logcat capture for the selected package. Lines stay in a bounded buffer.', inputSchema: { type: 'object', properties: { ...appProperties, action: { type: 'string', description: 'Action on the continuous capture.', enum: ['start', 'read', 'stop'] }, tag: { type: 'string', description: 'Exact Android tag to filter on (start).' }, tags: { type: 'array', description: 'Logcat filterspecs (start), e.g. ["MyApp:V","AndroidRuntime:E"].', items: { type: 'string' } }, lines: { type: 'number', description: 'Number of lines to read, 500 at most.' } }, required: ['action'], additionalProperties: false } },
  { name: 'adb_get_ui_tree', description: 'Returns a compact projection of the visible UI tree of the foreground app: class, id, text, desc, bounds, center=(x,y) for clickable nodes. filter (regex) keeps only the matching lines.', inputSchema: { type: 'object', properties: { ...appProperties, filter: { type: 'string', description: 'Regular expression applied to each line of the projection.' } }, additionalProperties: false } },
];

function requireSerial(args: DiagnosticArgs, selectedSerial: string): string {
  const serial = args.serial?.trim() || selectedSerial.trim();
  if (!serial) throw new Error('No serial selected. Pass serial or pick a device in /adb.');
  return serial;
}

export function requirePackage(args: DiagnosticArgs, selectedPackage: string): string {
  const packageName = args.package?.trim() || selectedPackage.trim();
  if (!packageName) throw new Error('No package selected. Pass package or pick an application in /adb.');
  if (!/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(packageName)) {
    throw new Error('The package must be a valid Android applicationId.');
  }
  return packageName;
}

export async function clearLogcat(
  serial: string,
  ask: (question: string, options: string[]) => Promise<string>,
  run: DiagnosticRun,
): Promise<{ ok: boolean; serial: string; message: string }> {
  const command = `adb -s ${serial} logcat -c`;
  let answer = '';
  try { answer = await ask(`Exact command: ${command}\nTarget serial: ${serial}\nConfirm clearing the logcat buffers?`, ['Yes, clear', 'Cancel']); }
  catch { return { ok: false, serial, message: 'Action cancelled or confirmation unavailable.' }; }
  if (answer !== 'Yes, clear') return { ok: false, serial, message: 'Action cancelled.' };
  const result = await run(['logcat', '-c'], serial);
  if (!result.ok) throw new Error(result.error ?? `Cannot clear logcat on ${serial}: ${result.stderr}`);
  return { ok: true, serial, message: 'Logcat buffers cleared.' };
}

function failureText(result: { error?: string; stderr: string }, fallback: string): string {
  const error = result.error || fallback;
  return result.stderr && !error.includes(result.stderr) ? `${error}: ${result.stderr}` : error;
}

function check(result: Awaited<ReturnType<DiagnosticRun>>, serial: string): string {
  if (!result.ok) throw new Error(failureText(result, `The ADB command failed for ${serial}`));
  return result.stdout.trim();
}

export async function inspectAndroidDevice(
  args: DiagnosticArgs,
  run: DiagnosticRun = (argv, serial) => runAdbDiagnostic(argv, serial),
  selectedSerial = '',
): Promise<{ serial: string; model: string; androidVersion: string; sdk: string }> {
  const serial = requireSerial(args, selectedSerial);
  const read = async (property: string) => check(await run(['shell', 'getprop', property], serial), serial);
  const [model, androidVersion, sdk] = await Promise.all([
    read('ro.product.model'), read('ro.build.version.release'), read('ro.build.version.sdk'),
  ]);
  return { serial, model, androidVersion, sdk };
}

export async function inspectAndroidApp(
  args: DiagnosticArgs,
  run: DiagnosticRun = (argv, serial) => runAdbDiagnostic(argv, serial),
  selectedSerial = '',
  selectedPackage = '',
): Promise<{ serial: string; package: string; installed: boolean; pid: string | null; launcherActivity: string | null }> {
  const serial = requireSerial(args, selectedSerial);
  const packageName = requirePackage(args, selectedPackage);
  const pathResult = await run(['shell', 'cmd', 'package', 'path', packageName], serial);
  if (!pathResult.ok) throw new Error(failureText(pathResult, `Cannot check ${packageName}`));
  const installed = pathResult.stdout.trim().startsWith('package:');
  if (!installed) return { serial, package: packageName, installed: false, pid: null, launcherActivity: null };
  const [pidResult, activityResult] = await Promise.all([
    run(['shell', 'pidof', packageName], serial),
    run(['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', packageName], serial),
  ]);
  const pidValue = pidResult.stdout.trim().split(/\s+/)[0] || null;
  const processStopped = pidResult.exitCode === 1 && !pidValue && !pidResult.timedOut;
  if (!pidResult.ok && !processStopped) throw new Error(failureText(pidResult, `Cannot resolve the PID of ${packageName}`));
  if (!activityResult.ok) throw new Error(failureText(activityResult, `Cannot resolve the launcher activity of ${packageName}`));
  const activityLines = activityResult.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const launcherActivity = /no activity found/i.test(activityResult.stdout)
    ? null
    : activityLines.at(-1) ?? null;
  return { serial, package: packageName, installed, pid: pidValue, launcherActivity };
}

export async function listAndroidDevices(options: Parameters<typeof listAdbDevices>[0] = {}) {
  const result = await listAdbDevices(options);
  if (!result.ok) throw new Error(failureText(result, 'Cannot list ADB devices.'));
  return parseAdbDevices(result.stdout);
}
