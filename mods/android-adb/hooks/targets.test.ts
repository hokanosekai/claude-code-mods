import { describe, expect, test } from 'claude-code/testing';
import {
  chooseDevice,
  parseAdbDevices,
  parseGradleVariants,
  runSelectedAdbDiagnostic,
  findGradleFiles,
  canonicalRepoPath,
  persistRepoSelection,
  repoStoreKey,
  collectGradleVariants,
  parseInstalledPackages,
  currentRepoPath,
} from './targets';

describe('Android target resolution', () => {
  test('parses only valid installed app package rows', () => {
    expect(parseInstalledPackages('package:io.github.example.app\nnot a package\npackage:io.github.example.app\npackage:com.other_app')).toEqual(['com.other_app', 'io.github.example.app']);
  });

  test('parses device, emulator and Wi-Fi serials while retaining unavailable states', () => {
    expect(parseAdbDevices([
      'List of devices attached',
      'R58M123456A device product:foo model:Pixel_8',
      'emulator-5554 device product:sdk',
      '192.168.1.20:5555 device product:foo',
      'offline-1 offline',
      'unauthorized-1 unauthorized',
    ].join('\n'))).toEqual([
      { serial: 'R58M123456A', state: 'device', details: 'product:foo model:Pixel_8' },
      { serial: 'emulator-5554', state: 'device', details: 'product:sdk' },
      { serial: '192.168.1.20:5555', state: 'device', details: 'product:foo' },
      { serial: 'offline-1', state: 'offline', details: '' },
      { serial: 'unauthorized-1', state: 'unauthorized', details: '' },
    ]);
  });

  test('chooses default, then valid stored serial, then the unique available device', () => {
    const devices = parseAdbDevices('a device\nb offline\nc device');
    expect(chooseDevice(devices, 'c', 'a').selected?.serial).toBe('c');
    expect(chooseDevice(devices, 'missing', 'a').selected?.serial).toBe('a');
    expect(chooseDevice(parseAdbDevices('a device'), '', '').selected?.serial).toBe('a');
  });

  test('returns explicit choices rather than guessing with multiple devices or a stale selection', () => {
    const devices = parseAdbDevices('a device\nb device\nc unauthorized');
    expect(chooseDevice(devices, '', 'stale')).toEqual({
      selected: null,
      choices: devices,
      reason: 'multiple-devices',
    });
    expect(chooseDevice(parseAdbDevices('a offline'), '', 'a')).toEqual({
      selected: null,
      choices: [{ serial: 'a', state: 'offline', details: '' }],
      reason: 'no-available-device',
    });
  });

  test('forms application ids from static flavors and applicationIdSuffix', () => {
    const variants = parseGradleVariants(`
      android {
        defaultConfig { applicationId = "com.example.app" }
        buildTypes {
          debug { applicationIdSuffix = ".debug" }
        }
        flavorDimensions += "tier"
        productFlavors {
          free { dimension = "tier"; applicationIdSuffix = ".free" }
          paid { dimension = "tier" }
        }
      }
    `);
    expect(variants).toEqual([
      { name: 'freeDebug', applicationId: 'com.example.app.free.debug' },
      { name: 'paidDebug', applicationId: 'com.example.app.debug' },
    ]);
  });

  test('marks dynamic identifiers as unresolved and never guesses a package', () => {
    expect(parseGradleVariants('android { defaultConfig { applicationId = project.property("appId") } }')).toEqual({
      unresolved: true,
      reason: 'dynamic-application-id',
    });
    expect(parseGradleVariants('android { defaultConfig { applicationId = "com.example" } }')).toEqual([
      { name: 'main', applicationId: 'com.example' },
    ]);
  });

  test('supports Groovy literals and a flavor-specific applicationId', () => {
    expect(parseGradleVariants(`android {
      defaultConfig { applicationId "com.example.base" }
      productFlavors {
        demo { applicationId "com.example.demo"; applicationIdSuffix ".internal" }
      }
    }`)).toEqual([{ name: 'demo', applicationId: 'com.example.demo.internal' }]);
  });

  test('applies defaultConfig applicationIdSuffix to each build variant', () => {
    expect(parseGradleVariants(`android {
      defaultConfig { applicationId "com.example.app"; applicationIdSuffix ".internal" }
      buildTypes { debug { applicationIdSuffix ".debug" } }
    }`)).toEqual([{ name: 'debug', applicationId: 'com.example.app.internal.debug' }]);
  });

  test('combines flavors across declared dimensions and composes their suffixes', () => {
    expect(parseGradleVariants(`android {
      defaultConfig { applicationId "com.example.app" }
      flavorDimensions += ["tier", "region"]
      productFlavors {
        free { dimension "tier"; applicationIdSuffix ".free" }
        paid { dimension "tier"; applicationIdSuffix ".paid" }
        us { dimension "region"; applicationIdSuffix ".us" }
        eu { dimension "region"; applicationIdSuffix ".eu" }
      }
    }`)).toEqual([
      { name: 'freeUs', applicationId: 'com.example.app.free.us' },
      { name: 'freeEu', applicationId: 'com.example.app.free.eu' },
      { name: 'paidUs', applicationId: 'com.example.app.paid.us' },
      { name: 'paidEu', applicationId: 'com.example.app.paid.eu' },
    ]);
  });

  test('skips the root build file and non-Android modules of a multi-module project', () => {
    // Shape of a typical project: root build.gradle.kts holds plugins only, app/ carries the android block.
    const sources = [
      { path: '/repo/build.gradle.kts', content: 'plugins {\n    alias(libs.plugins.android.application) apply false\n    alias(libs.plugins.kotlin.android) apply false\n}\n' },
      { path: '/repo/app/build.gradle.kts', content: 'plugins { alias(libs.plugins.android.application) }\nandroid {\n    namespace = "io.github.example.app"\n    compileSdk = 35\n    defaultConfig {\n        applicationId = "io.github.example.app"\n        minSdk = 29\n    }\n}\n' },
      { path: '/repo/third_party/lib/build.gradle.kts', content: 'android {\n    namespace = "io.github.example.lib"\n}\n' },
    ];
    expect(collectGradleVariants(sources)).toEqual([{ name: 'main', applicationId: 'io.github.example.app' }]);
    expect(collectGradleVariants([{ path: '/repo/build.gradle.kts', content: 'plugins { }' }])).toEqual({ unresolved: true, reason: 'application-id-not-found' });
  });

  test('ignores library modules, applies the configured override, and keeps dynamic modules unresolved', () => {
    const sources = [
      { path: 'lib/build.gradle', content: 'android { namespace "com.example.lib" }' },
      { path: 'app/build.gradle', content: 'android { defaultConfig { applicationId "com.example.app" } }' },
    ];
    expect(collectGradleVariants(sources)).toEqual([{ name: 'main', applicationId: 'com.example.app' }]);
    expect(collectGradleVariants([{ path: 'app/build.gradle', content: 'android { defaultConfig { applicationId project.property("id") } }' }], 'com.override.app'))
      .toEqual([{ name: 'override', applicationId: 'com.override.app' }]);
    expect(collectGradleVariants([{ path: 'app/build.gradle', content: 'android { defaultConfig { applicationId project.property("id") } }' }]))
      .toEqual({ unresolved: true, reason: 'dynamic-application-id' });
  });

  test('uses the selected serial for every follow-up device command', async () => {
    const invocation: string[][] = [];
    await runSelectedAdbDiagnostic(['shell', 'getprop', 'ro.product.model'], { serial: 'one', state: 'device', details: '' }, '', {
      adbPath: '/tools/adb',
      processRun: async (argv) => {
        invocation.push(argv);
        return argv[1] === 'devices'
          ? { stdout: 'one device\ntwo device', stderr: '', code: 0 }
          : { stdout: 'Pixel 8', stderr: '', code: 0 };
      },
    });
    expect(invocation).toEqual([
      ['/tools/adb', 'devices', '-l'],
      ['/tools/adb', '-s', 'one', 'shell', 'getprop', 'ro.product.model'],
    ]);
    invocation.length = 0;
    await runSelectedAdbDiagnostic(['get-state'], null, 'two', {
      adbPath: '/tools/adb',
      processRun: async (argv) => {
        invocation.push(argv);
        return argv[1] === 'devices'
          ? { stdout: 'one device\ntwo device', stderr: '', code: 0 }
          : { stdout: 'device', stderr: '', code: 0 };
      },
    });
    expect(invocation).toEqual([
      ['/tools/adb', 'devices', '-l'],
      ['/tools/adb', '-s', 'two', 'get-state'],
    ]);
  });

  test('refuses an explicit serial not currently authorized by adb devices', async () => {
    const invocation: string[][] = [];
    let rejected = false;
    try {
      await runSelectedAdbDiagnostic(['get-state'], null, 'stale', {
        processRun: async (argv) => {
          invocation.push(argv);
          return { stdout: 'other device', stderr: '', code: 0 };
        },
      });
    } catch (error) {
      rejected = String(error).includes('stale');
    }
    expect(rejected).toBe(true);
    expect(invocation).toEqual([['adb', 'devices', '-l']]);
  });

  test('finds Gradle files with bounded traversal and skips generated directories', async () => {
    const tree: Record<string, Array<{ name: string; kind: string; size?: number; isLink?: boolean }>> = {
      '/repo': [{ name: 'app', kind: 'dir' }, { name: 'build', kind: 'dir' }, { name: 'linked', kind: 'dir', isLink: true }, { name: 'build.gradle.kts', kind: 'file', size: 42 }],
      '/repo/app': [{ name: 'build.gradle', kind: 'file', size: 20 }, { name: 'src', kind: 'dir' }],
      '/repo/app/src': [{ name: 'nested', kind: 'dir' }],
      '/repo/app/src/nested': [{ name: 'build.gradle', kind: 'file', size: 20 }],
      '/repo/build': [{ name: 'ignored.gradle', kind: 'file', size: 10 }],
    };
    const visited: string[] = [];
    const files = await findGradleFiles('/repo', async (path) => {
      visited.push(path);
      return tree[path] ?? [];
    }, 2);
    expect(files).toEqual(['/repo/app/build.gradle', '/repo/build.gradle.kts']);
    expect(visited.includes('/repo/build')).toBe(false);
    expect(visited.includes('/repo/linked')).toBe(false);
    expect(visited.includes('/repo/app/src/nested')).toBe(false);
  });

  test('propagates a directory listing failure instead of returning partial Gradle results', async () => {
    let failed = false;
    try {
      await findGradleFiles('/repo', async (path) => {
        if (path === '/repo/app') throw new Error('permission denied');
        return [{ name: 'app', kind: 'dir', size: 0, isLink: false }];
      });
    } catch (error) {
      failed = String(error).includes('permission denied');
    }
    expect(failed).toBe(true);
  });

  test('resolves the repo before deriving its persistent store key', async () => {
    const calls: Array<[string, { resolve: true }]> = [];
    const stat = async (path: string, options: { resolve: true }) => {
      calls.push([path, options]);
      return { realPath: '/real/repo' };
    };
    let stored: [string, unknown] | undefined;
    await persistRepoSelection('/work/link', { serial: 'device-1' }, stat, {
      set: async (key, value) => { stored = [key, value]; },
    });
    expect(calls).toEqual([['/work/link', { resolve: true }]]);
    expect(stored).toEqual(['/real/repo', { serial: 'device-1' }]);
    expect(await canonicalRepoPath('/work/link', stat)).toBe('/real/repo');
  });

  test('uses the root field returned by session.repo before calling fs.stat', async () => {
    let inspectedPath = '';
    const api = {
      session: { repo: async () => ({ root: '/main-checkout', remote: null, internal: false, name: null }), cwd: async () => '/worktree/repo' },
      fs: { stat: async (path: string) => { inspectedPath = path; return { realPath: path }; }, list: async () => [], read: async () => '' },
      store: { get: async () => undefined, set: async () => {} },
    };
    expect(await currentRepoPath(api)).toBe('/main-checkout');
    await canonicalRepoPath(await currentRepoPath(api), api.fs.stat);
    expect(inspectedPath).toBe('/main-checkout');
  });
});
