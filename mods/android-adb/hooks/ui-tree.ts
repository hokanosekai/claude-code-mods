import { redact } from './redact';
import { runAdb } from './adb';
import { FOCUS_ARGV, FOCUS_TIMEOUT_MS, focusedPackage } from './focus';
import type { RunResult } from './adb';

export type UiTreeRun = (argv: string[], timeoutMs: number) => Promise<RunResult>;

function decodeXml(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function shortClass(value: string): string {
  return value.split('.').at(-1) ?? value;
}

function shortResourceId(value: string): string {
  return value.replace(/^.*?:id\//, '').replace(/^.*\//, '');
}

export type UiBounds = { x1: number; y1: number; x2: number; y2: number };
export type UiNode = {
  class: string;
  id: string;
  text: string;
  desc: string;
  package: string;
  bounds: UiBounds | null;
  clickable: boolean;
  scrollable: boolean;
  enabled: boolean;
  checked: boolean;
};
export type UiQuery = { text?: string; desc?: string; id?: string; exact?: boolean };

export function parseBounds(value: string | undefined): UiBounds | null {
  const match = value?.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!match) return null;
  return { x1: Number(match[1]), y1: Number(match[2]), x2: Number(match[3]), y2: Number(match[4]) };
}

export function nodeCenter(bounds: UiBounds): { x: number; y: number } {
  return { x: Math.floor((bounds.x1 + bounds.x2) / 2), y: Math.floor((bounds.y1 + bounds.y2) / 2) };
}

function usefulLine(attrs: Record<string, string>): string[] {
  const values: string[] = [];
  if (attrs.class) values.push(shortClass(attrs.class));
  if (attrs['resource-id']) values.push(`id=${shortResourceId(attrs['resource-id'])}`);
  if (attrs.text) values.push(`text=${JSON.stringify(attrs.text)}`);
  if (attrs['content-desc']) values.push(`desc=${JSON.stringify(attrs['content-desc'])}`);
  if (attrs.bounds) values.push(`bounds=${attrs.bounds}`);
  const bounds = parseBounds(attrs.bounds);
  // The centre is what a tap needs; only interactive nodes carry it, to keep the projection short.
  if (bounds && (attrs.clickable === 'true' || attrs.scrollable === 'true')) {
    const { x, y } = nodeCenter(bounds);
    values.push(`center=(${x},${y})`);
  }
  for (const flag of ['clickable', 'focused', 'scrollable', 'checked']) if (attrs[flag] === 'true') values.push(flag);
  if (attrs.enabled === 'false') values.push('disabled');
  return values;
}

/** Attributes of one XML tag, decoded and redacted. */
function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const attr of source.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/g)) attrs[attr[1] ?? ''] = redact(decodeXml(attr[3] ?? ''));
  return attrs;
}

/** Flat list of the nodes attributed to `packageName` (or every node when absent), in document order. */
export function parseUiNodes(xml: string, packageName?: string): UiNode[] {
  const nodes: UiNode[] = [];
  const scope: boolean[] = [];
  let seenTags = 0;
  for (const match of xml.matchAll(/<\/?([A-Za-z_][\w:.-]*)([^<>]*?)\s*\/?>/g)) {
    if (++seenTags > 20_000) break;
    const whole = match[0];
    if (whole.startsWith('</')) { scope.pop(); continue; }
    const attrs = parseAttrs(match[2] ?? '');
    const parentInScope = scope.at(-1) ?? true;
    const inScope = parentInScope && (!packageName || !attrs.package || attrs.package === packageName);
    if (inScope && match[1] === 'node') {
      nodes.push({
        class: shortClass(attrs.class ?? ''),
        id: shortResourceId(attrs['resource-id'] ?? ''),
        text: attrs.text ?? '',
        desc: attrs['content-desc'] ?? '',
        package: attrs.package ?? '',
        bounds: parseBounds(attrs.bounds),
        clickable: attrs.clickable === 'true',
        scrollable: attrs.scrollable === 'true',
        enabled: attrs.enabled !== 'false',
        checked: attrs.checked === 'true',
      });
    }
    if (!whole.endsWith('/>')) scope.push(inScope);
  }
  return nodes;
}

export type UiTreeNode = { node: UiNode; path: string; children: UiTreeNode[] };

/**
 * Nested tree of the nodes attributed to `packageName`, for a collapsible view. Wrappers without
 * text, desc, id or interaction that hold exactly one child are folded into that child, so a Compose
 * screen of 40 nested Views reads as its handful of meaningful nodes. `path` indexes the kept nodes
 * (e.g. "0.2.1") and is stable for one capture.
 */
export function parseUiTree(xml: string, packageName?: string): UiTreeNode[] {
  type Open = { node: UiNode | null; children: UiTreeNode[]; inScope: boolean };
  const root: Open = { node: null, children: [], inScope: true };
  const stack: Open[] = [root];
  let seenTags = 0;
  for (const match of xml.matchAll(/<\/?([A-Za-z_][\w:.-]*)([^<>]*?)\s*\/?>/g)) {
    if (++seenTags > 20_000) break;
    const whole = match[0];
    if (whole.startsWith('</')) {
      if (stack.length > 1) {
        const closed = stack.pop();
        const parent = stack[stack.length - 1];
        if (!closed || !parent) continue;
        // An element that is not a node (<hierarchy>, an out-of-scope subtree) hands its children up.
        if (closed.node) parent.children.push(fold({ node: closed.node, path: '', children: closed.children }));
        else parent.children.push(...closed.children);
      }
      continue;
    }
    const attrs = parseAttrs(match[2] ?? '');
    const parent = stack[stack.length - 1] ?? root;
    const inScope = parent.inScope && (!packageName || !attrs.package || attrs.package === packageName);
    const node: UiNode | null = inScope && match[1] === 'node' ? {
      class: shortClass(attrs.class ?? ''), id: shortResourceId(attrs['resource-id'] ?? ''), text: attrs.text ?? '', desc: attrs['content-desc'] ?? '',
      package: attrs.package ?? '', bounds: parseBounds(attrs.bounds), clickable: attrs.clickable === 'true', scrollable: attrs.scrollable === 'true',
      enabled: attrs.enabled !== 'false', checked: attrs.checked === 'true',
    } : null;
    if (whole.endsWith('/>')) {
      if (node) parent.children.push({ node, path: '', children: [] });
      continue;
    }
    stack.push({ node, children: [], inScope });
  }
  while (stack.length > 1) {
    const closed = stack.pop();
    const parent = stack[stack.length - 1];
    if (!closed || !parent) break;
    if (closed.node) parent.children.push(fold({ node: closed.node, path: '', children: closed.children }));
    else parent.children.push(...closed.children);
  }
  return assignPaths(root.children, '');
}

function meaningful(node: UiNode): boolean {
  return Boolean(node.text || node.desc || node.id || node.clickable || node.scrollable || node.checked || !node.enabled);
}

function fold(entry: UiTreeNode): UiTreeNode {
  if (!meaningful(entry.node) && entry.children.length === 1) return entry.children[0] ?? entry;
  return entry;
}

function assignPaths(nodes: UiTreeNode[], prefix: string): UiTreeNode[] {
  return nodes.map((entry, index) => {
    const path = prefix ? `${prefix}.${index}` : String(index);
    return { ...entry, path, children: assignPaths(entry.children, path) };
  });
}

/** One line for the tree view: class, then what names the node, then the flags. */
export function treeLabel(node: UiNode): string {
  const name = node.text ? JSON.stringify(node.text) : node.desc ? `desc=${JSON.stringify(node.desc)}` : node.id ? `#${node.id}` : '';
  const flags = [node.clickable ? '●' : '', node.checked ? '✓' : '', !node.enabled ? '⊘' : ''].filter(Boolean).join('');
  return [node.class, name, flags].filter(Boolean).join(' ');
}

function fieldMatches(value: string, wanted: string | undefined, exact: boolean): boolean {
  if (wanted === undefined) return true;
  if (exact) return value === wanted;
  return value.toLowerCase().includes(wanted.toLowerCase());
}

/** Nodes matching every field of the query (text, content-desc, resource-id), substring and case-insensitive unless `exact`. */
export function matchUiNodes(nodes: UiNode[], query: UiQuery): UiNode[] {
  const exact = query.exact === true;
  if (query.text === undefined && query.desc === undefined && query.id === undefined) return [];
  return nodes.filter((node) => fieldMatches(node.text, query.text, exact) && fieldMatches(node.desc, query.desc, exact) && fieldMatches(node.id, query.id, exact));
}

export function describeNode(node: UiNode): string {
  const parts = [node.class];
  if (node.id) parts.push(`id=${node.id}`);
  if (node.text) parts.push(`text=${JSON.stringify(node.text)}`);
  if (node.desc) parts.push(`desc=${JSON.stringify(node.desc)}`);
  if (node.bounds) parts.push(`bounds=[${node.bounds.x1},${node.bounds.y1}][${node.bounds.x2},${node.bounds.y2}]`);
  if (node.clickable) parts.push('clickable');
  if (!node.enabled) parts.push('disabled');
  return parts.join(' ');
}

export function projectUiXmlBounded(xml: string, outputMaxChars = 8000, packageName?: string): { tree: string; truncated: boolean; matchedNodes: number } {
  const maxChars = Math.max(0, outputMaxChars);
  const lines: string[] = [];
  // Per open element: whether its line is shown, whether it is in the package scope, and the line that
  // still wants a label (a Compose clickable has no text of its own, its first descendant's text is it).
  // `siblingWants`: a closed child that never found a label among its descendants (a Switch) takes the
  // text of the next sibling; `lastSiblingText`: a child's text labels the next clickable sibling without one.
  const displayed: Array<{ shown: boolean; inScope: boolean; wantsLabel: number | null; siblingWants: number | null; lastSiblingText: string }> = [];
  let used = 0;
  let seenTags = 0;
  let matchedNodes = 0;
  let truncated = false;
  const maxTags = Math.max(64, maxChars * 8);
  for (const match of xml.matchAll(/<\/?([A-Za-z_][\w:.-]*)([^<>]*?)\s*\/?>/g)) {
    if (++seenTags > maxTags || displayed.length >= 512) { truncated = true; break; }
    const whole = match[0];
    const addLabel = (lineIndex: number, text: string) => {
      const extra = ` label=${JSON.stringify(text)}`;
      if (used + extra.length <= maxChars) { lines[lineIndex] += extra; used += extra.length; }
    };
    if (whole.startsWith('</')) {
      const closed = displayed.pop();
      // Still unlabeled at closing: let the next sibling's text name it.
      const last = displayed[displayed.length - 1];
      if (closed && closed.wantsLabel !== null && last) last.siblingWants = closed.wantsLabel;
      continue;
    }
    const attrs = parseAttrs(match[2] ?? '');
    const parent = displayed.at(-1);
    const parentInScope = parent?.inScope ?? true;
    const inScope = parentInScope && (!packageName || !attrs.package || attrs.package === packageName);
    const values = inScope ? usefulLine(attrs) : [];
    if (packageName && inScope && attrs.package === packageName) matchedNodes++;
    const depth = displayed.reduce((count, entry) => count + (entry.shown ? 1 : 0), 0);
    const ownText = attrs.text || attrs['content-desc'] || '';
    if (inScope && ownText) {
      // The nearest open ancestor still waiting for a label takes this text; else a closed previous sibling.
      const waiting = [...displayed].reverse().find((entry) => entry.wantsLabel !== null);
      if (waiting && waiting.wantsLabel !== null) { addLabel(waiting.wantsLabel, ownText); waiting.wantsLabel = null; }
      else if (parent && parent.siblingWants !== null) { addLabel(parent.siblingWants, ownText); parent.siblingWants = null; }
      if (parent) parent.lastSiblingText = ownText;
    }
    let lineIndex: number | null = null;
    if (values.length) {
      const row = `${'  '.repeat(Math.min(depth, Math.floor(maxChars / 2)))}${values.join(' ')}`;
      const extra = row.length + (lines.length ? 1 : 0);
      if (used + extra > maxChars) { truncated = true; break; }
      lines.push(row);
      lineIndex = lines.length - 1;
      used += extra;
    }
    let wantsLabel = lineIndex !== null && !ownText && (attrs.clickable === 'true' || attrs.scrollable === 'true') ? lineIndex : null;
    // A leaf control without text (a Switch) takes the text of the sibling drawn just before it.
    if (wantsLabel !== null && whole.endsWith('/>') && parent?.lastSiblingText) { addLabel(wantsLabel, parent.lastSiblingText); wantsLabel = null; }
    if (!whole.endsWith('/>')) displayed.push({ shown: values.length > 0, inScope, wantsLabel, siblingWants: null, lastSiblingText: '' });
    else if (wantsLabel !== null && parent) parent.siblingWants = wantsLabel;
  }
  return { tree: lines.join('\n'), truncated, matchedNodes };
}

export function projectUiXml(xml: string, outputMaxChars = 8000): string {
  return projectUiXmlBounded(xml, outputMaxChars).tree;
}

/**
 * System windows the app itself opens (document picker, permission dialog) and that an
 * interaction may address when the caller passes `allowSystemUi`. Never the launcher or
 * another user app.
 */
export const SYSTEM_UI_PACKAGES: ReadonlySet<string> = new Set([
  'android',
  'com.android.systemui',
  'com.android.documentsui',
  'com.google.android.documentsui',
  'com.android.permissioncontroller',
  'com.google.android.permissioncontroller',
  'com.android.intentresolver',
]);

export type ScreenCheck =
  | { ok: true; focused: string; viaSystemUi: boolean }
  | { ok: false; message: string; focused?: string };

/** Reads `dumpsys window` once: refuses a locked or dark screen, then checks who owns the focus. */
export async function checkForeground(packageName: string, run: UiTreeRun, allowSystemUi = false): Promise<ScreenCheck> {
  const lock = await run([...FOCUS_ARGV], FOCUS_TIMEOUT_MS);
  if (!lock.ok) return { ok: false, message: lock.timedOut ? 'The screen check timed out.' : `Cannot check the screen state:${redact(lock.stderr).slice(0, 500)}` };
  if (/mDreamingLockscreen\s*=\s*true|isStatusBarKeyguard\s*=\s*true|mKeyguardShowing\s*=\s*true/i.test(lock.stdout)) {
    return { ok: false, message: 'The Android screen is locked; unlock it to inspect the interface.' };
  }
  if (/mScreenOn\s*=\s*false|mAwake\s*=\s*false|mDisplayState\s*=\s*OFF/i.test(lock.stdout)) {
    return { ok: false, message: 'The Android screen is off; wake it to inspect the interface.' };
  }
  const focused = focusedPackage(lock.stdout) ?? '';
  if (focused === packageName) return { ok: true, focused, viaSystemUi: false };
  if (allowSystemUi && SYSTEM_UI_PACKAGES.has(focused)) return { ok: true, focused, viaSystemUi: true };
  return { ok: false, focused, message: `The application ${packageName} is not in the foreground (focus: ${focused || 'unknown'}); action refused.` };
}

export type UiCapture =
  | { ok: true; xml: string; focused: string; viaSystemUi: boolean; truncated: boolean }
  | { ok: false; message: string; focused?: string };

/** Screen state and focus gate, then one `uiautomator dump` to stdout. The XML never leaves the module boundary unprojected. */
export async function captureUiXml(packageName: string, run: UiTreeRun, allowSystemUi = false): Promise<UiCapture> {
  const screen = await checkForeground(packageName, run, allowSystemUi);
  if (!screen.ok) return screen;
  const capture = await run(['exec-out', 'uiautomator', 'dump', '/dev/tty'], 5000);
  if (!capture.ok) {
    const detail = redact(capture.stderr || capture.stdout || capture.error || '').slice(0, 500);
    if (/flag_secure|secure window/i.test(detail)) return { ok: false, message: 'A FLAG_SECURE window prevents inspecting the interface.' };
    return { ok: false, message: capture.timedOut ? 'The UI capture timed out after 5 seconds.' : `UI capture failed: ${detail || 'unknown ADB error'}` };
  }
  if (!/<(?:hierarchy|node)\b/.test(capture.stdout)) return { ok: false, message: 'The UI capture holds no readable tree; the screen may be off or a FLAG_SECURE window may be showing.' };
  return { ok: true, xml: capture.stdout, focused: screen.focused, viaSystemUi: screen.viaSystemUi, truncated: Boolean((capture as typeof capture & { isStdoutTruncated?: boolean }).isStdoutTruncated) };
}

export async function getUiTree(
  serial: string,
  packageName: string,
  outputMaxChars = 8000,
  run: UiTreeRun = async (argv, timeoutMs) => runAdb(argv, serial, { timeoutMs, outputMaxChars: 4 * 1024 * 1024 }),
  filter = '',
): Promise<{ ok: true; serial: string; package: string; tree: string; partial: boolean; filtered?: number } | { ok: false; message: string }> {
  const capture = await captureUiXml(packageName, run);
  if (!capture.ok) return { ok: false, message: capture.message.replace('action refused', 'no UI capture was returned') };
  const projection = projectUiXmlBounded(capture.xml, filter ? outputMaxChars * 4 : outputMaxChars, packageName);
  if (projection.matchedNodes === 0) return { ok: false, message: `No UI node attributed to ${packageName}; the capture was refused.` };
  if (!filter) return { ok: true, serial, package: packageName, tree: projection.tree, partial: projection.truncated || capture.truncated };
  let regex: RegExp;
  try { regex = new RegExp(filter, 'i'); } catch { return { ok: false, message: `Filtre invalide : ${filter}` }; }
  const kept = projection.tree.split('\n').filter((line) => regex.test(line));
  const tree = kept.join('\n').slice(0, outputMaxChars);
  return { ok: true, serial, package: packageName, tree, partial: projection.truncated || capture.truncated || tree.length < kept.join('\n').length, filtered: kept.length };
}
