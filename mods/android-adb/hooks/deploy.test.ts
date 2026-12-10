import { describe, expect, test } from 'claude-code/testing';
import { findDebugApks, runDeploy } from './deploy';

const PKG = 'com.example.app';

function targets(tree: Record<string, Array<{ name: string; kind: string }>>) {
  return {
    fs: {
      list: async (path: string) => { if (!(path in tree)) throw new Error(`ENOENT ${path}`); return (tree[path] ?? []).map((entry) => ({ ...entry, size: 0, isLink: false })); },
      stat: async (path: string) => ({ realPath: path }),
      read: async () => '',
    },
    session: { repo: async () => ({ root: '/repo' }), cwd: async () => '/repo' },
    store: { get: async () => undefined, set: async () => {} },
  };
}

const TREE = {
  '/repo': [{ name: 'app', kind: 'dir' }, { name: 'build.gradle.kts', kind: 'file' }, { name: 'third_party', kind: 'dir' }],
  '/repo/app': [{ name: 'build.gradle.kts', kind: 'file' }, { name: 'build', kind: 'dir' }],
  '/repo/third_party': [{ name: 'lib', kind: 'dir' }],
  '/repo/third_party/lib': [{ name: 'build.gradle.kts', kind: 'file' }],
  '/repo/app/build/outputs/apk/debug': [{ name: 'app-debug.apk', kind: 'file' }, { name: 'app-debug-androidTest.apk', kind: 'file' }, { name: 'output-metadata.json', kind: 'file' }],
};

describe('adb_deploy', () => {
  test('finds the debug APK of the application module and skips the test APK', async () => {
    expect(await findDebugApks(targets(TREE), '/repo')).toEqual(['/repo/app/build/outputs/apk/debug/app-debug.apk']);
  });

  test('runs install, clear, launch and follow after one confirmation', async () => {
    const steps: string[] = [];
    const result = await runDeploy({ follow: true, tags: ['MyApp:V'] }, 'device-1', PKG, {
      targets: targets(TREE),
      repoRoot: async () => '/repo',
      ask: async (question) => { steps.push(`ask:${question.split('\n').length}`); return 'Yes, deploy'; },
      install: async (apk) => { steps.push(`install:${apk}`); return { ok: true, message: 'ok' }; },
      clearLogcat: async () => { steps.push('clear'); return { ok: true }; },
      launch: async () => { steps.push('launch'); return { ok: true, message: 'ok' }; },
      follow: async (tags) => { steps.push(`follow:${tags.join(',')}`); return { ok: true }; },
    });
    expect(result.ok).toBe(true);
    expect(steps).toEqual(['ask:7', 'install:/repo/app/build/outputs/apk/debug/app-debug.apk', 'clear', 'launch', 'follow:MyApp:V']);
  });

  test('stops at a failed install and reports the steps done; a declined dialog runs nothing', async () => {
    const steps: string[] = [];
    const base = {
      targets: targets(TREE), repoRoot: async () => '/repo',
      install: async () => { steps.push('install'); return { ok: false, message: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' }; },
      clearLogcat: async () => { steps.push('clear'); return { ok: true }; },
      launch: async () => { steps.push('launch'); return { ok: true, message: 'ok' }; },
    };
    const failed = await runDeploy({}, 'device-1', PKG, { ...base, ask: async () => 'Yes, deploy' });
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain('INSTALL_FAILED_UPDATE_INCOMPATIBLE');
    expect(steps).toEqual(['install']);
    const declined = await runDeploy({}, 'device-1', PKG, { ...base, ask: async () => 'Cancel' });
    expect(declined.ok).toBe(false);
    expect(steps).toEqual(['install']);
  });

  test('asks for apk when none or several are found', async () => {
    const none = await runDeploy({}, 'device-1', PKG, { targets: targets({ '/repo': [] }), repoRoot: async () => '/repo', ask: async () => 'Yes, deploy', install: async () => ({ ok: true, message: '' }), clearLogcat: async () => ({ ok: true }), launch: async () => ({ ok: true, message: '' }) });
    expect(none.ok).toBe(false);
    expect(none.message).toContain('No debug APK');
    const two = { ...TREE, '/repo/app/build/outputs/apk/debug': [{ name: 'app-free-debug.apk', kind: 'file' }, { name: 'app-pro-debug.apk', kind: 'file' }] };
    const several = await runDeploy({}, 'device-1', PKG, { targets: targets(two), repoRoot: async () => '/repo', ask: async () => 'Yes, deploy', install: async () => ({ ok: true, message: '' }), clearLogcat: async () => ({ ok: true }), launch: async () => ({ ok: true, message: '' }) });
    expect(several.ok).toBe(false);
    expect((several as { candidates?: string[] }).candidates).toHaveLength(2);
  });
});
