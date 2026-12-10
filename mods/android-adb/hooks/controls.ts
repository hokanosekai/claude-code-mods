import { runAdb, runAdbDiagnostic, runAdbInstall, type AdbResult } from './adb';
import { confirmAction, type ApprovalState } from './approval';
import { requirePackage, type DiagnosticArgs, type DiagnosticRun } from './diagnostics';

type FsStat = (path: string, options: { resolve: true }) => Promise<{ realPath?: string }>;
type ProcessResult = Pick<AdbResult, 'ok' | 'stdout' | 'stderr'> & Partial<Omit<AdbResult, 'ok' | 'stdout' | 'stderr'>>;
type ControlResult = {
  tool: 'adb_install_apk' | 'adb_launch_app' | 'adb_stop_app';
  ok: boolean;
  message: string;
  serial?: string;
  package?: string;
  path?: string;
  command?: string[];
  exitCode?: number | null;
  timedOut?: boolean;
  stdout?: string;
  stderr?: string;
  isStdoutTruncated?: boolean;
  isStderrTruncated?: boolean;
  complete?: boolean;
};
type InstallRun = (path: string, serial: string, testOnly?: boolean) => Promise<ProcessResult>;
type ControlDependencies = {
  repoPath?: string | (() => Promise<string> | string);
  stat?: FsStat;
  run?: DiagnosticRun;
  runInstall?: InstallRun;
  ask?: (question: string, options: string[]) => Promise<string>;
  /** Session approval of adb_stop_app, keyed serial|package. */
  approval?: ApprovalState;
  /** The caller already asked (adb_deploy has one dialog for the whole sequence): skip the install dialog. */
  preConfirmed?: boolean;
};

type ControlTool = {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, { type: 'string'; description: string }>;
    required: string[];
    additionalProperties: false;
  };
};

const commonProperties = {
  serial: { type: 'string' as const, description: 'Target ADB serial.' },
  package: { type: 'string' as const, description: 'Target Android applicationId.' },
};

export const controlToolSchemas: ControlTool[] = [
  {
    name: 'adb_install_apk',
    description: 'Call only when the user explicitly asked for the installation. Installs or updates an APK located in the current repository.',
    inputSchema: {
      type: 'object',
      properties: { ...commonProperties, path: { type: 'string', description: 'APK path inside the current repository, relative or absolute.' } },
      required: ['path'], additionalProperties: false,
    },
  },
  {
    name: 'adb_launch_app',
    description: 'Call only when the user explicitly asked to launch the application. Starts its resolved launcher activity.',
    inputSchema: { type: 'object', properties: commonProperties, required: [], additionalProperties: false },
  },
  {
    name: 'adb_stop_app',
    description: 'Call only when the user explicitly asked to stop the application. Uses am force-stop.',
    inputSchema: { type: 'object', properties: commonProperties, required: [], additionalProperties: false },
  },
];

async function resolveRepoPath(dependencies: ControlDependencies): Promise<string> {
  // A function here (the engine's repo root is only known asynchronously) was once passed straight to
  // fs.stat, which refused it as "not plain data": adb_install_apk and adb_deploy failed on every call.
  const value = typeof dependencies.repoPath === 'function' ? await dependencies.repoPath() : dependencies.repoPath;
  if (typeof value === 'string' && value) return value;
  throw new Error('Repository path is not configured.');
}

async function canonicalPath(path: string, stat: FsStat): Promise<string> {
  const result = await stat(path, { resolve: true });
  if (!result.realPath) throw new Error(`Cannot resolve the canonical path: ${path}`);
  return result.realPath.replace(/\/$/, '') || '/';
}

function isInsideRepo(repo: string, candidate: string): boolean {
  return candidate === repo || candidate.startsWith(`${repo.replace(/\/$/, '')}/`);
}

async function resolveApkPath(path: string, dependencies: ControlDependencies): Promise<string> {
  const stat = dependencies.stat;
  if (!stat) throw new Error('Filesystem stat is not configured.');
  const repoInput = await resolveRepoPath(dependencies);
  const repo = await canonicalPath(repoInput, stat);
  const requested = path.startsWith('/') ? path : `${repo}/${path}`;
  const apk = await canonicalPath(requested, stat);
  if (!isInsideRepo(repo, apk)) throw new Error('The APK path must stay inside the current repository (outgoing symlinks are refused).');
  return apk;
}

function serialFrom(args: DiagnosticArgs, selectedSerial = ''): string {
  const serial = args.serial?.trim() || selectedSerial.trim();
  if (!serial) throw new Error('No serial selected. Pass serial or pick a device in /adb.');
  return serial;
}

function defaultRun(argv: string[], serial: string) {
  return runAdbDiagnostic(argv, serial);
}

function controlError(error: unknown, tool: ControlResult['tool'] = 'adb_install_apk'): ControlResult {
  return { tool, ok: false, message: error instanceof Error ? error.message : String(error) };
}

function processFields(result: ProcessResult, serial: string, argv: string[]) {
  return {
    serial,
    command: result.command ?? ['adb', '-s', serial, ...argv],
    exitCode: result.exitCode ?? null,
    timedOut: result.timedOut ?? false,
    stdout: result.stdout,
    stderr: result.stderr,
    isStdoutTruncated: result.isStdoutTruncated ?? false,
    isStderrTruncated: result.isStderrTruncated ?? false,
    complete: result.complete ?? (!(result.isStdoutTruncated ?? false) && !(result.isStderrTruncated ?? false)),
  };
}

function failureDetail(result: ProcessResult): string {
  return result.stderr || result.error || result.stdout || `exit code ${String(result.exitCode ?? 'unknown')}`;
}

export async function installApk(
  args: DiagnosticArgs & { path: string },
  dependencies: ControlDependencies = {},
): Promise<ControlResult> {
  let apkPath: string;
  let serial: string;
  try {
    apkPath = await resolveApkPath(args.path, dependencies);
    serial = serialFrom(args);
  } catch (error) {
    return controlError(error);
  }
  if (!dependencies.preConfirmed) {
    const confirmed = await confirmAction(dependencies.ask ?? (async () => { throw new Error('Confirmation UI is not configured.'); }), undefined, {
      command: `adb -s ${serial} install -r ${apkPath}`, serial, packageName: args.package?.trim() || '(from the APK)',
      allowSession: false, details: [`APK: ${apkPath}`], question: 'Confirm installing this APK?',
    });
    if (!confirmed) return { tool: 'adb_install_apk', ok: false, message: 'Installation cancelled or confirmation unavailable; nothing was installed.', serial, path: apkPath };
  }
  const install = dependencies.runInstall ?? ((path, targetSerial, testOnly = false) => testOnly
    ? runAdb(['install', '-r', '-t', path], targetSerial, { timeoutMs: 120_000 })
    : runAdbInstall(path, targetSerial));
  let result = await install(apkPath, serial, false);
  const combined = `${result.stdout}\n${result.stderr}`;
  if (!result.ok && /INSTALL_FAILED_TEST_ONLY/.test(combined)) {
    const ask = dependencies.ask ?? (async () => { throw new Error('Confirmation UI is not configured.'); });
    let answer: string;
    try {
      answer = await ask(
        `APK: ${apkPath}\nTarget serial: ${serial}\nConfirm installing the testOnly APK?`,
        ['Yes, install as a test APK', 'Cancel'],
      );
    } catch {
      return { tool: 'adb_install_apk', ok: false, message: 'Confirmation unavailable or cancelled; retry refused.', path: apkPath, ...processFields(result, serial, ['install', '-r', apkPath]) };
    }
    if (answer !== 'Yes, install as a test APK') {
      return { tool: 'adb_install_apk', ok: false, message: 'testOnly installation cancelled; no retry made.', path: apkPath, ...processFields(result, serial, ['install', '-r', apkPath]) };
    }
    result = await install(apkPath, serial, true);
  }
  if (!result.ok && /INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test(`${result.stdout}\n${result.stderr}`)) {
    return {
      tool: 'adb_install_apk', ok: false, path: apkPath, ...processFields(result, serial, ['install', '-r', apkPath]),
      message: 'The signing key of this APK does not match the installed application. Uninstall it manually on the device, then run the installation again.',
    };
  }
  return result.ok
    ? { tool: 'adb_install_apk', ok: true, path: apkPath, ...processFields(result, serial, ['install', '-r', apkPath]), message: `APK installed on ${serial}.` }
    : { tool: 'adb_install_apk', ok: false, path: apkPath, ...processFields(result, serial, ['install', '-r', apkPath]), message: `Installation failed on ${serial}: ${failureDetail(result)}` };
}

async function runAppAction(args: DiagnosticArgs, dependencies: ControlDependencies, action: 'launch' | 'stop'): Promise<ControlResult> {
  let serial: string;
  let packageName: string;
  try {
    serial = serialFrom(args);
    packageName = requirePackage(args, '');
  } catch (error) {
    return controlError(error, action === 'launch' ? 'adb_launch_app' : 'adb_stop_app');
  }
  const run = dependencies.run ?? defaultRun;
  if (action === 'stop') {
    const argv = ['shell', 'am', 'force-stop', packageName];
    const confirmed = await confirmAction(dependencies.ask ?? (async () => { throw new Error('Confirmation UI is not configured.'); }), dependencies.approval, {
      command: `adb -s ${serial} shell am force-stop ${packageName}`, serial, packageName, question: 'Confirm stopping this application?',
    });
    if (!confirmed) return { tool: 'adb_stop_app', ok: false, package: packageName, serial, message: 'Stop cancelled or confirmation unavailable; the application was not stopped.' };
    const stopped = await run(argv, serial);
    return stopped.ok
      ? { tool: 'adb_stop_app', ok: true, package: packageName, ...processFields(stopped, serial, argv), message: `${packageName} stopped on ${serial}.` }
      : { tool: 'adb_stop_app', ok: false, package: packageName, ...processFields(stopped, serial, argv), message: `am force-stop failed for ${packageName}: ${failureDetail(stopped)}` };
  }
  const resolveArgv = [
    'shell', 'cmd', 'package', 'resolve-activity', '--brief',
    '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', packageName,
  ];
  const launcher = await run(resolveArgv, serial);
  if (!launcher.ok) {
    return {
      tool: 'adb_launch_app', ok: false, package: packageName,
      ...processFields(launcher, serial, resolveArgv),
      message: `Could not resolve the launcher activity: ${failureDetail(launcher)}`,
    };
  }
  const activity = launcher.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1);
  if (activity && !/no activity found/i.test(activity)) {
    const argv = ['shell', 'am', 'start', '-n', activity];
    const started = await run(argv, serial);
    return started.ok
      ? { tool: 'adb_launch_app', ok: true, package: packageName, ...processFields(started, serial, argv), message: `${packageName} launched (${activity}) on ${serial}.` }
      : { tool: 'adb_launch_app', ok: false, package: packageName, ...processFields(started, serial, argv), message: `Launching ${activity} failed: ${failureDetail(started)}` };
  }
  const fallbackArgv = ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'];
  const fallback = await run(fallbackArgv, serial);
  return fallback.ok
    ? { tool: 'adb_launch_app', ok: true, package: packageName, ...processFields(fallback, serial, fallbackArgv), message: `${packageName} launched through monkey on ${serial}.` }
    : { tool: 'adb_launch_app', ok: false, package: packageName, ...processFields(fallback, serial, fallbackArgv), message: `No launcher activity resolved and the monkey fallback failed: ${failureDetail(fallback)}` };
}

export function launchApp(args: DiagnosticArgs, dependencies: ControlDependencies = {}): Promise<ControlResult> {
  return runAppAction(args, dependencies, 'launch');
}

export function stopApp(args: DiagnosticArgs, dependencies: ControlDependencies = {}): Promise<ControlResult> {
  return runAppAction(args, dependencies, 'stop');
}
