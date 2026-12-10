import { redact } from './redact';

type ProcessResult = {
  stdout?: string;
  stderr?: string;
  code?: number | null;
  exitCode?: number | null;
  isStdoutTruncated?: boolean;
  isStderrTruncated?: boolean;
};
export type ProcessRun = (argv: string[], options: { timeoutMs: number }) => Promise<ProcessResult>;
export type RunOptions = {
  timeoutMs: number;
  adbPath?: string;
  outputMaxChars?: number;
  processRun?: ProcessRun;
};
let defaultAdbPath = 'adb';
let defaultOutputMaxChars = 8000;

export function setAdbDefaults(options: { adb_path?: string; output_max_chars?: number }): void {
  if (options.adb_path?.trim()) defaultAdbPath = options.adb_path.trim();
  if (typeof options.output_max_chars === 'number' && Number.isFinite(options.output_max_chars)) {
    defaultOutputMaxChars = Math.max(1, Math.floor(options.output_max_chars));
  }
}
export type AdbResult = {
  ok: boolean;
  command: string[];
  serial: string;
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  isStdoutTruncated: boolean;
  isStderrTruncated: boolean;
  complete: boolean;
  error?: string;
};

/** What an injected runner has to return at least; the real runner returns a full AdbResult. */
export type RunResult = Pick<AdbResult, 'ok' | 'stdout' | 'stderr'> & Partial<Omit<AdbResult, 'ok' | 'stdout' | 'stderr'>>;

function bounded(value: string | undefined, limit: number): { text: string; clipped: boolean } {
  const sanitized = redact(value ?? '');
  return { text: sanitized.slice(0, limit), clipped: sanitized.length > limit };
}

async function runAdbCommand(command: string[], serial: string, options: RunOptions): Promise<AdbResult> {
  const run = options.processRun ?? (async () => { throw new Error('ADB process runner is not configured.'); });
  const limit = options.outputMaxChars ?? defaultOutputMaxChars;
  try {
    const result = await run(command, { timeoutMs: options.timeoutMs });
    const exitCode = result.exitCode ?? result.code ?? null;
    const stdout = bounded(result.stdout, limit);
    const stderr = bounded(result.stderr, limit);
    const isStdoutTruncated = (result.isStdoutTruncated ?? false) || stdout.clipped;
    const isStderrTruncated = (result.isStderrTruncated ?? false) || stderr.clipped;
    const ok = exitCode === 0;
    return {
      ok, command, serial, exitCode, timedOut: false,
      stdout: stdout.text, stderr: stderr.text,
      isStdoutTruncated, isStderrTruncated,
      complete: !isStdoutTruncated && !isStderrTruncated,
      ...(ok ? {} : { error: `adb exited with status ${String(exitCode)}${isStderrTruncated ? ' (stderr partial)' : ''}` }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const timedOut = /timeout|timed out/i.test(message);
    const stderr = bounded(message, limit);
    return {
      ok: false, command, serial, exitCode: null, timedOut,
      stdout: '', stderr: stderr.text,
      isStdoutTruncated: false, isStderrTruncated: stderr.clipped, complete: !stderr.clipped,
      error: timedOut ? `adb command timed out: ${stderr.text}` : `adb process failed: ${stderr.text}`,
    };
  }
}

export function runAdb(argvTail: string[], serial: string, options: RunOptions): Promise<AdbResult> {
  const adbPath = options.adbPath ?? defaultAdbPath;
  return runAdbCommand([adbPath, '-s', serial, ...argvTail], serial, options);
}

export function listAdbDevices(options: Omit<RunOptions, 'timeoutMs'> = {}): Promise<AdbResult> {
  const adbPath = options.adbPath ?? defaultAdbPath;
  return runAdbCommand([adbPath, 'devices', '-l'], '', { ...options, timeoutMs: 10_000 });
}

export function runAdbDiagnostic(argvTail: string[], serial: string, options: Omit<RunOptions, 'timeoutMs'> = {}): Promise<AdbResult> {
  return runAdb(argvTail, serial, { ...options, timeoutMs: 10_000 });
}

export function runAdbInstall(apkPath: string, serial: string, options: Omit<RunOptions, 'timeoutMs'> = {}): Promise<AdbResult> {
  return runAdb(['install', '-r', apkPath], serial, { ...options, timeoutMs: 120_000 });
}
