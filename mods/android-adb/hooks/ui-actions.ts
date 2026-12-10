// UI interactions driven by the UI tree instead of raw coordinates: tap on a node found by
// text / content-desc / resource-id, wait for a node to appear or vanish, whitelisted key
// events and swipes. Every action re-reads the focused window right before it runs.

import { redact } from './redact';
import { requirePackage, type DiagnosticRun } from './diagnostics';
import { confirmAction, type Ask, type ApprovalState } from './approval';
import { captureUiXml, checkForeground, describeNode, matchUiNodes, nodeCenter, parseUiNodes, type UiNode, type UiQuery, type UiTreeRun } from './ui-tree';
import { beginWait, endWait, totalElapsed, waitFields, waitKey } from './waits';

type Props = Record<string, { type: string; description: string; enum?: readonly string[] }>;
const targetProps: Props = {
  serial: { type: 'string', description: 'Target ADB serial.' },
  package: { type: 'string', description: 'applicationId expected in the foreground.' },
};
const queryProps: Props = {
  text: { type: 'string', description: 'Node text (substring, case-insensitive; exact=true for equality).' },
  desc: { type: 'string', description: 'Node content-desc.' },
  id: { type: 'string', description: 'Node resource-id, without the package:id/ prefix.' },
  exact: { type: 'boolean', description: 'Exact match instead of substring.' },
};
const systemUiProp: Props = {
  allowSystemUi: { type: 'boolean', description: 'Also accepts a system window opened by the app (file picker, permission dialog). Confirmation every time.' },
};

export const KEY_CODES: Readonly<Record<string, number>> = {
  BACK: 4, HOME: 3, MENU: 82, ESCAPE: 111, ENTER: 66, TAB: 61, DEL: 67, FORWARD_DEL: 112,
  WAKEUP: 224, APP_SWITCH: 187, SPACE: 62,
  DPAD_UP: 19, DPAD_DOWN: 20, DPAD_LEFT: 21, DPAD_RIGHT: 22, DPAD_CENTER: 23,
  MOVE_HOME: 122, MOVE_END: 123, PAGE_UP: 92, PAGE_DOWN: 93,
};
/** Keys that act on the device rather than on the focused app: no focus gate. */
const GLOBAL_KEYS: ReadonlySet<string> = new Set(['HOME', 'WAKEUP', 'APP_SWITCH']);

export const uiActionToolSchemas = [
  {
    name: 'adb_tap_element',
    description: 'Call only after an explicit user request. Finds a node of the foreground app UI by text, content-desc or resource-id, then taps its center. Replaces reading the tree and computing coordinates. Asks for confirmation (once per session possible).',
    inputSchema: { type: 'object', properties: { ...targetProps, ...queryProps, index: { type: 'number', description: 'Index of the node to take when several match (0 by default).' }, force: { type: 'boolean', description: 'Tap even a node smaller than 24 px (refused otherwise: animation or screen edge).' }, ...systemUiProp }, additionalProperties: false },
  },
  {
    name: 'adb_wait_for',
    description: 'Waits until a node (text, content-desc or resource-id) appears in the foreground app UI, or disappears with gone=true. Read-only. One call waits 8 s at most: if the result carries pending=true, call the tool again; timeoutMs bounds the declared total (60 s max).',
    inputSchema: { type: 'object', properties: { ...targetProps, ...queryProps, gone: { type: 'boolean', description: 'Wait for disappearance instead of appearance (seenBefore tells whether the node was seen before it disappeared).' }, timeoutMs: { type: 'number', description: 'Maximum delay in milliseconds (60000 max, 15000 by default).' }, intervalMs: { type: 'number', description: 'Interval between two reads (500 minimum, 1000 by default).' } }, additionalProperties: false },
  },
  {
    name: 'adb_key',
    description: `Call only after an explicit user request. Sends one key among ${Object.keys(KEY_CODES).join(', ')}. BACK closes the keyboard and menus; ESCAPE only acts on a field or dialog that listens to it. HOME, WAKEUP and APP_SWITCH do not require focus. Asks for confirmation (once per session possible).`,
    inputSchema: { type: 'object', properties: { ...targetProps, key: { type: 'string', description: 'Key name.', enum: Object.keys(KEY_CODES) }, ...systemUiProp }, required: ['key'], additionalProperties: false },
  },
  {
    name: 'adb_swipe',
    description: 'Call only after an explicit user request. Swipes in the foreground app: direction = finger direction (up scrolls the content down, to read what follows) and distance as a fraction of the screen, or explicit coordinates. Asks for confirmation (once per session possible).',
    inputSchema: { type: 'object', properties: { ...targetProps, direction: { type: 'string', description: 'Finger swipe direction: up = finger moves up, the content moves up.', enum: ['up', 'down', 'left', 'right'] }, distance: { type: 'number', description: 'Fraction of the screen covered (0.1 to 0.9, 0.5 by default).' }, durationMs: { type: 'number', description: 'Gesture duration (100 to 2000 ms, 300 by default).' }, x1: { type: 'number', description: 'Explicit start point (pixels).' }, y1: { type: 'number', description: 'Explicit start point (pixels).' }, x2: { type: 'number', description: 'Explicit end point (pixels).' }, y2: { type: 'number', description: 'Explicit end point (pixels).' } }, additionalProperties: false },
  },
] as const;

export type UiActionDeps = {
  run: DiagnosticRun;
  uiRun: UiTreeRun;
  ask: Ask;
  approval?: ApprovalState;
  sleep: (ms: number) => Promise<void>;
  outputMaxChars?: number;
  /** Milliseconds of sleep this call may still spend: a hook has 10 s of own time and sleeps count. */
  sleepBudgetMs?: number;
  /** Milliseconds since the epoch, for the wait ledger (Date.now() by default). */
  now?: () => number;
};

/** A hook's sleeps come out of its 10 s budget; past this a wait returns `pending` and is called again. */
export const SLEEP_BUDGET_MS = 8000;
/** Nodes narrower or shorter than this are animation frames or screen edges, not targets. */
export const MIN_TARGET_PX = 24;
type Args = Record<string, unknown>;
type Result = { tool: string; ok: boolean; message: string; serial: string; package: string; [key: string]: unknown };

function str(value: unknown): string | undefined { return typeof value === 'string' && value.length ? value : undefined; }
function num(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
function queryOf(args: Args): UiQuery {
  return { text: str(args.text), desc: str(args.desc), id: str(args.id), exact: args.exact === true };
}
function queryText(query: UiQuery): string {
  return [query.text !== undefined ? `text=${JSON.stringify(query.text)}` : '', query.desc !== undefined ? `desc=${JSON.stringify(query.desc)}` : '', query.id !== undefined ? `id=${query.id}` : ''].filter(Boolean).join(' ') + (query.exact ? ' (exact)' : '');
}

async function findNodes(packageName: string, query: UiQuery, deps: UiActionDeps, allowSystemUi: boolean) {
  const capture = await captureUiXml(packageName, deps.uiRun, allowSystemUi);
  if (!capture.ok) return capture;
  // On a system window the nodes belong to that window's package, not to the app.
  const scope = capture.viaSystemUi ? capture.focused : packageName;
  const nodes = parseUiNodes(capture.xml, scope);
  return { ok: true as const, nodes, matches: matchUiNodes(nodes, query), focused: capture.focused, viaSystemUi: capture.viaSystemUi };
}

export async function runUiAction(name: string, args: Args, serial: string, selectedPackage: string, deps: UiActionDeps): Promise<Result> {
  const packageName = requirePackage({ package: str(args.package) }, selectedPackage);
  const failure = (message: string, extra: Record<string, unknown> = {}): Result => ({ tool: name, ok: false, serial, package: packageName, message, ...extra });
  const allowSystemUi = args.allowSystemUi === true;

  if (name === 'adb_tap_element') {
    const query = queryOf(args);
    if (query.text === undefined && query.desc === undefined && query.id === undefined) return failure('Give at least text, desc or id.');
    const found = await findNodes(packageName, query, deps, allowSystemUi);
    if (!found.ok) return failure(found.message);
    const index = num(args.index, 0, 0, 999);
    const target = found.matches[index];
    if (!target) {
      // On a system window the candidates are its controls only: never the person's file names or list rows.
      const pool = found.viaSystemUi ? found.nodes.filter((node) => node.clickable && /Button|Edit|Switch|Check|Tab|Radio|Spinner|ImageView/i.test(node.class) && (node.text || node.desc)) : found.nodes.filter((node) => node.text || node.desc);
      const sample = pool.slice(0, found.viaSystemUi ? 10 : 25).map(describeNode);
      return failure(found.matches.length ? `Only ${found.matches.length} node(s) for ${queryText(query)}, index ${index} out of range.` : `No node for ${queryText(query)}.`, { candidates: sample });
    }
    if (!target.bounds) return failure(`The node ${describeNode(target)} has no bounds.`);
    if (!target.enabled) return failure(`The node ${describeNode(target)} is disabled.`);
    const width = target.bounds.x2 - target.bounds.x1;
    const height = target.bounds.y2 - target.bounds.y1;
    if ((width < MIN_TARGET_PX || height < MIN_TARGET_PX) && args.force !== true) {
      return failure(`The node ${describeNode(target)} is only ${width}×${height} px: animation in progress or screen edge. Read the tree again in a moment, or pass force=true.`, { tiny: true });
    }
    const { x, y } = nodeCenter(target.bounds);
    const command = `adb -s ${serial} shell input tap ${x} ${y}`;
    const confirmed = await confirmAction(deps.ask, deps.approval, {
      command, serial, packageName, allowSession: !found.viaSystemUi,
      details: [`Node: ${describeNode(target)}${found.viaSystemUi ? ` (system window ${found.focused})` : ''}`, found.matches.length > 1 ? `${found.matches.length} nodes match, index ${index} taken` : ''].filter(Boolean),
      question: 'Confirm this tap?',
    });
    if (!confirmed) return failure('Action cancelled or confirmation unavailable.');
    const recheck = await checkForeground(packageName, deps.uiRun, allowSystemUi);
    if (!recheck.ok || recheck.focused !== found.focused) return failure(`Focus changed after confirmation (${recheck.ok ? recheck.focused : recheck.message}); tap refused.`);
    const result = await deps.run(['shell', 'input', 'tap', String(x), String(y)], serial);
    if (!result.ok) return failure(`Tap failed:${redact(result.stderr || result.error || 'ADB error').slice(0, 500)}`);
    return { tool: name, ok: true, serial, package: packageName, message: `Tap on ${describeNode(target)} at (${x}, ${y}).`, x, y, node: describeNode(target), matches: found.matches.length };
  }

  if (name === 'adb_wait_for') {
    const query = queryOf(args);
    if (query.text === undefined && query.desc === undefined && query.id === undefined) return failure('Give at least text, desc or id.');
    const gone = args.gone === true;
    const timeoutMs = num(args.timeoutMs, 15_000, 500, 60_000);
    const intervalMs = num(args.intervalMs, 1000, 500, 10_000);
    const sleepBudget = Math.max(500, deps.sleepBudgetMs ?? SLEEP_BUDGET_MS);
    const now = deps.now ?? (() => Date.now());
    // The same wait called again (pending) resumes its ledger: one timeoutMs for the whole series.
    const ticket = beginWait(waitKey(['wait_for', serial, packageName, query, gone]), now());
    let elapsed = 0;
    let slept = 0;
    let lastMessage = '';
    let polls = 0;
    let seenBefore = false;
    while (true) {
      polls++;
      const found = await findNodes(packageName, query, deps, allowSystemUi);
      if (found.ok) {
        const present = found.matches.length > 0;
        if (present) seenBefore = true;
        if (present !== gone) {
          endWait(ticket);
          const total = totalElapsed(ticket, now());
          return { tool: name, ok: true, serial, package: packageName, message: gone ? `${queryText(query)} disappeared after ${total} ms${seenBefore ? '' : ' (never seen during the wait)'}.` : `${queryText(query)} present after ${total} ms.`, ...waitFields(ticket, now(), elapsed, false), polls, seenBefore, matches: found.matches.slice(0, 5).map(describeNode) };
        }
        lastMessage = present ? `${found.matches.length} node(s) still present` : 'no matching node';
      } else {
        lastMessage = found.message;
      }
      if (totalElapsed(ticket, now()) + intervalMs > timeoutMs) break;
      if (slept + intervalMs > sleepBudget) {
        // A hook has 10 s of own time and sleeps count: hand back and let the model call again.
        return { tool: name, ok: true, serial, package: packageName, message: `Still waiting for ${queryText(query)} after ${totalElapsed(ticket, now())} ms in total (${lastMessage}). Call adb_wait_for again with the same arguments to continue.`, ...waitFields(ticket, now(), elapsed, true), polls, seenBefore, found: false };
      }
      await deps.sleep(intervalMs);
      slept += intervalMs;
      elapsed += intervalMs;
    }
    endWait(ticket);
    return failure(`Timeout of ${timeoutMs} ms exceeded for ${queryText(query)} (${lastMessage}).`, { ...waitFields(ticket, now(), elapsed, false), polls, timedOut: true, seenBefore });
  }

  if (name === 'adb_key') {
    const key = String(args.key ?? '').toUpperCase();
    const code = KEY_CODES[key];
    if (code === undefined) return failure(`Unknown key: ${key}. Possible keys: ${Object.keys(KEY_CODES).join(', ')}.`);
    const global = GLOBAL_KEYS.has(key);
    let focused = '';
    if (!global) {
      const screen = await checkForeground(packageName, deps.uiRun, allowSystemUi);
      if (!screen.ok) return failure(screen.message);
      focused = screen.focused;
    }
    const command = `adb -s ${serial} shell input keyevent ${code}`;
    const confirmed = await confirmAction(deps.ask, deps.approval, { command, serial, packageName, allowSession: !allowSystemUi || global, details: [`Key: ${key}`], question: 'Confirm this key?' });
    if (!confirmed) return failure('Action cancelled or confirmation unavailable.');
    if (!global) {
      const recheck = await checkForeground(packageName, deps.uiRun, allowSystemUi);
      if (!recheck.ok || recheck.focused !== focused) return failure('Focus changed after confirmation; key refused.');
    }
    const result = await deps.run(['shell', 'input', 'keyevent', String(code)], serial);
    if (!result.ok) return failure(`Key failed:${redact(result.stderr || result.error || 'ADB error').slice(0, 500)}`);
    return { tool: name, ok: true, serial, package: packageName, message: `Key ${key} (${code}) sent.`, key, code };
  }

  if (name === 'adb_swipe') {
    const explicit = [args.x1, args.y1, args.x2, args.y2].every((value) => Number.isFinite(Number(value)) && value !== undefined && value !== null);
    const durationMs = Math.floor(num(args.durationMs, 300, 100, 2000));
    let points: [number, number, number, number];
    if (explicit) {
      points = [args.x1, args.y1, args.x2, args.y2].map((value) => Math.floor(num(value, 0, 0, 16384))) as [number, number, number, number];
    } else {
      const direction = String(args.direction ?? '');
      if (!['up', 'down', 'left', 'right'].includes(direction)) return failure('Give direction (up, down, left, right) or x1, y1, x2, y2.');
      const size = await deps.run(['shell', 'wm', 'size'], serial);
      const match = size.stdout.match(/Override size:\s*(\d+)x(\d+)/) ?? size.stdout.match(/Physical size:\s*(\d+)x(\d+)/);
      if (!size.ok || !match) return failure('Cannot read the screen size (wm size).');
      const width = Number(match[1]);
      const height = Number(match[2]);
      const distance = num(args.distance, 0.5, 0.1, 0.9);
      const cx = Math.floor(width / 2);
      const cy = Math.floor(height / 2);
      const dx = Math.floor((width * distance) / 2);
      const dy = Math.floor((height * distance) / 2);
      points = direction === 'up' ? [cx, cy + dy, cx, cy - dy]
        : direction === 'down' ? [cx, cy - dy, cx, cy + dy]
        : direction === 'left' ? [cx + dx, cy, cx - dx, cy]
        : [cx - dx, cy, cx + dx, cy];
    }
    const screen = await checkForeground(packageName, deps.uiRun, allowSystemUi);
    if (!screen.ok) return failure(screen.message);
    const command = `adb -s ${serial} shell input swipe ${points.join(' ')} ${durationMs}`;
    const confirmed = await confirmAction(deps.ask, deps.approval, { command, serial, packageName, allowSession: !screen.viaSystemUi, question: 'Confirm this swipe?' });
    if (!confirmed) return failure('Action cancelled or confirmation unavailable.');
    const recheck = await checkForeground(packageName, deps.uiRun, allowSystemUi);
    if (!recheck.ok || recheck.focused !== screen.focused) return failure('Focus changed after confirmation; swipe refused.');
    const result = await deps.run(['shell', 'input', 'swipe', ...points.map(String), String(durationMs)], serial);
    if (!result.ok) return failure(`Swipe failed:${redact(result.stderr || result.error || 'ADB error').slice(0, 500)}`);
    return { tool: name, ok: true, serial, package: packageName, message: `Glissement ${points.slice(0, 2).join(',')} → ${points.slice(2).join(',')} en ${durationMs} ms.`, points, durationMs };
  }

  return failure(`Unknown tool: ${name}`);
}

export type { UiNode };
