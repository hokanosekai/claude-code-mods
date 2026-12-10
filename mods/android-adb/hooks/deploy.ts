// One confirmed step for the dev loop that followed every build: install the debug APK of the
// current repository, clear logcat, launch the app, optionally start the logcat follow.
// Building is not part of it: gradle stays a project command in Bash.

import { findCurrentRepoGradleFiles, type TargetsModApi } from './targets';

export const deployToolSchema = {
  name: 'adb_deploy',
  description: 'After a build: installs the APK (adb install -r), clears logcat, launches the app and starts the logcat follow if asked, with a single confirmation. Without apk, takes the debug APK of the Gradle module of the current repository. Never runs gradle.',
  inputSchema: { type: 'object', properties: {
    serial: { type: 'string', description: 'Target ADB serial.' },
    package: { type: 'string', description: 'applicationId to launch.' },
    apk: { type: 'string', description: 'APK path, relative to the repository or absolute (detected otherwise: <module>/build/outputs/apk/debug/*.apk).' },
    launch: { type: 'boolean', description: 'Launch the app after installation (true by default).' },
    clearLogcat: { type: 'boolean', description: 'Clear logcat before launching (true by default).' },
    follow: { type: 'boolean', description: 'Start the continuous logcat capture after launching (false by default).' },
    tags: { type: 'array', description: 'Logcat filterspecs for the follow (e.g. ["MyApp:V","AndroidRuntime:E"]).', items: { type: 'string' } },
  }, additionalProperties: false },
} as const;

export type DeployDeps = {
  targets: TargetsModApi;
  repoRoot: () => Promise<string>;
  ask: (question: string, options: string[]) => Promise<string>;
  install: (apkPath: string) => Promise<{ ok: boolean; message: string }>;
  clearLogcat: () => Promise<{ ok: boolean; message?: string }>;
  launch: () => Promise<{ ok: boolean; message: string }>;
  follow?: (tags: string[]) => Promise<{ ok: boolean; message?: string }>;
  /** Resolves true once the app has a PID after launch; the follow needs it. */
  waitForPid?: () => Promise<boolean>;
};

/** Debug APKs of the application modules of the repo: `<module>/build/outputs/apk/debug/*.apk`, test APKs excluded. */
export async function findDebugApks(api: TargetsModApi, repoRoot: string): Promise<string[]> {
  const gradleFiles = await findCurrentRepoGradleFiles(api);
  const modules = [...new Set(gradleFiles.map((file) => file.replace(/\/build\.gradle(?:\.kts)?$/, '')).filter((dir) => dir !== repoRoot.replace(/\/$/, '')))];
  const apks: string[] = [];
  for (const module of modules) {
    const dir = `${module}/build/outputs/apk/debug`;
    let entries: Array<string | { name?: string; path?: string }> = [];
    try { entries = await api.fs.list(dir); } catch { continue; }
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry.split('/').at(-1) ?? '' : entry.name ?? entry.path?.split('/').at(-1) ?? '';
      if (/\.apk$/.test(name) && !/androidTest/i.test(name)) apks.push(`${dir}/${name}`);
    }
  }
  return apks.sort();
}

export async function runDeploy(args: Record<string, unknown>, serial: string, packageName: string, deps: DeployDeps) {
  const failure = (message: string, extra: Record<string, unknown> = {}) => ({ tool: 'adb_deploy', ok: false, serial, package: packageName, message, ...extra });
  let apk = typeof args.apk === 'string' && args.apk.trim() ? args.apk.trim() : '';
  if (!apk) {
    const root = await deps.repoRoot();
    const found = await findDebugApks(deps.targets, root);
    if (found.length === 0) return failure('No debug APK found under <module>/build/outputs/apk/debug/. Run the build (gradlew :app:assembleDebug) or pass apk.');
    if (found.length > 1) return failure(`Several debug APKs found, pass apk: ${found.join(', ')}`, { candidates: found });
    apk = found[0] ?? '';
  }
  const launch = args.launch !== false;
  const clear = args.clearLogcat !== false;
  const follow = args.follow === true;
  const tags = Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === 'string') : [];
  const steps = [`adb -s ${serial} install -r ${apk}`, ...(clear ? [`adb -s ${serial} logcat -c`] : []), ...(launch ? [`lancement de ${packageName}`] : []), ...(follow ? [`suivi logcat${tags.length ? ` (${tags.join(' ')})` : ''}`] : [])];
  let answer = '';
  try { answer = await deps.ask([`Steps:`, ...steps.map((step) => `  ${step}`), `Target serial: ${serial}`, 'Confirm the deployment?'].join('\n'), ['Yes, deploy', 'Cancel']); }
  catch { return failure('Deployment cancelled or confirmation unavailable.'); }
  if (answer !== 'Yes, deploy') return failure('Deployment cancelled.');
  const done: string[] = [];
  const install = await deps.install(apk);
  if (!install.ok) return failure(`Installation failed: ${install.message}`, { steps: done });
  done.push('install');
  if (clear) {
    const cleared = await deps.clearLogcat();
    if (!cleared.ok) return failure(`Clearing logcat failed: ${cleared.message ?? ''}`, { steps: done });
    done.push('clear-logcat');
  }
  if (launch) {
    const launched = await deps.launch();
    if (!launched.ok) return failure(`Launch failed: ${launched.message}`, { steps: done });
    done.push('launch');
  }
  if (follow && deps.follow) {
    // `am start` returns before the process exists: wait for the PID, then start the follow. A follow that
    // still cannot start does not undo a deployment that worked: ok stays true, with a warning.
    const up = deps.waitForPid ? await deps.waitForPid() : true;
    const started = up ? await deps.follow(tags) : { ok: false, message: 'no PID after launch' };
    if (!started.ok) return { tool: 'adb_deploy', ok: true, serial, package: packageName, message: `Deployed: ${done.join(' → ')}; logcat follow not started (${started.message ?? 'error'}). Run adb_logcat_follow start once the app is running.`, apk, steps: done, followWarning: started.message ?? 'follow not started' };
    done.push('follow');
  }
  return { tool: 'adb_deploy', ok: true, serial, package: packageName, message: `Deployed: ${done.join(' → ')}.`, apk, steps: done };
}
