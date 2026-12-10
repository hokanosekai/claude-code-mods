import { redact } from './redact';
import { runAdbDiagnostic, type RunResult } from './adb';
import { requirePackage, type LogLevel } from './diagnostics';
import { beginWait, endWait, totalElapsed, waitFields, waitKey } from './waits';

type LogResult = RunResult;
export type LogcatRun = (argv: string[], serial: string) => Promise<LogResult>;
type SpawnItem = string | { stream?: 'stdout' | 'stderr'; text?: string; stdout?: string; stderr?: string; data?: string; code?: number | null; signal?: string | null };
export type LogcatSpawn = (argv: string[]) => AsyncIterable<SpawnItem>;
type SpawnIterator = AsyncIterator<SpawnItem> & { return?: () => Promise<IteratorResult<SpawnItem>> };
export type LogPriority = LogLevel;
const priorityRank: Record<LogPriority, number> = { V: 0, D: 1, I: 2, W: 3, E: 4, F: 5 };
const logcatSdkCache = new Map<string, number>();

export function parseThreadtimePriority(line: string): LogPriority | null {
  const match = line.match(/^\S+\s+\S+\s+\d+\s+\d+\s+([VDIWEF])\s/);
  return (match?.[1] as LogPriority | undefined) ?? null;
}

export const FILTERSPEC_PATTERN = /^(?:[\w.$-]+|\*):[VDIWEFS]$/;

export function validateFilterspecs(specs: readonly string[]): void {
  if (specs.length > 16) throw new Error('16 logcat filterspecs at most.');
  for (const spec of specs) {
    if (typeof spec !== 'string' || spec.length > 80 || !FILTERSPEC_PATTERN.test(spec)) throw new Error(`Invalid logcat filterspec: ${String(spec)} (form TAG:LEVEL, for example MyApp:V or *:S).`);
  }
}

/** Tags named by a filterspec list, `*` excluded, for a local tag filter. */
export function filterspecTags(specs: readonly string[]): string[] {
  return specs.map((spec) => spec.split(':')[0] ?? '').filter((tag) => tag && tag !== '*');
}

/**
 * Polls the snapshot until a line matches `pattern` or the budget runs out. Replaces the
 * `until adb logcat -d | grep -q …; do sleep …; done` loops of the dev sessions.
 */
export async function logcatWait(
  serial: string,
  packageName: string,
  pattern: string,
  options: { timeoutMs?: number; intervalMs?: number; level?: LogPriority; filterspecs?: string[]; pidFilter?: boolean; outputMaxChars?: number; lines?: number; sleepBudgetMs?: number; now?: () => number },
  run: LogcatRun,
  sleep: (ms: number) => Promise<void>,
): Promise<{ ok: boolean; serial: string; package: string; message: string; matches?: string[]; elapsedMs: number; totalElapsedMs: number; polls: number; timedOut?: boolean; pending: boolean; total?: number; found?: boolean }> {
  let regex: RegExp;
  try { regex = new RegExp(pattern); } catch { throw new Error(`Invalid pattern: ${pattern}`); }
  const timeoutMs = Math.min(120_000, Math.max(500, options.timeoutMs ?? 30_000));
  const intervalMs = Math.min(10_000, Math.max(500, options.intervalMs ?? 1500));
  const outputMaxChars = Math.max(1, options.outputMaxChars ?? 8000);
  const sleepBudget = Math.max(500, options.sleepBudgetMs ?? 8000);
  const now = options.now ?? (() => Date.now());
  const ticket = beginWait(waitKey(['logcat_wait', serial, packageName, pattern, options.filterspecs ?? []]), now());
  let elapsed = 0;
  let slept = 0;
  let polls = 0;
  let lastError = '';
  while (true) {
    polls++;
    try {
      const snapshot = await snapshotLogcat(serial, packageName, options.lines ?? 2000, run, 5000, 4 * 1024 * 1024, options.level ?? 'V', '', options.filterspecs ?? [], options.pidFilter ?? true);
      const matches = snapshot.lines.split('\n').filter((line) => regex.test(line));
      if (matches.length) {
        // Keep the most recent whole lines that fit the budget, never a line cut in the middle.
        const kept: string[] = [];
        let used = 0;
        for (let index = matches.length - 1; index >= 0; index -= 1) {
          if (used + (matches[index] ?? '').length + 1 > outputMaxChars && kept.length) break;
          kept.unshift(matches[index] ?? '');
          used += (matches[index] ?? '').length + 1;
        }
        endWait(ticket);
        return { ok: true, serial, package: packageName, message: `${matches.length} line(s) matching /${pattern}/ after ${totalElapsed(ticket, now())} ms${kept.length < matches.length ? `, last ${kept.length} returned` : ''}.`, matches: kept, ...waitFields(ticket, now(), elapsed, false), polls, total: matches.length, found: true };
      }
    } catch (error) {
      // The app may not be running yet (no PID): keep waiting until the budget ends.
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (totalElapsed(ticket, now()) + intervalMs > timeoutMs) break;
    if (slept + intervalMs > sleepBudget) {
      // The hook's 10 s budget pays for every sleep: hand back, the model calls again with the same arguments.
      return { ok: true, serial, package: packageName, message: `Still no line for /${pattern}/ after ${totalElapsed(ticket, now())} ms in total. Call adb_logcat_wait again with the same arguments to continue.`, ...waitFields(ticket, now(), elapsed, true), polls, found: false };
    }
    await sleep(intervalMs);
    slept += intervalMs;
    elapsed += intervalMs;
  }
  endWait(ticket);
  return { ok: false, serial, package: packageName, message: `No line for /${pattern}/ after ${timeoutMs} ms${lastError ? ` (${redact(lastError)})` : ''}.`, ...waitFields(ticket, now(), elapsed, false), polls, timedOut: true, found: false };
}

export function parseThreadtimeTag(line: string): string | null {
  return line.match(/^\S+\s+\S+\s+\d+\s+\d+\s+[VDIWEF]\s+([^:]+):/)?.[1]?.trim() ?? null;
}

export function appendBoundedLogcatLine(buffer: string[], line: string, limit = 500): void {
  buffer.push(line);
  if (buffer.length > limit) buffer.splice(0, buffer.length - limit);
}

function isAtLeastPriority(line: string, level: LogPriority): boolean {
  const priority = parseThreadtimePriority(line);
  return priority !== null && priorityRank[priority] >= priorityRank[level];
}

export function parseThreadtimePid(input: string, pid: string, level: LogPriority = 'V'): string {
  if (!(level in priorityRank)) throw new Error(`Niveau logcat invalide: ${String(level)}.`);
  return input.split(/\r?\n/).filter((line) => {
    const match = line.match(/^\S+\s+\S+\s+(\d+)\s+\d+\s+[VDIWEF]\s/);
    return match?.[1] === pid && isAtLeastPriority(line, level);
  }).join('\n');
}

export async function snapshotLogcat(
  serial: string,
  packageName: string,
  requestedLines: number,
  run: LogcatRun = (argv, target) => runAdbDiagnostic(argv, target, { outputMaxChars: 4 * 1024 * 1024 }),
  configuredMax = 200,
  outputMaxChars = 8000,
  level: LogPriority = 'V',
  tag = '',
  filterspecs: string[] = [],
  pidFilter = true,
): Promise<{ serial: string; package: string; pid: string; lines: string; partial: boolean; coveredFrom?: string | null; note?: string }> {
  if (!(level in priorityRank)) throw new Error(`Niveau logcat invalide: ${String(level)}.`);
  if (tag && (tag.length > 80 || !/^[A-Za-z0-9_.-]+$/.test(tag))) throw new Error('The logcat tag must contain 1 to 80 alphanumeric characters, dots, dashes or underscores.');
  validateFilterspecs(filterspecs);
  packageName = requirePackage({ package: packageName }, '');
  const pidResult = await run(['shell', 'pidof', packageName], serial);
  if (!pidResult.ok) throw new Error(pidResult.error ?? `Cannot resolve the PID of ${packageName}.`);
  let pid = pidResult.stdout.trim().split(/\s+/)[0];
  if (!pid) throw new Error(`No running process for ${packageName}.`);
  const lineCount = Math.max(1, Math.min(5000, configuredMax, Number.isFinite(requestedLines) ? Math.floor(requestedLines) : configuredMax));
  let apiLevel = logcatSdkCache.get(serial);
  if (apiLevel === undefined) {
    const sdk = await run(['shell', 'getprop', 'ro.build.version.sdk'], serial);
    if (!sdk.ok) throw new Error([sdk.error, sdk.stderr].filter(Boolean).join(': ') || 'Cannot read the Android version.');
    apiLevel = Number.parseInt(sdk.stdout.trim(), 10) || 0;
    logcatSdkCache.set(serial, apiLevel);
  }
  const read = async (targetPid: string, includePidFilter: boolean, count: number) => {
    const argv = ['logcat', '-v', 'threadtime', '-d'];
    if (includePidFilter && pidFilter) argv.push(`--pid=${targetPid}`);
    // `-t N` takes the last N lines of the buffer BEFORE the tag filter applies (verified on Android 13:
    // `logcat -d -t 10 -s Rare:V` prints nothing), so the device reads a wide tail and the cut to
    // `count` happens locally after filtering.
    argv.push('-t', String(Math.max(count, 2000)));
    // Device-side filterspecs (TAG:LEVEL ... *:S) keep native tags without a PID of their own.
    if (filterspecs.length) argv.push('-s', ...filterspecs);
    return run(argv, serial);
  };
  let result = await read(pid, apiLevel >= 24, lineCount);
  if (!result.ok) throw new Error(result.error ?? `logcat failed: ${result.stderr}`);
  const filter = (raw: string, targetPid: string) => raw.split(/\r?\n/).filter((line) => {
    const pidMatch = line.match(/^\S+\s+\S+\s+(\d+)\s+\d+\s+[VDIWEF]\s/);
    return (!pidFilter || pidMatch?.[1] === targetPid) && isAtLeastPriority(line, level) && (!tag || parseThreadtimeTag(line) === tag);
  }).join('\n');
  let projectedRaw = filter(result.stdout, pid);
  if (!projectedRaw && pidFilter) {
    const refreshedPidResult = await run(['shell', 'pidof', packageName], serial);
    const refreshedPid = refreshedPidResult.ok ? refreshedPidResult.stdout.trim().split(/\s+/)[0] : '';
    if (refreshedPid && refreshedPid !== pid) {
      pid = refreshedPid;
      result = await read(pid, apiLevel >= 24, lineCount);
      if (!result.ok) throw new Error(result.error ?? `logcat failed: ${result.stderr}`);
      projectedRaw = filter(result.stdout, pid);
    }
    if (!projectedRaw) {
      result = await read(pid, false, Math.max(lineCount, 5000));
      if (!result.ok) throw new Error(result.error ?? `logcat failed: ${result.stderr}`);
      projectedRaw = filter(result.stdout, pid);
    }
  }
  const projected = redact(projectedRaw.split('\n').slice(-lineCount).join('\n'));
  const engineTruncated = Boolean((result as LogResult & { isStdoutTruncated?: boolean }).isStdoutTruncated);
  // An empty result says what window the device tail covered, so a rotated buffer is told from a wrong filter.
  const oldest = result.stdout.split(/\r?\n/).find((line) => /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(line))?.slice(0, 18);
  return { serial, package: packageName, pid, lines: projected.slice(0, outputMaxChars), partial: engineTruncated || projected.length > outputMaxChars, ...(projected ? {} : { coveredFrom: oldest ?? null, note: 'No line kept in the tail that was read; coveredFrom is the oldest line of that tail.' }) };
}

export type LogcatStream = {
  argv: string[];
  readNext(): Promise<boolean>;
  refreshPid(): Promise<boolean>;
  close(): Promise<void>;
  closed: boolean;
};

type StreamOptions = {
  getPid: () => Promise<string | null>;
  spawn?: LogcatSpawn;
  onLine: (line: string) => void;
  adbPath?: string;
  level?: LogPriority;
};

function itemText(item: SpawnItem): string {
  if (typeof item === 'string') return item;
  if (item.stream) return item.stream === 'stdout' ? item.text ?? '' : '';
  return item.stdout ?? item.data ?? item.text ?? '';
}

export async function startLogcatStream(
  serial: string,
  packageName: string,
  apiLevel: number,
  options: StreamOptions,
): Promise<LogcatStream> {
  packageName = requirePackage({ package: packageName }, '');
  const spawn: LogcatSpawn = options.spawn ?? (() => { throw new Error('ADB process stream is not configured.'); });
  const level = options.level ?? 'V';
  if (!(level in priorityRank)) throw new Error(`Niveau logcat invalide: ${String(level)}.`);
  let pid = await options.getPid();
  let iterator: SpawnIterator | null = null;
  let closed = false;
  let carry = '';
  let argv: string[] = [];
  let generation = 0;
  let reader: Promise<boolean> | null = null;

  const open = async () => {
    if (!pid) { iterator = null; return; }
    argv = [options.adbPath ?? 'adb', '-s', serial, 'logcat', '-v', 'threadtime'];
    if (apiLevel >= 24) argv.push(`--pid=${pid}`);
    const spawned = spawn(argv);
    iterator = spawned[Symbol.asyncIterator]() as SpawnIterator;
  };
  await open();

  const stream: LogcatStream = {
    get argv() { return argv; },
    get closed() { return closed; },
    async refreshPid() {
      if (closed) return false;
      const requestedGeneration = generation;
      const nextPid = await options.getPid();
      if (closed || requestedGeneration !== generation || (nextPid === pid && (iterator || !nextPid))) return false;
      generation++;
      const current = iterator;
      iterator = null;
      if (current?.return) void current.return().catch(() => {});
      pid = nextPid;
      carry = '';
      if (pid) await open();
      return true;
    },
    async readNext() {
      if (reader) return reader;
      reader = (async (): Promise<boolean> => {
        while (!closed) {
          if (!iterator) {
            const currentGeneration = generation;
            const nextPid = await options.getPid();
            if (closed || currentGeneration !== generation) return false;
            if (!nextPid) return false;
            pid = nextPid;
            await open();
          }
          const current = iterator;
          if (!current) return false;
          const currentGeneration = generation;
          const next = await current.next();
          if (closed || currentGeneration !== generation || current !== iterator) return !closed;
          if (next.done) {
            if (carry.trim()) {
              for (const row of carry.split(/\r?\n/)) {
                const matches = (apiLevel >= 24 || parseThreadtimePid(row, pid ?? '') === row) && isAtLeastPriority(row, level);
                if (row.trim() && matches) options.onLine(redact(row));
              }
              carry = '';
            }
            iterator = null;
            const oldPid = pid;
            const nextPid = await options.getPid();
            if (closed || currentGeneration !== generation) return false;
            if (!nextPid) return false;
            pid = nextPid;
            // The child exited while the app kept its PID: adb itself ended (bad flag, device gone).
            // Hand back to the caller instead of respawning in a tight loop; the pane tick (10 s) and the
            // follow tool (1 s sleep) retry through refreshPid.
            if (oldPid === pid) return false;
            await open();
            continue;
          }
          carry += itemText(next.value);
          const rows = carry.split(/\r?\n/);
          carry = rows.pop() ?? '';
          for (const row of rows) {
            if (!row.trim()) continue;
            const matches = (apiLevel >= 24 || parseThreadtimePid(row, pid ?? '') === row) && isAtLeastPriority(row, level);
            if (matches) options.onLine(redact(row));
          }
          return true;
        }
        return false;
      })().finally(() => { reader = null; });
      return reader;
    },
    async close() {
      if (closed) return;
      closed = true;
      generation++;
      const current = iterator;
      iterator = null;
      if (current?.return) void current.return().catch(() => {});
    },
  };
  return stream;
}

export async function closeLogcatStream(stream: LogcatStream | null | undefined): Promise<void> {
  if (stream) await stream.close();
}

export function createLogcatFollowController() {
  let stream: LogcatStream | null = null;
  let rows: string[] = [];
  return {
    get stream() { return stream; },
    async start(create: (onLine: (line: string) => void) => Promise<LogcatStream>, tags: readonly string[] = []) {
      if (stream) await closeLogcatStream(stream);
      stream = null;
      rows = [];
      const wanted = new Set(tags.filter(Boolean));
      const candidate = await create((line) => {
        if (wanted.size === 0 || wanted.has(parseThreadtimeTag(line) ?? '')) appendBoundedLogcatLine(rows, line);
      });
      stream = candidate;
      return candidate;
    },
    read(count = 100) {
      const bounded = Math.max(1, Math.min(500, Math.floor(count) || 100));
      return { active: Boolean(stream && !stream.closed), lines: rows.slice(-bounded).join('\n'), count: Math.min(bounded, rows.length) };
    },
    async stop() {
      const current = stream;
      const stopped = Boolean(current && !current.closed);
      stream = null;
      if (current) await closeLogcatStream(current);
      return { active: false, stopped, bufferedLines: rows.length };
    },
  };
}
