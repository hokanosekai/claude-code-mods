import type { EngineInterface, Register } from 'claude-code';
import { approvalKey } from './approval';
type GuardDecision =
  | { kind: 'unrelated' }
  | { kind: 'allow'; binary: 'adb'; serial?: string }
  | { kind: 'deny'; binary: 'adb' | 'fastboot'; reason: string; serial?: string }
  | { kind: 'confirm'; binary: 'adb'; serial?: string; forceStop: boolean; requiresSerial: boolean; target?: string; packageName?: string; reason: string };

type Tokenized = { words: string[]; hasSeparator: boolean; ambiguous: boolean; hasGlob: boolean; globIndexes: number[] };

/** Element of a list, empty string when out of range (the list is indexed under noUncheckedIndexedAccess). */
function w(list: readonly string[], index: number): string {
  return list[index] ?? '';
}
const serialRef = { plugin: 'android-adb', key: 'serial' } as const;
const forceStopApprovalRef = { plugin: 'android-adb', key: 'forceStopApproved' } as const;

function tokenize(command: string): Tokenized {
  const words: string[] = [];
  let word = '';
  let active = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasSeparator = false;
  let ambiguous = false;
  let hasGlob = false;
  const globIndexes: number[] = [];
  let wordHasGlob = false;

  for (let i = 0; i < command.length; i += 1) {
    const char = command[i] ?? '';
    const next = command[i + 1] ?? '';
    if (escaped) {
      word += char;
      active = true;
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      active = true;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      active = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else {
        if (char === '$' || char === '`') ambiguous = true;
        word += char;
      }
      active = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      active = true;
      continue;
    }
    if (char === '$' || char === '`') {
      ambiguous = true;
      if (char === '$' && next === '(') hasSeparator = true;
      word += char;
      active = true;
      continue;
    }
    if ('*?[]{}'.includes(char)) { hasGlob = true; wordHasGlob = true; }
    // no '\r' string literal: the mod catalogue's UI scanner flags control characters in strings
    if (char === ';' || char === '|' || char === '\n' || char.charCodeAt(0) === 13) {
      hasSeparator = true;
      if (active) { words.push(word); if (wordHasGlob) globIndexes.push(words.length - 1); }
      words.push(char === '|' && next === '|' ? '||' : char);
      if (char === '|' && next === '|') i += 1;
      word = '';
      active = false;
      wordHasGlob = false;
      continue;
    }
    if (char === '&' && next === '&') {
      hasSeparator = true;
      if (active) { words.push(word); if (wordHasGlob) globIndexes.push(words.length - 1); }
      words.push('&&');
      word = '';
      active = false;
      wordHasGlob = false;
      i += 1;
      continue;
    }
    if (char === '>' || char === '<' || char === '&' || char === '{' || char === '}') {
      ambiguous = true;
      active = true;
      word += char;
      continue;
    }
    if (/\s/.test(char)) {
      if (active) { words.push(word); if (wordHasGlob) globIndexes.push(words.length - 1); }
      word = '';
      active = false;
      wordHasGlob = false;
      continue;
    }
    word += char;
    active = true;
  }
  if (escaped || quote) ambiguous = true;
  if (active) { words.push(word); if (wordHasGlob) globIndexes.push(words.length - 1); }
  return { words, hasSeparator, ambiguous, hasGlob, globIndexes };
}

function basename(token: string): string {
  return token.split('/').at(-1) ?? token;
}

function commandIndex(words: string[]): number {
  let index = 0;
  while (index < words.length) {
    const wrapper = basename(w(words, index));
    if (wrapper === 'timeout') {
      index += 1;
      while (index < words.length && w(words, index).startsWith('-')) {
        const option = w(words, index);
        if (['--foreground', '--preserve-status', '--verbose'].includes(option) || /^--(?:signal|kill-after)=/.test(option)) { index += 1; continue; }
        if (['-s', '--signal', '-k', '--kill-after'].includes(option)) { index += 2; continue; }
        break;
      }
      index += 1; // duration
      continue;
    }
    if (wrapper === 'env') {
      if (['-S', '--split-string'].includes(w(words, index + 1)) || /^-S.+$/s.test(words[index + 1] ?? '') || /^--split-string=/.test(words[index + 1] ?? '')) return index;
      index += 1;
      while (index < words.length) {
        if (/^[A-Za-z_][A-Za-z0-9_]*=[^$`]*$/.test(w(words, index))) { index += 1; continue; }
        if (['-i', '--ignore-environment', '-0', '--null'].includes(w(words, index))) { index += 1; continue; }
        if (w(words, index) === '--') { index += 1; break; }
        if (['-u', '--unset', '-C', '--chdir', '-S', '--split-string'].includes(w(words, index))) { index += 2; continue; }
        if (['--unset', '--chdir', '--split-string', '--argv0'].includes(w(words, index))) { index += 2; continue; }
        if (/^--(?:unset|chdir|split-string|argv0)=/.test(w(words, index))) { index += 1; continue; }
        break;
      }
      continue;
    }
    if (wrapper === 'nice') {
      index += 1;
      if (['-n', '--adjustment'].includes(w(words, index))) index += 2;
      else if (/^--adjustment=/.test(words[index] ?? '')) index += 1;
      else if (/^-\d+$/.test(words[index] ?? '')) index += 1;
      continue;
    }
    if (wrapper === 'time') {
      index += 1;
      while (['-p', '--portability', '-v'].includes(w(words, index)) || ['-f', '--format', '-o', '--output'].includes(w(words, index))) {
        index += ['-f', '--format', '-o', '--output'].includes(w(words, index)) ? 2 : 1;
      }
      continue;
    }
    if (wrapper === 'command') { index += 1; if (w(words, index) === '-p') index += 1; continue; }
    if (wrapper === 'nohup') { index += 1; continue; }
    if (wrapper === 'sudo') {
      index += 1;
      while (index < words.length) {
        const option = w(words, index);
        if (['-E', '-H', '-n', '-S', '-k', '-K', '-b', '-s', '-i', '-P', '--login', '--non-interactive', '--set-home', '--preserve-env'].includes(option) || /^--preserve-env=/.test(option)) { index += 1; continue; }
        if (['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir', '--role', '--type', '--command-timeout'].includes(option)) { index += 2; continue; }
        if (/^-(?:u|g|h|p|C|D).+/.test(option) || /^--(?:user|group|host|prompt|chdir|role|type|command-timeout)=/.test(option)) { index += 1; continue; }
        break;
      }
      continue;
    }
    if (wrapper === 'doas') {
      index += 1;
      if (w(words, index) === '--') { index += 1; continue; }
      while (['-u', '-C'].includes(w(words, index))) index += 2;
      while (['-n', '-s'].includes(w(words, index))) index += 1;
      if (w(words, index) === '--') index += 1;
      continue;
    }
    if (wrapper === 'pkexec') { index += 1; continue; }
    return index;
  }
  return index;
}

function fail(binary: 'adb' | 'fastboot', reason: string, serial?: string): GuardDecision {
  return { kind: 'deny', binary, reason, ...(serial ? { serial } : {}) };
}

function isLogcatFilterspec(value: string): boolean {
  return /^(?:[\w.$]+|\*):[VDIWEFS]$/.test(value);
}

function hasOnlyLogcatFilterspecGlobs(parsed: Tokenized, executableIndex: number): boolean {
  if (parsed.globIndexes.length === 0 || parsed.globIndexes.some((index) => index <= executableIndex)) return false;
  let index = executableIndex + 1;
  while (index < parsed.words.length) {
    const flag = w(parsed.words, index);
    if (['-s', '-t', '-H', '-P', '-L'].includes(flag)) { index += 2; continue; }
    if (['-d', '-e'].includes(flag)) { index += 1; continue; }
    break;
  }
  if (parsed.words[index]?.toLowerCase() !== 'logcat') return false;
  const args = parsed.words.slice(index + 1);
  if (!args.includes('-d')) return false;
  return parsed.globIndexes.every((globIndex) => globIndex > index + 1 && isLogcatFilterspec(w(parsed.words, globIndex)));
}

function parseAdbInvocation(words: string[], executableIndex: number): GuardDecision {
  const binary = basename(w(words, executableIndex));
  if (binary === 'fastboot') return fail('fastboot', 'Every fastboot command is refused.');
  if (/[$*?\[\]{}]/.test(w(words, executableIndex))) return fail('adb', 'Ambiguous adb path.');

  let index = executableIndex + 1;
  let serial: string | undefined;
  while (index < words.length) {
    const flag = w(words, index);
    if (flag === '-s' || flag === '-t' || flag === '-H' || flag === '-P' || flag === '-L') {
      if (!w(words, index + 1) || w(words, index + 1).startsWith('-')) return fail('adb', `Missing argument for ${flag}.`, serial);
      if (flag === '-s') serial = w(words, index + 1);
      index += 2;
      continue;
    }
    if (flag === '-d' || flag === '-e') { index += 1; continue; }
    if (flag.startsWith('-')) return fail('adb', `Unknown global adb option: ${flag}.`, serial);
    break;
  }
  const subcommand = w(words, index);
  if (!subcommand) return fail('adb', 'Missing adb subcommand.', serial);
  const args = words.slice(index + 1);
  const lower = subcommand.toLowerCase();
  if (lower === 'reboot' || lower.startsWith('reboot-') || lower === 'root' || lower === 'disable-verity' || lower === 'remount' || lower === 'uninstall') {
    return fail('adb', `adb ${subcommand} is not allowed.`, serial);
  }
  if (lower === 'wait-for-device') return fail('adb', 'adb wait-for-device is refused because it can block: use adb_wait_device (bounded).', serial);
  if (lower === 'logcat') {
    if (args.includes('-c') || args.includes('--clear')) {
      if (args.some((arg) => !['-c', '--clear', '-b'].includes(arg) && !/^[\w.-]+$/.test(arg))) return fail('adb', 'Ambiguous options with logcat -c.', serial);
      return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: true, reason: 'clear the logcat buffer', ...(serial ? { serial } : {}) };
    }
    if (!args.includes('-d')) return fail('adb', 'add -d, or use adb_logcat / adb_logcat_follow.', serial);
    if (args.some((arg) => ['-G', '--set-buffer-size', '-f', '--file'].includes(arg))) {
      return fail('adb', 'This logcat option changes the buffers or writes a file and is not allowed.', serial);
    }
    for (let optionIndex = 0; optionIndex < args.length; optionIndex += 1) {
      const option = w(args, optionIndex);
      if (option === '-d') continue;
      if (['-t', '-T', '-b', '-v', '-e', '-m'].includes(option)) {
        if (!w(args, optionIndex + 1) || w(args, optionIndex + 1).startsWith('-')) return fail('adb', `Missing logcat argument for ${option}.`, serial);
        optionIndex += 1;
        continue;
      }
      if (option === '-s') continue; // Remaining positional values are tag filters.
      if (option.startsWith('--pid=')) continue;
      if (option === '--pid') {
        if (!w(args, optionIndex + 1)) return fail('adb', 'Missing logcat argument for --pid.', serial);
        optionIndex += 1;
        continue;
      }
      if (option.startsWith('-')) return fail('adb', `Unclassified logcat option: ${option}.`, serial);
      if (!isLogcatFilterspec(option)) return fail('adb', `Unrecognized logcat argument: ${option}.`, serial);
    }
    return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
  }
  if (lower === 'devices') return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
  if (lower === 'shell') {
    let shellIndex = 0;
    while (['-t', '-n', '-T'].includes(w(args, shellIndex))) shellIndex += 1;
    const remoteCommand = tokenize(args.slice(shellIndex).join(' '));
    if (remoteCommand.ambiguous || remoteCommand.hasSeparator) return fail('adb', 'Ambiguous adb shell command, refused for safety.', serial);
    const shellCommand = remoteCommand.words[0];
    const shellArgs = remoteCommand.words.slice(1);
    if (!shellCommand) return fail('adb', 'adb shell without a command is refused.', serial);
    if (shellCommand.startsWith('-')) return fail('adb', `Unknown adb shell option: ${shellCommand}.`, serial);
    const shellName = basename(shellCommand).toLowerCase();
    if (shellName === 'input') {
      return fail('adb', 'adb shell input is not allowed: use adb_tap_element, adb_tap, adb_key, adb_swipe or adb_input_text (the approval can be kept for the session).', serial);
    }
    if (shellName === 'su' || shellName === 'rm' || shellName.startsWith('reboot')) {
      return fail('adb', `adb shell ${shellCommand} is not allowed.`, serial);
    }
    if (shellName === 'svc' || shellName === 'wm' || (shellName === 'cmd' && (shellArgs[0] ?? '').toLowerCase() === 'window')) {
      const tool = shellName === 'svc' && ['wifi', 'data', 'nfc', 'bluetooth'].includes((shellArgs[0] ?? '').toLowerCase()) ? 'adb_set_connectivity' : 'adb_set_screen';
      return fail('adb', `adb shell ${shellCommand}${shellArgs[0] ? ` ${shellArgs[0]}` : ''} is not allowed: use ${tool}, which restores the initial state at the end of the session.`, serial);
    }
    if (shellName === 'screenrecord') {
      return fail('adb', 'adb shell screenrecord is not allowed: use adb_screenrecord (blocking) or adb_screenrecord_start / adb_screenrecord_stop, which check the foreground app, copy the MP4 and clean up the device (without a screenrecord binary on the device: adb_scrcpy_record).', serial);
    }
    if (shellName === 'am' && (shellArgs[0] ?? '').toLowerCase() === 'broadcast' && shellArgs.some((arg) => arg.toLowerCase().startsWith('com.android.systemui.demo'))) {
      return fail('adb', 'com.android.systemui.demo broadcasts are not allowed: use adb_demo_mode (enter / exit), which restores sysui_demo_allowed.', serial);
    }
    if (shellName === 'pm' && ['clear', 'uninstall'].includes((shellArgs[0] ?? '').toLowerCase())) {
      return fail('adb', `adb shell pm ${shellArgs[0]} is not allowed.`, serial);
    }
    if (shellName === 'settings' && ['put', 'delete', 'reset'].includes((shellArgs[0] ?? '').toLowerCase())) {
      const demo = shellArgs.some((arg) => arg.toLowerCase() === 'sysui_demo_allowed');
      return fail('adb', `adb shell settings ${shellArgs[0]} is not allowed: ${demo ? 'use adb_demo_mode (demo status bar), which restores sysui_demo_allowed' : 'use adb_set_screen (rotation, screen on), which restores the initial state'} at the end of the session.`, serial);
    }
    if (shellName === 'settings' && (shellArgs[0] ?? '').toLowerCase() === 'get') return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
    if (shellName === 'top' && !shellArgs.includes('-n')) return fail('adb', 'adb shell top without -n is refused because it can block.', serial);
    if (shellName === 'dumpsys') {
      const mutatingDumpsysCommands = new Set([
        '--reset', '--clear', 'set', 'reset', 'unplug', 'force-idle', 'unforce', 'step',
        'whitelist', 'tempwhitelist', 'enable', 'disable', 'kill', 'hang', 'send-trim-memory',
        'dumpheap', 'force-suspend', 'set-mode', 'set-adaptive-power-saver-enabled',
        'set-fixed-performance-mode-enabled', 'set-user-inactive', 'set-low-power-standby-active',
      ]);
      if (shellArgs.some((arg) => mutatingDumpsysCommands.has(arg.toLowerCase()))) {
        return fail('adb', 'This dumpsys subcommand changes the device and is not allowed.', serial);
      }
      if (shellArgs[0] === 'deviceidle' && shellArgs.length > 1) return fail('adb', 'dumpsys deviceidle actions are not allowed.', serial);
      return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
    }
    if (shellName === 'getprop' || shellName === 'pidof') return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
    if (shellName === 'cmd' && (shellArgs[0] ?? '').toLowerCase() === 'package' && (shellArgs[1] ?? '').toLowerCase() === 'resolve-activity') {
      return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
    }
    const forcePackage = shellName === 'am' && (shellArgs[0] ?? '').toLowerCase() === 'force-stop' ? (shellArgs.slice(1).find((arg) => !arg.startsWith('-')) ?? '') : '';
    const forceStop = forcePackage !== '';
    return { kind: 'confirm', binary: 'adb', forceStop, ...(forceStop ? { packageName: forcePackage } : {}), requiresSerial: true, reason: forceStop ? 'stop the application' : `run adb shell ${shellCommand}`, ...(serial ? { serial } : {}) };
  }
  if (lower === 'exec-out' && w(args, 0) === 'screencap') {
    if (args.length > 2 || (args.length === 2 && w(args, 1) !== '-p')) return fail('adb', 'Only standard screencap captures are allowed: adb_capture_screen writes the PNG and its reduced version for you.', serial);
    return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
  }
  if (lower === 'exec-out' && w(args, 0) === 'uiautomator' && w(args, 1) === 'dump') {
    if (w(args, 2) === '/dev/tty' && args.length === 3) return { kind: 'allow', binary: 'adb', ...(serial ? { serial } : {}) };
    return fail('adb', 'Only the uiautomator dump to /dev/tty is allowed: adb_get_ui_tree (filter) and adb_tap_element read the tree for you.', serial);
  }
  if (lower === 'exec-out' && w(args, 0) === 'run-as') {
    return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: true, reason: `run adb exec-out run-as (adb_pull_app_file copies private files, SQLite database and -wal included)`, ...(serial ? { serial } : {}) };
  }
  if (lower === 'install' || lower === 'pull' || lower === 'push' || lower === 'forward' || lower === 'reverse') {
    return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: true, reason: `run adb ${subcommand}`, ...(serial ? { serial } : {}) };
  }
  if (['connect', 'disconnect', 'pair', 'tcpip', 'usb', 'kill-server', 'start-server'].includes(lower)) {
    const requiresSerial = lower === 'tcpip' || lower === 'usb';
    const target = lower === 'disconnect'
      ? (args[0] ?? 'all connected devices (no serial given)')
      : lower === 'connect' || lower === 'pair' ? w(args, 0) : undefined;
    return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial, ...(target ? { target } : {}), reason: `run adb ${subcommand}`, ...(serial ? { serial } : {}) };
  }
  return fail('adb', `Unclassified adb command: ${subcommand}.`, serial);
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'csh', 'tcsh', 'mksh', 'yash']);
const PLAIN_PROGRAMS = new Set(['echo', 'printf', 'cat', 'head', 'tail', 'ls', 'wc', 'sort', 'uniq', 'cut', 'tr', 'stat', 'file', 'which', 'type', 'whereis', 'grep', 'egrep', 'fgrep']);
/** Package managers, plain only with a verb that installs, searches or shows: `apt install fastboot`. */
const INSTALLERS = new Set(['apt', 'apt-get', 'aptitude', 'dnf', 'yum', 'brew', 'pacman', 'yay', 'paru']);
const INSTALLER_VERBS = new Set(['install', 'search', 'info', 'show', 'list', 'remove', 'uninstall', 'update', 'upgrade', 'add', '-S', '-Ss', '-Si', '-Sy', '-Syu', '-Q', '-Qs', '-Qi', '-R', '-Rs']);
/** An argument right after these is a message or a pattern, not a program. */
const TEXT_FLAGS = new Set(['-name', '-iname', '-path', '-m', '--message', '-am', '-e', '--regexp', '-S', '-G', '--grep', '--author', '--pickaxe-regex']);
/** Programs that run the command that follows them, possibly with arguments they add themselves. */
const EXEC_WRAPPERS = new Set(['xargs', 'watch', 'parallel', 'stdbuf', 'setsid', 'ionice', 'chrt', 'taskset', 'flock', 'strace', 'ltrace', 'unbuffer', 'runuser', 'su', 'exec', 'find', 'busybox', 'chroot', 'firejail', 'bwrap', 'systemd-run', 'ssh', 'script', 'nsenter', 'unshare', 'proxychains', 'torsocks']);
/** Interpreters whose inline code can start any program. */
const INLINE_INTERPRETERS = new Set(['eval', 'python', 'python3', 'node', 'bun', 'deno', 'perl', 'ruby', 'php', 'lua', 'awk', 'gawk', 'osascript']);
const ADB_WORDS = new Set(['devices', 'shell', 'reboot', 'reboot-bootloader', 'install', 'install-multiple', 'uninstall', 'push', 'pull', 'logcat', 'kill-server', 'start-server', 'connect', 'disconnect', 'pair', 'root', 'unroot', 'remount', 'disable-verity', 'enable-verity', 'wait-for-device', 'exec-out', 'exec-in', 'forward', 'reverse', 'tcpip', 'usb', 'sideload', 'bugreport', 'backup', 'restore', 'emu', 'get-state', 'get-serialno', 'jdwp', 'mdns', 'flash', 'erase', 'oem', 'flashing', 'boot', 'getvar', 'format', 'reboot-recovery', '-s', '-d', '-e', '-t', '-H', '-P', '-L', 'version', 'help']);
let guardDepth = 0;

/** The inline command of `sh -c <cmd>` (flags like -lc accepted), or null when the shell is not given one. */
function shellInlineCommand(words: string[], shellIndex: number): string | null {
  for (let index = shellIndex + 1; index < words.length; index += 1) {
    const word = w(words, index);
    if (word === '--' || !/^[-+]/.test(word)) return null; // the first operand is a script
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(word)) return words[index + 1] ?? null;
    if (['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(word)) index += 1; // options that take a value
  }
  return null;
}

/** Every later word that holds whitespace and names a device tool is a command line in quotes (`xargs sh -c '...'`, `watch '...'`): classify it. */
function classifyQuotedPayloads(words: string[], from: number): GuardDecision {
  let strictest: GuardDecision = { kind: 'unrelated' };
  for (let index = from + 1; index < words.length; index += 1) {
    const word = w(words, index);
    if (!/\s/.test(word) || !/\b(?:adb|fastboot|scrcpy)\b/.test(word)) continue;
    if (TEXT_FLAGS.has(w(words, index - 1)) || /^--(?:grep|message|regexp)=/.test(word)) continue;
    // `git -c alias.x='!adb reboot' x`, `--pager='adb ...'`: the command line sits after the `=` or the `!`.
    const variants = new Set([word, word.replace(/^[^=!\s]*[=!]\s*/, ''), word.replace(/^[^!]*!\s*/, '')]);
    for (const variant of variants) {
      if (guardDepth >= 4) return fail('adb', 'Ambiguous nested shell command, refused for safety.');
      guardDepth += 1;
      try {
        const decision = classifyBashCommand(variant);
        if (DECISION_RANK[decision.kind] > DECISION_RANK[strictest.kind]) strictest = decision;
      } finally { guardDepth -= 1; }
    }

  }
  return strictest;
}


function classifyParsedBashCommand(command: string, parsed: Tokenized): GuardDecision {
  let assignmentIndex = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=[^$`]*$/.test(parsed.words[assignmentIndex] ?? '')) assignmentIndex += 1;
  const commandWords = parsed.words.slice(assignmentIndex);
  const candidateIndex = assignmentIndex + commandIndex(commandWords);
  for (let index = 0; index < parsed.words.length; index += 1) {
    if (index !== candidateIndex || basename(w(parsed.words, index)) !== 'env') continue;
    const option = parsed.words[index + 1] ?? '';
    const splitPayload = option === '-S' || option === '--split-string'
      ? parsed.words[index + 2] ?? ''
      : /^-S(.+)$/s.exec(option)?.[1] ?? /^--split-string=(.*)$/s.exec(option)?.[1] ?? '';
    if (splitPayload) {
      const splitCommand = tokenize(splitPayload);
      let splitAssignmentIndex = 0;
      while (/^[A-Za-z_][A-Za-z0-9_]*=[^$`]*$/.test(splitCommand.words[splitAssignmentIndex] ?? '')) splitAssignmentIndex += 1;
      const splitExecutable = splitCommand.words[splitAssignmentIndex + commandIndex(splitCommand.words.slice(splitAssignmentIndex))];
      const reconstructedBinary = basename(splitExecutable ?? '');
      if (reconstructedBinary === 'adb' || reconstructedBinary === 'fastboot' || ((splitCommand.hasSeparator || splitCommand.ambiguous) && /\b(?:adb|fastboot)\b/.test(splitPayload))) {
        return fail(reconstructedBinary === 'fastboot' || /\bfastboot\b/.test(splitPayload) ? 'fastboot' : 'adb', 'env split-string rebuilds a command that cannot be analyzed; refused for safety.');
      }
    }
  }
  const firstWord = w(parsed.words, 0);
  const wrappers = new Set(['timeout', 'env', 'nice', 'command', 'nohup', 'time']);
  const executableToken = w(parsed.words, candidateIndex);
  const executableHasGlob = parsed.globIndexes.includes(candidateIndex);
  if (executableHasGlob) return fail('adb', 'Ambiguous glob on the executed program, command refused.');
  if (parsed.hasGlob && firstWord && /[*?\[\]{}]/.test(firstWord)) {
    return fail('adb', 'Ambiguous glob on the executed program or its wrapper; command refused.');
  }
  const executable = executableToken;
  if (parsed.hasGlob && executable && /[*?\[\]{}]/.test(executable)) {
    return fail(/fastboot/.test(executable) ? 'fastboot' : 'adb', 'Ambiguous glob or pattern on the executed program.');
  }
  // scrcpy pushes a server to the device and can control it: the tools check the foreground and ask first.
  const executableWord = w(parsed.words, candidateIndex);
  if (executableWord && basename(executableWord) === 'scrcpy' && !(parsed.words.length > candidateIndex + 1 && parsed.words.slice(candidateIndex + 1).every((word) => ['--version', '-v', '--help', '-h'].includes(word)))) {
    return fail('adb', 'scrcpy is not allowed in Bash: use adb_scrcpy_record (blocking) or adb_scrcpy_record_start / adb_scrcpy_record_stop, which check the foreground app, ask for confirmation and clean up the file and the process.');
  }
  const candidateName = basename(w(parsed.words, candidateIndex));
  if (SHELLS.has(candidateName)) {
    const inner = shellInlineCommand(parsed.words, candidateIndex);
    if (inner !== null) {
      if (guardDepth >= 4) return fail('adb', 'Ambiguous nested shell command, refused for safety.');
      guardDepth += 1;
      try {
        const innerDecision = classifyBashCommand(inner);
        if (innerDecision.kind !== 'unrelated') return innerDecision;
      } finally { guardDepth -= 1; }
    }
  }
  if (INLINE_INTERPRETERS.has(candidateName) && parsed.words.slice(candidateIndex + 1).some((word) => /\b(?:adb|fastboot|scrcpy)\b/.test(word))) {
    return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: false, reason: `run ${candidateName} with code that mentions adb, fastboot or scrcpy` };
  }
  // The executable is the word the wrappers lead to. A later `adb` is a program only behind a wrapper that runs
  // its arguments (xargs, watch, find -exec ...) or, for a program that is not known to only read its arguments,
  // when it is followed by something that reads as an adb subcommand. `echo adb reboot`, `apt install fastboot` and
  // `git commit -m "fix adb"` only mention the name; any other program given a bare adb asks (see below).
  let unresolvedPrefix = false;
  let executableIndexes: number[] = [];
  const isWrapper = EXEC_WRAPPERS.has(candidateName) && (candidateName !== 'find' || parsed.words.some((word) => ['-exec', '-execdir', '-ok', '-okdir'].includes(word)));
  const lookup = ['-v', '-V'].includes(candidateName) && basename(w(parsed.words, candidateIndex - 1)) === 'command';
  const plain = !isWrapper && (PLAIN_PROGRAMS.has(candidateName) || lookup || (INSTALLERS.has(candidateName) && INSTALLER_VERBS.has(w(parsed.words, candidateIndex + 1))));

  if (['adb', 'fastboot'].includes(candidateName)) executableIndexes = [candidateIndex];
  else if (!plain) {
    const payload = classifyQuotedPayloads(parsed.words, candidateIndex);
    if (payload.kind !== 'unrelated') return payload;
    const wrapper = isWrapper;
    const later = parsed.words.findIndex((word, index) => index > candidateIndex && ['adb', 'fastboot'].includes(basename(word))
      && (wrapper || ADB_WORDS.has(w(parsed.words, index + 1))));
    if (later >= 0) { executableIndexes = [later]; unresolvedPrefix = true; }
    else if (isWrapper && parsed.words.some((word, index) => index > candidateIndex && basename(word) === 'scrcpy')) {
      return fail('adb', 'scrcpy is not allowed in Bash: use adb_scrcpy_record (blocking) or adb_scrcpy_record_start / adb_scrcpy_record_stop, which check the foreground app, ask for confirmation and clean up the file and the process.');
    }
    else {
      // A program that is not known to only read its arguments may run a bare `adb` it is given (`npx adb`, `fd -x adb`,
      // `--pager=adb`, `vim -c '!adb'`): ask, unless it sits where a pattern or message goes.
      const bare = parsed.words.findIndex((word, index) => index > candidateIndex && /(?:^|[=!])(?:\S*\/)?(?:adb|fastboot)$/.test(word)
        && !TEXT_FLAGS.has(w(parsed.words, index - 1)) && !/^--(?:grep|message|regexp|author)=/.test(word));
      if (bare >= 0) return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: false, reason: `run ${candidateName} with ${w(parsed.words, bare)} as an argument, which it may execute` };
    }
  }
  if (parsed.hasGlob && executableIndexes.length > 0 && !hasOnlyLogcatFilterspecGlobs(parsed, executableIndexes[0] ?? 0)) {
    const binary = basename(w(parsed.words, executableIndexes[0] ?? 0)) === 'fastboot' ? 'fastboot' : 'adb';
    return fail(binary, 'Ambiguous glob in an adb/fastboot command.');
  }
  // AGP's connected tests uninstall the app at cleanup and wipe its private data (models included).
  const gradleIndex = parsed.words.findIndex((word) => ['gradlew', 'gradle'].includes(basename(word)));
  if (gradleIndex >= 0 && parsed.words.slice(gradleIndex + 1).some((word) => /connected(?:Check|\w*AndroidTest)\b/i.test(word))) {
    return fail('adb', 'gradlew connectedCheck / connectedAndroidTest is not allowed: AGP uninstalls the app and wipes its private data. Run instrumented tests with am instrument, or use adb_deploy to install.');
  }
  if (executableIndexes.length === 0) {
    if ((parsed.hasSeparator || parsed.ambiguous) && /\b(?:adb|fastboot)\b/.test(command)) {
      return fail(/\bfastboot\b/.test(command) ? 'fastboot' : 'adb', 'Compound or ambiguous Bash command containing adb/fastboot.');
    }
    return { kind: 'unrelated' };
  }
  const binary = basename(w(parsed.words, executableIndexes[0] ?? 0)) === 'fastboot' ? 'fastboot' : 'adb';
  if (parsed.ambiguous) return fail(binary, 'Ambiguous Bash command, refused for safety.');
  if (parsed.hasSeparator) return fail(binary, 'Compound Bash commands containing adb/fastboot are refused.');
  const executableIndex = executableIndexes[0] ?? 0;
  const words = parsed.words;
  let index = unresolvedPrefix ? executableIndex : 0;
  while (index < executableIndex) {
    const wrapper = basename(w(words, index));
    if (wrapper === 'timeout') {
      if (!/^\d+(?:\.\d+)?(?:s|m|h)?$/.test(words[index + 1] ?? '')) return fail(binary, 'Ambiguous timeout prefix.');
      index += 2;
      continue;
    }
    if (wrapper === 'env') {
      let assignments = 0;
      index += 1;
      while (index < executableIndex && /^[A-Za-z_][A-Za-z0-9_]*=[^$`]*$/.test(w(words, index))) { assignments += 1; index += 1; }
      if (assignments === 0) return fail(binary, 'Ambiguous env prefix.');
      continue;
    }
    if (wrapper === 'nice') { index += 1; continue; }
    if (wrapper === 'command' || wrapper === 'nohup' || wrapper === 'time') { index += 1; continue; }
    unresolvedPrefix = true;
    index = executableIndex;
  }
  if (index !== executableIndex) return fail(binary, `Ambiguous prefix before ${binary}.`);
  if (executableIndexes.length !== 1) return fail(binary, 'Several adb/fastboot calls in one command.');
  const invocation = parseAdbInvocation(words, executableIndex);
  // Behind a wrapper the real arguments are not known (xargs appends stdin): a read-only command is no longer provably one.
  if (unresolvedPrefix && invocation.kind === 'allow') {
    return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: false, reason: `run ${binary} behind ${candidateName}, which may add arguments`, ...(invocation.serial ? { serial: invocation.serial } : {}) };
  }
  return invocation;

}

function splitTopLevelCommands(parsed: Tokenized): Array<{ parsed: Tokenized; precededByPipe: boolean }> {
  const segments: Array<{ parsed: Tokenized; precededByPipe: boolean }> = [];
  let words: string[] = [];
  let globIndexes: number[] = [];
  let precededByPipe = false;
  for (let index = 0; index < parsed.words.length; index += 1) {
    const word = w(parsed.words, index);
    // no '\r' string literal: the mod catalogue's UI scanner flags control characters in strings
    if ([';', '&&', '||', '|', '\n'].includes(word) || /^\r$/.test(word)) {
      if (words.length) segments.push({ parsed: { words, globIndexes, hasGlob: globIndexes.length > 0, hasSeparator: false, ambiguous: false }, precededByPipe });
      precededByPipe = word === '|';
      words = [];
      globIndexes = [];
      continue;
    }
    if (parsed.globIndexes.includes(index)) globIndexes.push(words.length);
    words.push(word);
  }
  if (words.length) segments.push({ parsed: { words, globIndexes, hasGlob: globIndexes.length > 0, hasSeparator: false, ambiguous: false }, precededByPipe });
  return segments;
}

function isAdbShell(words: string[]): boolean {
  const adbIndex = words.findIndex((word) => basename(word) === 'adb');
  if (adbIndex < 0) return false;
  let index = adbIndex + 1;
  while (index < words.length) {
    const option = w(words, index);
    if (['-s', '-t', '-H', '-P', '-L'].includes(option)) { index += 2; continue; }
    if (['-d', '-e'].includes(option)) { index += 1; continue; }
    break;
  }
  return words[index]?.toLowerCase() === 'shell';
}

/**
 * Drops heredoc bodies (`<<EOF … EOF`, `<<'EOF'`, `<<-EOF`) before classification: their text is data
 * written to a file, not a command, and a report mentioning "adb" or a "*" was being refused.
 */
export function stripHeredocs(command: string): string {
  const lines = command.split('\n');
  const kept: string[] = [];
  let terminator: string | null = null;
  for (const line of lines) {
    if (terminator !== null) {
      if (line.replace(/^\t+/, '') === terminator) terminator = null;
      continue;
    }
    const match = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (match) { terminator = match[2] ?? null; kept.push(line.slice(0, match.index)); continue; }
    kept.push(line);
  }
  return kept.join('\n');
}

const DECISION_RANK: Record<GuardDecision['kind'], number> = { unrelated: 0, allow: 1, confirm: 2, deny: 3 };
const SHELL_NAMES = '(?:busybox\\s+)?(?:sh|bash|zsh|dash|ksh|ash|fish|csh|tcsh|mksh|yash)';
/** After `-s` or `-`, the shell takes its program from stdin and the rest are positional arguments. */
const STDIN_ARGS = '(?:\\s+(?:-[A-Za-z]*s[A-Za-z]*|-)(?:\\s+[^|;&<\\n]*)?)?';
const SHELL_PREFIX = '(?:(?:sudo|env|exec|nohup|time|command)\\s+(?:-\\S+\\s+)*)*(?:\\S*\\/)?';
/** `... | sh`, `| bash -s`, `| sh -`: a shell fed through a pipe. */
const PIPED_SHELL = new RegExp(`\\|\\s*${SHELL_PREFIX}${SHELL_NAMES}(?:\\s+-[A-Za-z]*)*${STDIN_ARGS}\\s*(?:[|;&<]|\\n|$)`);
/** `bash < file`, `sh <<< "..."`, `sh <<EOF`: a shell fed by a redirection. */
const REDIRECTED_SHELL = new RegExp(`(?:^|[;&|\\n]\\s*)${SHELL_PREFIX}${SHELL_NAMES}(?:\\s+-[A-Za-z]*)*\\s*<`);
const DESTRUCTIVE_TEXT = /\b(?:reboot|reboot-\w+|uninstall|root|remount|disable-verity|rm|su|wm|svc|input|screenrecord|flash|erase|format)\b|\bpm\s+(?:clear|uninstall)\b|\bsettings\s+(?:put|delete|reset)\b|\bam\s+broadcast\b[^\n]*demo|\bscrcpy\s+(?!(?:--version|--help|-v|-h)\b)[-\w]/;

/**
 * A shell that reads its program from stdin hides it from the classifier (`echo 'adb reboot' | sh`). When the text
 * names adb, fastboot or scrcpy the command asks; with a destructive pattern in view it is refused. Looked at on the
 * raw text, heredoc bodies included, because a heredoc fed to a shell is the program.
 */
function classifyStdinShell(rawCommand: string): GuardDecision {
  if (!PIPED_SHELL.test(rawCommand) && !REDIRECTED_SHELL.test(rawCommand)) return { kind: 'unrelated' };
  if (!/\b(?:adb|fastboot|scrcpy)\b/.test(rawCommand)) return { kind: 'unrelated' };
  const binary = /\bfastboot\b/.test(rawCommand) ? 'fastboot' : 'adb';
  if (DESTRUCTIVE_TEXT.test(rawCommand)) return fail(binary, 'A shell reading stdin would run a destructive adb command that cannot be analyzed; refused.');
  return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: false, reason: 'run a shell fed through a pipe or redirection whose text mentions adb, fastboot or scrcpy' };
}

export function classifyBashCommand(rawCommand: string): GuardDecision {
  const base = classifyBashCommandText(rawCommand);
  const stdin = classifyStdinShell(rawCommand);
  // `bash < file` and `sh <<< "..."` are "ambiguous" to the tokenizer (redirections) and would be refused outright; with no
  // separator or substitution around them the person can be asked about the exact text instead.
  const plainRedirect = base.kind === 'deny' && base.reason.startsWith('Compound or ambiguous Bash command') && REDIRECTED_SHELL.test(rawCommand) && !/[;&|`]|\$\(/.test(rawCommand);
  if (plainRedirect && stdin.kind === 'confirm') return stdin;
  return DECISION_RANK[stdin.kind] > DECISION_RANK[base.kind] ? stdin : base;
}

function classifyBashCommandText(rawCommand: string): GuardDecision {
  const command = stripHeredocs(rawCommand);
  const parsed = tokenize(command);
  if (!parsed.hasSeparator || parsed.ambiguous) return classifyParsedBashCommand(command, parsed);
  const segments = splitTopLevelCommands(parsed);
  for (const segment of segments) {
    if (segment.precededByPipe && isAdbShell(segment.parsed.words)) return fail('adb', 'adb shell fed by a pipe is refused.');
  }
  const decisions = segments.map(({ parsed: segment }) => classifyParsedBashCommand(segment.words.join(' '), segment));
  const denied = decisions.find((decision) => decision.kind === 'deny');
  if (denied?.kind === 'deny') return denied;
  const relevant = decisions.filter((decision) => decision.kind !== 'unrelated');
  const confirmations = relevant.filter((decision) => decision.kind === 'confirm');
  const serials = new Set(relevant.flatMap((decision) => decision.kind === 'allow' || decision.kind === 'confirm' ? decision.serial ? [decision.serial] : [] : []));
  if (serials.size > 1) return fail('adb', 'A compound command targets several serials; execution refused.');
  if (confirmations.length) {
    const first = confirmations[0];
    if (!first || first.kind !== 'confirm') return { kind: 'unrelated' };
    return {
      ...first,
      reason: confirmations.map((decision) => decision.kind === 'confirm' ? decision.reason : '').filter(Boolean).join(' then '),
      // The session approval is keyed serial|package: it applies only when every confirmation is a force-stop of the same package.
      forceStop: confirmations.every((decision) => decision.kind === 'confirm' && decision.forceStop) && new Set(confirmations.map((decision) => decision.kind === 'confirm' ? decision.packageName : undefined)).size === 1,
      requiresSerial: confirmations.some((decision) => decision.kind === 'confirm' && decision.requiresSerial),
      ...(serials.size === 1 ? { serial: [...serials][0] ?? '' } : {}),
    };
  }
  if (relevant.some((decision) => decision.kind === 'allow')) return { kind: 'allow', binary: 'adb', ...(serials.size === 1 ? { serial: [...serials][0] ?? '' } : {}) };
  return { kind: 'unrelated' };
}

/** The script file a Bash command runs, when it is a plain path (`./x.sh`, `/tmp/x.sh`, `sh x.sh`), or null. */
export function scriptPathOf(command: string): string | null {
  const parsed = tokenize(command);
  if (parsed.ambiguous) return null;
  let index = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=[^$`]*$/.test(parsed.words[index] ?? '')) index += 1;
  let candidate = parsed.words[index] ?? '';
  if (['sh', 'bash', 'zsh', 'dash', 'source', '.'].includes(basename(candidate))) candidate = parsed.words[index + 1] ?? '';
  if (!candidate || /[$`*?\[\]{}]/.test(candidate)) return null;
  if (!(candidate.startsWith('/') || candidate.startsWith('./') || candidate.startsWith('../') || /\.sh$/.test(candidate))) return null;
  return candidate;
}

/**
 * Classifies the adb/gradle lines of a script the command runs. Written after the dev sessions
 * showed the model wrapping refused commands in `key.sh`, `send.sh`, `shade_tap.sh` and calling
 * them by path: a denied line denies the script, a confirmable or ambiguous line asks.
 */
export function classifyScriptSource(path: string, source: string): GuardDecision {
  const reasons: string[] = [];
  const lines = source.split(/\r?\n/);
  for (let number = 0; number < lines.length; number += 1) {
    const raw = (lines[number] ?? '').replace(/^\s+/, '');
    if (!raw || raw.startsWith('#') || !/\b(?:adb|fastboot|gradlew?|scrcpy)\b/.test(raw)) continue;
    // Script arguments and variables stand for one plain word: the deny list then applies to the command itself.
    const line = raw.replace(/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@#*]/g, 'X');
    const decision = classifyBashCommand(line);
    if (decision.kind === 'deny') {
      if (/ambiguous|compound|unclassified/i.test(decision.reason)) { reasons.push(`line ${number + 1} cannot be analyzed (${line.slice(0, 60)})`); continue; }
      return fail(decision.binary, `script ${path}, line ${number + 1}: ${decision.reason}`);
    }
    if (decision.kind === 'confirm') reasons.push(`line ${number + 1}: ${decision.reason}`);
  }
  if (reasons.length) return { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: false, reason: `run the script ${path} (${reasons.slice(0, 4).join(' ; ')}${reasons.length > 4 ? ' ; …' : ''})` };
  return { kind: 'unrelated' };
}

type GuardApi = Pick<EngineInterface, 'fs' | 'session' | 'state' | 'ui'>;
type ScriptApi = { fs: { read: (path: string) => Promise<string> }; session: { cwd: () => Promise<string> | string } };

function isMissingFile(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ENOENT' || /ENOENT|no such file|does not exist|not found/i.test(error instanceof Error ? error.message : String(error));
}

/** The script a segment runs, read and classified. Anything that hides its content from the guard asks instead of passing. */
async function classifyOneScript($: ScriptApi, command: string): Promise<GuardDecision> {
  const candidate = scriptPathOf(command);
  if (!candidate) return { kind: 'unrelated' };
  const first = tokenize(command).words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) ?? '';
  // A binary named by path (`/usr/bin/git`) is not a script: only shell-run files, shell-looking names and adb-looking names ask when unreadable.
  const scriptLike = SHELLS.has(basename(first)) || ['source', '.'].includes(first) || /\.(?:sh|bash|zsh)$/.test(candidate) || mentionsAdbBinary(command);
  const uninspectable = (why: string): GuardDecision => scriptLike
    ? { kind: 'confirm', binary: 'adb', forceStop: false, requiresSerial: false, reason: `run the script ${candidate}, which could not be inspected (${why})` }
    : { kind: 'unrelated' };
  let path = candidate;
  try {
    if (!path.startsWith('/')) path = `${String(await $.session.cwd()).replace(/\/$/, '')}/${candidate.replace(/^\.\//, '')}`;
  } catch {
    return uninspectable('working directory unknown');
  }
  let source: unknown;
  try {
    source = await $.fs.read(path);
  } catch (error) {
    // The shell fails on a missing file by itself; any other read error hides what would run.
    return isMissingFile(error) ? { kind: 'unrelated' } : uninspectable('unreadable');
  }
  if (typeof source !== 'string') return uninspectable('not text');
  if (source.length > 256 * 1024) return uninspectable('larger than 256 KB');
  return classifyScriptSource(candidate, source);
}

/** Every segment of the command is looked at (`cd d && ./x.sh`, `true; bash x.sh`, `ls | sh x.sh`); the strictest decision wins. */
async function classifyScriptInvocation($: ScriptApi, command: string): Promise<GuardDecision> {
  const parsed = tokenize(command);
  const parts = parsed.hasSeparator ? splitTopLevelCommands(parsed).map((segment) => segment.parsed.words.join(' ')) : [command];
  let strictest: GuardDecision = { kind: 'unrelated' };
  for (const part of parts) {
    const decision = await classifyOneScript($, part);
    if (DECISION_RANK[decision.kind] > DECISION_RANK[strictest.kind]) strictest = decision;
  }
  return strictest;
}

/** Whether the command text mentions a binary the guard exists for (substring on purpose: adb_tap.sh counts). Used only when classification itself failed. */
function mentionsAdbBinary(command: string): boolean {
  return /adb|fastboot|scrcpy/i.test(command);
}

type GuardVerdict = { deny: string } | null;

/** The decision for one Bash command: a denial, or null to let it through. May throw; `guardBash` catches. */
async function decide($: GuardApi, command: string): Promise<GuardVerdict> {
  let decision = classifyBashCommand(command);
  if (decision.kind !== 'deny') {
    // Scripts are read whatever the rest of the command is (`adb devices && ./reboot.sh`); the strictest decision wins.
    const script = await classifyScriptInvocation($, command);
    if (decision.kind === 'confirm' && script.kind === 'confirm') decision = { ...decision, forceStop: false, reason: `${decision.reason} then ${script.reason}` }; // a stored force-stop approval must not skip the script dialog
    else if (DECISION_RANK[script.kind] > DECISION_RANK[decision.kind]) decision = script;
  }

  if (decision.kind === 'unrelated' || decision.kind === 'allow') return null;
  if (decision.kind === 'deny') return { deny: decision.reason };

  const { value: sessionSerial } = await $.state.get(serialRef);
  const targetSerial = decision.serial ?? sessionSerial;
  const { value: forceStopApproved = '' } = decision.forceStop
    ? await $.state.get(forceStopApprovalRef)
    : { value: '' };
  const approvalId = decision.forceStop && targetSerial && decision.packageName ? approvalKey(targetSerial, decision.packageName) : '';
  if (decision.requiresSerial && !targetSerial) return { deny: `Confirmation refused: no target serial known to ${decision.reason}. Add -s <serial> or select a device in /adb.` };
  if (approvalId && forceStopApproved === approvalId) return null;
  const serialText = decision.target ?? targetSerial ?? (decision.reason.endsWith('disconnect') ? 'all connected devices (no serial given)' : 'local ADB server (no device targeted)');
  const choices = approvalId ? ['Yes, continue', 'Yes, for this session', 'Cancel'] : ['Yes, continue', 'Cancel'];
  const question = `Exact command: ${command}\nTarget serial: ${serialText}\nAllow this command to ${decision.reason}?`;
  try {
    const answer = await $.ui.ask(question, choices);
    if (answer === 'Yes, for this session' && approvalId) {
      await $.state.set(forceStopApprovalRef, approvalId);
      return null;
    }
    if (answer === 'Yes, continue') return null;
    return { deny: 'Command cancelled.' };
  } catch {
    return { deny: 'Confirmation unavailable or cancelled; command refused.' };
  }
}

/**
 * The Bash guard fails closed: a hook that throws is skipped by the engine and the command would run
 * unguarded, so any failure while classifying or reading state turns into a denial for a command that
 * names adb, fastboot or scrcpy. `next` is called outside the try, so a failure further down the chain
 * is not mistaken for a guard failure. The registration adds the engine-level `.catch` for a hook that
 * overruns its budget.
 */
export async function guardBash($: GuardApi, command: string): Promise<GuardVerdict> {
  try {
    return await decide($, command);
  } catch {
    if (!mentionsAdbBinary(command)) return null;
    return { deny: 'The adb guard could not classify this command (internal error); refused to stay safe. Retry, or use the adb_* tools.' };
  }
}

export function installBashGuard(on: Parameters<Register>[0]): void {
  on('tool.call', { tool: 'Bash' }, async ($, event, next) => {
    const command = event.command;
    if (typeof command !== 'string') return next(event);
    const verdict = await guardBash($, command);
    return verdict ?? next(event);
  }).catch(async (_$, event, next) => {
    // The hook threw or overran its budget, which the engine would otherwise treat as no hook at all.
    // Once next was called the chain is past the guard, and the replay returns what it settled to.
    const command = event.command;
    if (next.called || typeof command !== 'string' || !mentionsAdbBinary(command)) return next(event);
    return { deny: 'The adb guard failed; command refused.' };
  });
}
