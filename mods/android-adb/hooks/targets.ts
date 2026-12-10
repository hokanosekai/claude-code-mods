import { listAdbDevices, runAdbDiagnostic, type AdbResult } from './adb';

export type AndroidDevice = {
  serial: string;
  state: string;
  details: string;
};

export type DeviceChoice = {
  selected: AndroidDevice | null;
  choices: AndroidDevice[];
  reason?: 'no-available-device' | 'multiple-devices';
};

export type GradleVariant = { name: string; applicationId: string };
export type GradleVariants = GradleVariant[] | { unresolved: true; reason: string };

export function parseInstalledPackages(output: string): string[] {
  return [...new Set(output.split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(/^package:([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+)$/);
    return match?.[1] ? [match[1]] : [];
  }))].sort();
}

export function parseAdbDevices(output: string): AndroidDevice[] {
  const devices: AndroidDevice[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices attached')) continue;
    const match = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match) continue;
    devices.push({ serial: match[1] ?? '', state: match[2] ?? '', details: match[3] ?? '' });
  }
  return devices;
}

export function chooseDevice(devices: AndroidDevice[], defaultSerial: string, storedSerial: string): DeviceChoice {
  const available = devices.filter((device) => device.state === 'device');
  const preferred = [defaultSerial, storedSerial].find((serial) => serial && available.some((device) => device.serial === serial));
  if (preferred) return { selected: available.find((device) => device.serial === preferred) ?? null, choices: devices };
  if (available.length === 1) return { selected: available[0] ?? null, choices: devices };
  if (available.length > 1) return { selected: null, choices: devices, reason: 'multiple-devices' };
  return { selected: null, choices: devices, reason: 'no-available-device' };
}

export async function resolveDevice(options: {
  defaultSerial: string;
  storedSerial: string;
  listDevices?: () => Promise<Pick<AdbResult, 'ok' | 'stdout' | 'error'>>;
}): Promise<DeviceChoice> {
  const result = await (options.listDevices ?? (() => listAdbDevices()))();
  if (!result.ok) throw new Error(result.error ?? 'Cannot list ADB devices.');
  return chooseDevice(parseAdbDevices(result.stdout), options.defaultSerial, options.storedSerial);
}

export async function runSelectedAdbDiagnostic(
  argvTail: string[],
  selected: AndroidDevice | null,
  explicitSerial = '',
  options: Parameters<typeof runAdbDiagnostic>[2] = {},
): Promise<AdbResult> {
  const serial = explicitSerial || selected?.serial;
  if (!serial) throw new Error('No authorized Android device selected.');
  const deviceList = await listAdbDevices(options);
  if (!deviceList.ok) throw new Error(deviceList.error ?? 'Cannot validate the ADB target.');
  const isAvailable = parseAdbDevices(deviceList.stdout).some((device) => device.serial === serial && device.state === 'device');
  if (!isAvailable) throw new Error(`ADB serial "${serial}" is absent or unavailable.`);
  return runAdbDiagnostic(argvTail, serial, options);
}

function matchingBrace(source: string, open: number): number {
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let index = open; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return index;
  }
  return -1;
}

function blockBody(source: string, expression: RegExp): string | null {
  const match = expression.exec(source);
  if (!match || match.index === undefined) return null;
  const open = source.indexOf('{', match.index + match[0].length - 1);
  const close = matchingBrace(source, open);
  return close < 0 ? null : source.slice(open + 1, close);
}

function namedBlocks(source: string): Array<{ name: string; body: string }> {
  const result: Array<{ name: string; body: string }> = [];
  const header = /(?:^|[;\n\r])\s*([A-Za-z_][\w]*)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = header.exec(source))) {
    const open = source.indexOf('{', match.index + match[0].length - 1);
    const close = matchingBrace(source, open);
    if (close < 0) continue;
    result.push({ name: match[1] ?? '', body: source.slice(open + 1, close) });
    header.lastIndex = close + 1;
  }
  return result;
}

function staticString(body: string, key: string): { value: string | null; dynamic: boolean } {
  const expression = new RegExp(`\\b${key}\\s*(?:(?:=|\\+=)\\s*|\\s+)([^\\n;]+)`);
  const match = expression.exec(body);
  if (!match) return { value: '', dynamic: false };
  const literal = (match[1] ?? '').trim().match(/^["']([^"']*)["']$/);
  return literal ? { value: literal[1] ?? '', dynamic: false } : { value: null, dynamic: true };
}

function staticStringList(body: string, key: string): { values: string[]; dynamic: boolean } {
  const expression = new RegExp(`\\b${key}\\s*(?:=|\\+=)\\s*([^\\n;]+)`);
  const match = expression.exec(body);
  if (!match) return { values: [], dynamic: false };
  const source = (match[1] ?? '').trim();
  const values = [...source.matchAll(/["']([^"']*)["']/g)].map((item) => item[1] ?? '');
  const remainder = source.replace(/["'][^"']*["']/g, '').replace(/[\[\],\s]/g, '');
  return { values, dynamic: remainder.length > 0 || values.length === 0 };
}

export function parseGradleVariants(source: string): GradleVariants {
  const android = blockBody(source, /\bandroid\s*\{/);
  if (android === null) return { unresolved: true, reason: 'android-block-not-found' };
  const config = blockBody(android, /\bdefaultConfig\s*\{/);
  const baseResult = config ? staticString(config, 'applicationId') : { value: '', dynamic: false };
  if (baseResult.dynamic) return { unresolved: true, reason: 'dynamic-application-id' };
  const baseId = baseResult.value ?? '';
  if (!baseId) return { unresolved: true, reason: 'application-id-not-found' };
  const defaultSuffixResult = config ? staticString(config, 'applicationIdSuffix') : { value: '', dynamic: false };
  if (defaultSuffixResult.dynamic) return { unresolved: true, reason: 'dynamic-application-id-suffix' };
  const defaultSuffix = defaultSuffixResult.value ?? '';

  const buildTypesBlock = blockBody(android, /\bbuildTypes\s*\{/);
  const flavorsBlock = blockBody(android, /\bproductFlavors\s*\{/);
  const buildTypes = buildTypesBlock ? namedBlocks(buildTypesBlock) : [];
  const flavors = flavorsBlock ? namedBlocks(flavorsBlock) : [];
  const dimensionsResult = staticStringList(android, 'flavorDimensions');
  if (dimensionsResult.dynamic) return { unresolved: true, reason: 'dynamic-flavor-dimensions' };
  const dimensions = dimensionsResult.values;
  const normalizedBuildTypes = buildTypes.length ? buildTypes : [{ name: 'main', body: '' }];
  const flavorsByDimension = new Map<string, Array<{ name: string; suffix: string; applicationId: string }>>();
  for (const flavor of flavors) {
    const flavorDimension = staticString(flavor.body, 'dimension');
    if (flavorDimension.dynamic) return { unresolved: true, reason: 'dynamic-flavor-dimension' };
    const dimension = flavorDimension.value || (dimensions.length === 1 ? dimensions[0] : dimensions.length === 0 ? 'default' : '');
    if (!dimension) return { unresolved: true, reason: 'flavor-dimension-not-found' };
    const result = staticString(flavor.body, 'applicationIdSuffix');
    if (result.dynamic) return { unresolved: true, reason: 'dynamic-application-id-suffix' };
    const flavorApplicationId = staticString(flavor.body, 'applicationId');
    if (flavorApplicationId.dynamic) return { unresolved: true, reason: 'dynamic-application-id' };
    const group = flavorsByDimension.get(dimension) ?? [];
    group.push({ name: flavor.name, suffix: result.value ?? '', applicationId: flavorApplicationId.value ?? '' });
    flavorsByDimension.set(dimension, group);
  }
  if (dimensions.some((dimension) => !flavorsByDimension.has(dimension))) {
    return { unresolved: true, reason: 'flavor-dimension-has-no-flavors' };
  }
  if (!flavors.length) flavorsByDimension.set('default', [{ name: '', suffix: '', applicationId: '' }]);
  const dimensionOrder = dimensions.length ? dimensions : [...flavorsByDimension.keys()];
  let combinations: Array<Array<{ name: string; suffix: string; applicationId: string }>> = [[]];
  for (const dimension of dimensionOrder) {
    const group = flavorsByDimension.get(dimension);
    if (!group) return { unresolved: true, reason: 'flavor-dimension-not-found' };
    combinations = combinations.flatMap((combination) => group.map((flavor) => [...combination, flavor]));
  }

  const buildSuffixes: Array<{ name: string; suffix: string }> = [];
  for (const buildType of normalizedBuildTypes) {
    const result = staticString(buildType.body, 'applicationIdSuffix');
    if (result.dynamic) return { unresolved: true, reason: 'dynamic-application-id-suffix' };
    buildSuffixes.push({ name: buildType.name, suffix: result.value ?? '' });
  }

  const variants: GradleVariant[] = [];
  for (const combination of combinations) {
    for (const buildType of buildSuffixes) {
      const flavorIds = combination.map((flavor) => flavor.applicationId).filter(Boolean);
      if (new Set(flavorIds).size > 1) return { unresolved: true, reason: 'conflicting-flavor-application-id' };
      const names = [...combination.map((flavor) => flavor.name), ...(buildType.name === 'main' ? [] : [buildType.name])].filter(Boolean);
      const name = names.map((part, index) => index ? part.charAt(0).toUpperCase() + part.slice(1) : part).join('') || 'main';
      const flavorSuffix = combination.map((flavor) => flavor.suffix).join('');
      variants.push({ name, applicationId: `${flavorIds[0] || baseId}${defaultSuffix}${flavorSuffix}${buildType.suffix}` });
    }
  }
  return variants;
}

export function collectGradleVariants(
  sources: Array<{ path: string; content: string }>,
  appIdOverride = '',
): GradleVariants {
  if (appIdOverride.trim()) return [{ name: 'override', applicationId: appIdOverride.trim() }];
  const variants: GradleVariant[] = [];
  for (const source of sources) {
    const parsed = parseGradleVariants(source.content);
    if (!Array.isArray(parsed)) {
      // A root build file (plugins only) or a non-Android module has no `android {}` block; a library
      // module has one without applicationId. Both are skipped, only a dynamic application id is fatal.
      if (parsed.reason === 'application-id-not-found' || parsed.reason === 'android-block-not-found') continue;
      return parsed;
    }
    variants.push(...parsed);
  }
  const unique = new Map<string, GradleVariant>();
  for (const variant of variants) unique.set(variant.applicationId, variant);
  return unique.size ? [...unique.values()] : { unresolved: true, reason: 'application-id-not-found' };
}

export type FsEntry = string | { path?: string; name?: string; kind?: string; size?: number; isLink?: boolean };
export type FsList = (path: string) => Promise<FsEntry[]>;
export type SessionRepository = { root: string };

const excludedDirectories = new Set(['build', '.gradle', 'node_modules']);
const maxGradleDepth = 5;

function entryPath(entry: FsEntry, parent: string): string {
  if (typeof entry === 'string') return entry.startsWith('/') ? entry : `${parent.replace(/\/$/, '')}/${entry}`;
  const value = entry.path ?? entry.name ?? '';
  return value.startsWith('/') ? value : `${parent.replace(/\/$/, '')}/${value}`;
}

export async function findGradleFiles(root: string, list: FsList, depthLimit = maxGradleDepth): Promise<string[]> {
  const pending: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
  const found: string[] = [];
  while (pending.length) {
    const current = pending.shift()!;
    if (current.depth > depthLimit) continue;
    const entries = await list(current.path);
    for (const entry of entries) {
      const path = entryPath(entry, current.path);
      const name = path.split('/').filter(Boolean).at(-1) ?? '';
      if (typeof entry !== 'string' && entry.isLink) continue;
      if (excludedDirectories.has(name)) continue;
      // The engine's FsEntry.kind is 'file' | 'dir' | 'other' ('directory' never matched, so no subfolder was ever scanned).
      const isDirectory = typeof entry !== 'string' && entry.kind === 'dir';
      if (isDirectory && current.depth < depthLimit) pending.push({ path, depth: current.depth + 1 });
      else if (/^build\.gradle(?:\.kts)?$/.test(name)) found.push(path);
    }
  }
  return found.sort();
}

export async function canonicalRepoPath(path: string, stat: (path: string, options: { resolve: true }) => Promise<{ realPath?: string }>): Promise<string> {
  const result = await stat(path, { resolve: true });
  if (!result.realPath) throw new Error('Cannot resolve the canonical path of the repository.');
  return result.realPath;
}

export function repoStoreKey(canonicalRepo: string): string {
  return canonicalRepo;
}

export async function persistRepoSelection<T>(
  repoPath: string,
  selection: T,
  stat: (path: string, options: { resolve: true }) => Promise<{ realPath?: string }>,
  store: { set: (key: string, value: T) => Promise<unknown> },
): Promise<void> {
  const canonical = await canonicalRepoPath(repoPath, stat);
  await store.set(repoStoreKey(canonical), selection);
}

type ModFsEntry = { path?: string; name: string; kind: string; size: number; isLink: boolean };
export type TargetsModApi = {
  fs: {
    list: (path: string) => Promise<ModFsEntry[]>;
    stat: (path: string, options: { resolve: true }) => Promise<{ realPath?: string }>;
    read: (path: string) => Promise<string>;
  };
  session: {
    repo: () => SessionRepository | null | Promise<SessionRepository | null>;
    cwd: () => string | Promise<string>;
  };
  store: {
    get: (key: string) => Promise<unknown>;
    set: (key: string, value: unknown) => Promise<unknown>;
  };
};

export async function currentRepoPath(api: TargetsModApi): Promise<string> {
  // The repository root (the main checkout for a worktree) keys the persisted selection; cwd only when there is no repo.
  const repo = await api.session.repo();
  return repo?.root || await api.session.cwd();
}

export async function findCurrentRepoGradleFiles(api: TargetsModApi): Promise<string[]> {
  const repo = await currentRepoPath(api);
  const canonical = await canonicalRepoPath(repo, api.fs.stat);
  return findGradleFiles(canonical, (path) => api.fs.list(path));
}

export async function resolveCurrentRepoVariants(appIdOverride = '', api: TargetsModApi): Promise<GradleVariants> {
  const files = await findCurrentRepoGradleFiles(api);
  const sources = await Promise.all(files.map(async (path) => ({ path, content: await api.fs.read(path) })));
  return collectGradleVariants(sources, appIdOverride);
}

export async function getRepoSelection<T>(api: TargetsModApi): Promise<T | undefined> {
  const repo = await currentRepoPath(api);
  const canonical = await canonicalRepoPath(repo, api.fs.stat);
  return await api.store.get(repoStoreKey(canonical)) as T | undefined;
}

export async function setRepoSelection<T>(selection: T, api: TargetsModApi): Promise<void> {
  const repo = await currentRepoPath(api);
  await persistRepoSelection(repo, selection, api.fs.stat, api.store);
}
