import type { Register } from 'claude-code';
import { describe, expect, test } from 'claude-code/testing';
import { classifyBashCommand, installBashGuard } from './bash-guard';

describe('Bash ADB guard classifier', () => {
  test('leaves ordinary command argument globs alone', () => {
    for (const command of ['ls *.ts', 'rg TODO src/*.ts', 'cat foo*', 'echo a?b', 'grep foo *.log', 'timeout 1 ls *.ts', 'env ls *.ts', 'FOO=1 env ls *.ts', "env -S 'echo adb'", "echo env -S'adb reboot'"]) {
      expect(classifyBashCommand(command).kind).toBe('unrelated');
    }
  });

  test('finds adb after global flags and known wrappers', () => {
    for (const command of [
      'adb -s emulator-5554 -t 3 devices',
      'timeout 10 adb reboot',
      'env ANDROID_SERIAL=phone adb reboot',
      'nice command adb devices',
      'nohup time ./platform-tools/adb devices',
      '/opt/android/adb devices',
      './adb devices',
    ]) {
      expect(classifyBashCommand(command).kind).not.toBe('unrelated');
    }
  });

  test('refuses unresolved executable paths, unknown prefixes, malformed words and dangerous shell composition', () => {
    for (const command of [
      '$ANDROID_HOME/platform-tools/adb devices',
      'timeout 10 adb devices && adb reboot',
      'echo $(adb devices)',
      'echo `adb devices`',
      'adb "unterminated',
      'env X=$(touch /tmp/x) adb devices',
      'adb shell "getprop\npm clear com.example"',
      'a* reboot',
      './platform-tools/a* reboot',
      'timeout --foreground 10 a* reboot',
      'nice -n 10 a* reboot',
      'time -p a* reboot',
      'FOO=1 a* reboot',
      'FOO=1 ./a* reboot',
      'X=1 ./platform-tools/adb* reboot',
      'sudo adb* reboot',
      'sudo --preserve-env a* reboot',
      'sudo -u root a* reboot',
      'FOO=1 sudo --preserve-env a* reboot',
      'doas -u root a* reboot',
      'env --argv0=adb a* reboot',
      'FOO=1 env --argv0=adb a* reboot',
      'env -- a* reboot',
      'doas -- a* reboot',
      "env -S 'adb reboot'",
      "env --split-string='adb reboot'",
      'env -Sadb reboot',
      "env -S' adb reboot'",
      'FOO=1 timeout --verbose 10 a* reboot',
      'adb shell "getprop\npm clear com.example"',
      'a* reboot',
      './platform-tools/a* reboot',
    ]) {
      const result = classifyBashCommand(command);
      if (result.kind !== 'deny') throw new Error(`${command} => ${JSON.stringify(result)}`);
    }
    expect(classifyBashCommand("printf 'reboot\\n' | adb shell sh")).toMatchObject({ kind: 'deny', reason: 'adb shell fed by a pipe is refused.' });
    expect(classifyBashCommand('adb -s A devices; adb -s B devices').kind).toBe('deny');
  });

  test('tokenizes quoted and escaped direct arguments', () => {
    expect(classifyBashCommand('adb shell "getprop ro.build.version.release"').kind).toBe('allow');
    expect(classifyBashCommand('adb shell getprop ro\\.build\\.version\\.release').kind).toBe('allow');
    expect(classifyBashCommand('adb shell "pm clear com.example"').kind).toBe('deny');
  });

  test('denies destructive adb and fastboot commands', () => {
    for (const command of [
      'adb reboot', 'adb reboot-bootloader', 'adb root', 'adb disable-verity', 'adb remount',
      'adb uninstall com.example', 'fastboot devices', 'fastboot reboot',
      'adb shell su', 'adb shell rm /data/local/tmp/x', 'adb shell input tap 1 2',
      'adb shell pm uninstall com.example', 'adb shell pm clear com.example',
      'adb shell settings put system x y', 'adb shell wm size 100x100',
      'adb shell wm density 100', 'adb shell reboot', 'adb shell reboot bootloader',
    ]) expect(classifyBashCommand(command).kind).toBe('deny');
    expect(classifyBashCommand('adb logcat')).toMatchObject({ kind: 'deny', reason: 'add -d, or use adb_logcat / adb_logcat_follow.' });
    expect(classifyBashCommand('adb devices | cat').kind).toBe('allow');
    expect(classifyBashCommand('sleep 1; adb devices').kind).toBe('allow');
  });

  test('allows only explicit read commands and rejects blocking forms', () => {
    for (const command of [
      'adb devices', 'adb -d devices -l', 'adb logcat -d -t 20',
      'adb shell -t dumpsys window', 'adb shell -n getprop', 'adb shell -T pidof com.example',
      'adb shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER com.example',
      'adb exec-out screencap -p', 'adb exec-out uiautomator dump /dev/tty',
    ]) expect(classifyBashCommand(command).kind).toBe('allow');
    for (const command of [
      'adb logcat', 'adb logcat -v threadtime', 'adb wait-for-device', 'adb shell',
      'adb shell top', 'adb shell top -b', 'adb dumpsys window', 'adb foo',
      'adb logcat -d -G 8M', 'adb logcat -d --set-buffer-size 8M',
      'adb exec-out uiautomator dump /sdcard/tree.xml', 'adb exec-out uiautomator dump',
      'adb shell dumpsys batterystats --reset',
      'adb shell dumpsys battery set level 50', 'adb shell dumpsys battery unplug',
      'adb shell dumpsys deviceidle force-idle', 'adb shell dumpsys deviceidle unforce',
      'adb shell dumpsys deviceidle whitelist +com.example',
    ]) expect(classifyBashCommand(command).kind).toBe('deny');
    expect(classifyBashCommand('adb logcat -c').kind).toBe('confirm');
    expect(classifyBashCommand('adb -s emulator-5554 logcat -d --clear').kind).toBe('confirm');
  });

  test('allows recognized logcat filterspecs without a -s flag', () => {
    for (const command of ['adb logcat -d *:W', 'adb logcat -d Activity:V']) {
      expect(classifyBashCommand(command).kind).toBe('allow');
    }
  });

  test('marks mutations for confirmation, including transport changes', () => {
    for (const command of [
      'adb install app.apk', 'adb pull /sdcard/log.txt ./', 'adb push ./x /sdcard/x',
      'adb forward tcp:1234 tcp:1234', 'adb reverse tcp:1234 tcp:1234',
      'adb connect 192.0.2.1:5555', 'adb disconnect', 'adb pair 192.0.2.1:5555',
      'adb kill-server', 'adb start-server', 'adb usb', 'adb tcpip 5555',
      'adb shell am force-stop com.example', 'adb shell screencap -p',
    ]) expect(classifyBashCommand(command).kind).toBe('confirm');
  });

  test('extracts force-stop classification and serial options', () => {
    const classified = classifyBashCommand('adb -s emulator-5554 shell -t am force-stop com.example');
    expect(classified.kind).toBe('confirm');
    if (classified.kind === 'confirm') {
      expect(classified.forceStop).toBe(true);
      expect(classified.serial).toBe('emulator-5554');
    }
  });

  test('connect and pair prompts name their requested endpoint ahead of session serial', () => {
    const connect = classifyBashCommand('adb connect 192.0.2.4:5555');
    const pair = classifyBashCommand('adb pair 192.0.2.4:5555 123456');
    if (connect.kind === 'confirm') expect(connect.target).toBe('192.0.2.4:5555');
    else throw new Error(`connect classified as ${connect.kind}`);
    if (pair.kind === 'confirm') expect(pair.target).toBe('192.0.2.4:5555');
    else throw new Error(`pair classified as ${pair.kind}`);
  });

  test('connect confirmation shows the endpoint, not the selected device serial', async () => {
    let handler: ((api: any, event: any, next: any) => Promise<unknown>) | undefined;
    installBashGuard(((...args: any[]) => { handler = args[2]; return { catch() {} }; }) as Parameters<Register>[0]);
    const command = 'adb connect 192.0.2.4:5555';
    const api = {
      state: { get: async () => ({ value: 'emulator-5554' }) },
      ui: { ask: async (question: string) => {
        expect(question).toContain('Target serial:192.0.2.4:5555');
        expect(question).not.toContain('Target serial:emulator-5554');
        return 'Cancel';
      } },
    };
    await handler?.(api, { command }, () => ({ result: 'continued' }));
  });

  test('disconnect confirmation names its endpoint or all transports, not session selection', () => {
    const targeted = classifyBashCommand('adb disconnect 192.0.2.4:5555');
    const all = classifyBashCommand('adb disconnect');
    if (targeted.kind === 'confirm') expect(targeted.target).toBe('192.0.2.4:5555');
    else throw new Error(`targeted disconnect classified as ${targeted.kind}`);
    if (all.kind === 'confirm') expect(all.target).toBe('all connected devices (no serial given)');
    else throw new Error(`global disconnect classified as ${all.kind}`);
  });

  test('asks with the exact command and serial, and treats rejection as a denial', async () => {
    let handler: ((api: any, event: any, next: any) => Promise<unknown>) | undefined;
    installBashGuard(((...args: any[]) => { handler = args[2]; return { catch() {} }; }) as Parameters<Register>[0]);
    const command = 'adb -s emulator-5554 install app.apk';
    const api = {
      state: { get: async (ref: { key: string }) => ({ value: ref.key === 'serial' ? undefined : undefined }) },
      ui: { ask: async (question: string, options: string[]) => {
        expect(question).toContain(command);
        expect(question).toContain('Target serial:emulator-5554');
        expect(options).toEqual(['Yes, continue', 'Cancel']);
        throw new Error('dismissed');
      } },
    };
    const result = await handler?.(api, { command }, () => ({ result: 'continued' }));
    expect(result).toEqual({ deny: 'Confirmation unavailable or cancelled; command refused.' });
  });

  test('stores force-stop session approval only in session state', async () => {
    let handler: ((api: any, event: any, next: any) => Promise<unknown>) | undefined;
    installBashGuard(((...args: any[]) => { handler = args[2]; return { catch() {} }; }) as Parameters<Register>[0]);
    const state = { serial: 'emulator-5554', forceStopApproved: '' };
    let askCount = 0;
    const stateReads: string[] = [];
    const stateWrites: Array<[string, unknown]> = [];
    const api = {
      state: {
        get: async (ref: { plugin: string; key: string }) => {
          stateReads.push(`${ref.plugin}.${ref.key}`);
          return { value: state[ref.key as keyof typeof state] };
        },
        set: async (ref: { plugin: string; key: string }, value: unknown) => {
          stateWrites.push([`${ref.plugin}.${ref.key}`, value]);
          if (ref.key === 'forceStopApproved') state.forceStopApproved = String(value);
          return { version: 1 };
        },
      },
      ui: { ask: async (_question: string, options: string[]) => {
        askCount += 1;
        expect(options).toEqual(['Yes, continue', 'Yes, for this session', 'Cancel']);
        return 'Yes, for this session';
      } },
    };
    const command = 'adb shell am force-stop com.example';
    const next = () => ({ result: 'continued' });
    expect(await handler?.(api, { command }, next)).toEqual({ result: 'continued' });
    expect(state.forceStopApproved).toBe('emulator-5554|com.example');
    expect(await handler?.(api, { command }, next)).toEqual({ result: 'continued' });
    expect(askCount).toBe(1);
    expect(stateReads).toEqual([
      'android-adb.serial', 'android-adb.forceStopApproved',
      'android-adb.serial', 'android-adb.forceStopApproved',
    ]);
    expect(stateWrites).toEqual([['android-adb.forceStopApproved', 'emulator-5554|com.example']]);
    // Another package on the same device asks again: the approval is keyed serial|package.
    await handler?.(api, { command: 'adb shell am force-stop com.other' }, next);
    expect(askCount).toBe(2);
  });

  describe('fails closed', () => {
    type Handler = (api: any, event: any, next: any) => Promise<unknown>;
    let catcher: Handler | undefined;
    const install = (): Handler => {
      let handler: Handler | undefined;
      installBashGuard(((...args: any[]) => { handler = args[2]; return { catch: (fallback: Handler) => { catcher = fallback; } }; }) as Parameters<Register>[0]);
      if (!handler || !catcher) throw new Error('hook or .catch handler not registered');
      return handler;
    };
    const proceed = () => ({ result: 'continued' });

    test('a throwing $.state.get denies a command that needs a confirmation, it does not run unguarded', async () => {
      const handler = install();
      const api = {
        state: { get: async () => { throw new Error('state unavailable'); } },
        ui: { ask: async () => { throw new Error('the dialog must not open'); } },
      };
      const result = await handler(api, { command: 'adb -s emulator-5554 install app.apk' }, proceed);
      expect(result).toEqual({ deny: expect.stringContaining('could not classify') });
    });

    test('a throwing $.fs.read is refused (no dialog) for a script whose command text names adb', async () => {
      const handler = install();
      const api = {
        fs: { read: async () => { throw new Error('read failed'); } },
        session: { cwd: async () => '/repo' },
        state: { get: async () => ({ value: undefined }) },
      };
      expect(await handler(api, { command: './adb-helper.sh' }, proceed)).toEqual({ deny: expect.stringContaining('Confirmation unavailable') });
      expect(await handler(api, { command: 'bash scripts/adb_tap.sh 1 2' }, proceed)).toEqual({ deny: expect.stringContaining('Confirmation unavailable') });
    });

    test('a throwing $.session.cwd is refused (no dialog) for the same way for a relative adb script', async () => {
      const handler = install();
      const api = {
        fs: { read: async () => '' },
        session: { cwd: async () => { throw new Error('no cwd'); } },
        state: { get: async () => ({ value: undefined }) },
      };
      expect(await handler(api, { command: './adb-helper.sh' }, proceed)).toEqual({ deny: expect.stringContaining('Confirmation unavailable') });
    });

    test('an unreadable script that does not name adb is not blocked', async () => {
      const handler = install();
      const api = {
        fs: { read: async () => { throw new Error('read failed'); } },
        session: { cwd: async () => '/repo' },
        state: { get: async () => { throw new Error('state unavailable'); } },
      };
      expect(await handler(api, { command: './build.sh' }, proceed)).toEqual({ result: 'continued' });
      expect(await handler(api, { command: 'ls -la' }, proceed)).toEqual({ result: 'continued' });
    });

    test('a failure further down the chain is not mistaken for a guard failure', async () => {
      const handler = install();
      const api = { state: { get: async () => ({ value: undefined }) } };
      await expect(handler(api, { command: 'adb devices' }, () => { throw new Error('downstream'); })).rejects.toThrow('downstream');
    });

    test('a readable script still goes through the classifier', async () => {
      const handler = install();
      const api = {
        fs: { read: async () => '#!/bin/sh\nadb shell input tap 1 2\n' },
        session: { cwd: async () => '/repo' },
        state: { get: async () => ({ value: undefined }) },
      };
      expect(await handler(api, { command: './tap.sh' }, proceed)).toEqual({ deny: expect.stringContaining('adb shell input is not allowed') });
    });

    test('the engine-level .catch denies adb commands and passes the rest, so a throwing or overrunning hook is not a pass-through', async () => {
      install();
      const passed = () => ({ result: 'continued' });
      expect(await catcher?.({}, { command: 'adb shell input tap 1 2' }, Object.assign(passed, { called: false, error: new Error('overran') }))).toEqual({ deny: expect.stringContaining('adb guard failed') });
      expect(await catcher?.({}, { command: 'ls' }, Object.assign(passed, { called: false, error: new Error('overran') }))).toEqual({ result: 'continued' });
      expect(await catcher?.({}, { command: 'adb devices' }, Object.assign(passed, { called: true, error: new Error('downstream') }))).toEqual({ result: 'continued' });
    });
  });
});

describe('wrappers and scripts', () => {
  type Handler = (api: any, event: any, next: any) => Promise<unknown>;
  const handler = (): Handler => {
    let hook: Handler | undefined;
    installBashGuard(((...args: any[]) => { hook = args[2]; return { catch() {} }; }) as Parameters<Register>[0]);
    if (!hook) throw new Error('no handler');
    return hook;
  };
  const proceed = () => ({ result: 'continued' });
  const apiWith = (files: Record<string, unknown>, answers: string[] = []) => ({
    fs: { read: async (path: string) => {
      if (!(path in files)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      const value = files[path];
      if (value instanceof Error) throw value;
      return value;
    } },
    session: { cwd: async () => '/repo' },
    state: { get: async () => ({ value: undefined }) },
    ui: { ask: async (_question: string, options: string[]) => { answers.push(options.join('|')); return 'Cancel'; } },
  });

  test('shell -c is classified by its inner command', () => {
    for (const command of ["bash -c 'adb reboot'", 'sh -c "adb uninstall com.example"', "zsh -lc 'adb -s x shell input tap 1 1'", "sudo bash -c 'adb reboot'", "bash -c \"bash -c 'adb reboot'\""]) {
      expect(classifyBashCommand(command).kind).toBe('deny');
    }
    expect(classifyBashCommand("bash -c 'adb devices'").kind).toBe('allow');
    expect(classifyBashCommand("sh -c 'adb install app.apk'").kind).toBe('confirm');
    expect(classifyBashCommand("bash -c 'echo hello'").kind).toBe('unrelated');
  });

  test('exec wrappers lead to the adb command they run', () => {
    expect(classifyBashCommand('xargs adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('watch adb uninstall com.example').kind).toBe('deny');
    expect(classifyBashCommand('stdbuf -oL adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('nohup adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('timeout 5 adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('env FOO=1 adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('nice adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('sudo adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('doas adb reboot').kind).toBe('deny');
    expect(classifyBashCommand('find . -exec adb reboot ;').kind).not.toBe('unrelated');
    expect(classifyBashCommand('find . -execdir adb reboot ;').kind).not.toBe('unrelated');
    // A read-only command behind a wrapper that may add arguments is no longer provably read-only: it asks.
    expect(classifyBashCommand('xargs adb devices').kind).toBe('confirm');
    expect(classifyBashCommand('watch adb devices').kind).toBe('confirm');
    expect(classifyBashCommand('mystery-wrapper adb devices').kind).toBe('confirm');
  });

  test('an unresolvable executable position asks', () => {
    expect(classifyBashCommand('python3 -c "import os; os.system(\'adb reboot\')"').kind).toBe('confirm');
    expect(classifyBashCommand('eval "adb reboot"').kind).toBe('confirm');
  });

  test('plain mentions of adb are not commands', () => {
    for (const command of ['git commit -m "fix adb"', 'grep -rn adb .', 'echo adb', 'which adb', 'command -v adb', 'cat adb.log', 'git log --grep=adb', 'ls platform-tools/adb']) {
      expect(classifyBashCommand(command).kind).toBe('unrelated');
    }
  });

  test('script detection runs on every segment', async () => {
    const files = { '/repo/x.sh': '#!/bin/sh\nadb shell input tap 1 2\n' };
    for (const command of ['./x.sh', 'cd d && ./x.sh', 'true; bash x.sh', 'ls | sh x.sh', 'cd /tmp || sh ./x.sh']) {
      expect(await handler()(apiWith(files), { command }, proceed)).toEqual({ deny: expect.stringContaining('adb shell input is not allowed') });
    }
    expect(await handler()(apiWith({ '/repo/x.sh': 'echo hi\n' }), { command: 'cd d && ./x.sh' }, proceed)).toEqual({ result: 'continued' });
  });

  test('a script the guard cannot read asks, except when it does not exist', async () => {
    const answers: string[] = [];
    const denied = { deny: 'Command cancelled.' };
    // permission error, oversize, non-string: a dialog opens (here answered Cancel)
    expect(await handler()(apiWith({ '/repo/x.sh': Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) }, answers), { command: './x.sh' }, proceed)).toEqual(denied);
    expect(await handler()(apiWith({ '/repo/x.sh': 'a'.repeat(256 * 1024 + 1) }, answers), { command: './x.sh' }, proceed)).toEqual(denied);
    expect(await handler()(apiWith({ '/repo/x.sh': 42 }, answers), { command: 'bash x.sh' }, proceed)).toEqual(denied);
    expect(answers).toHaveLength(3);
    // ENOENT: the shell fails by itself
    expect(await handler()(apiWith({}, answers), { command: './missing.sh' }, proceed)).toEqual({ result: 'continued' });
    expect(answers).toHaveLength(3);
    // a binary named by path is not a script
    expect(await handler()(apiWith({ '/usr/bin/git': new Error('binary') }, answers), { command: '/usr/bin/git status' }, proceed)).toEqual({ result: 'continued' });
    expect(answers).toHaveLength(3);
  });

  test('an approved unreadable script runs', async () => {
    const api = { ...apiWith({ '/repo/x.sh': new Error('EACCES') }), ui: { ask: async () => 'Yes, continue' } };
    expect(await handler()(api, { command: './x.sh' }, proceed)).toEqual({ result: 'continued' });
  });
});

describe('shells reading stdin', () => {
  test('a piped or redirected shell whose text names adb asks', () => {
    for (const command of ["echo 'adb devices' | bash", 'cat cmds.txt adb.txt | sh', "printf 'adb logcat -d' | zsh", "echo 'adb devices' | dash", "echo 'adb devices' | bash -s", "echo 'adb devices' | sh -", 'bash < adb-commands.txt', "sh <<< 'adb devices'", "sudo bash <<< 'adb devices'", "echo scrcpy | bash", "echo 'fastboot devices' | sh"]) {
      expect(classifyBashCommand(command).kind).toBe('confirm');
    }
  });

  test('with a destructive pattern in view it is refused', () => {
    for (const command of ["echo 'adb reboot' | sh", "echo 'adb uninstall com.example' | bash", "echo 'adb root' | zsh", "echo 'adb shell pm clear com.example' | bash", "echo 'adb shell rm -rf /sdcard' | sh -s", "bash <<< 'adb remount'", "sh <<EOF\nadb shell settings put global x 1\nEOF", "echo 'fastboot erase userdata' | sh", "bash < adb-reboot.txt && adb reboot"]) {
      expect(classifyBashCommand(command).kind).toBe('deny');
    }
  });

  test('shells that do not read a program from stdin, or text without adb, stay unrelated', () => {
    for (const command of ['echo hi | bash', 'cat install.sh | bash', 'echo hi | sh -', 'bash script.sh', "echo adb | grep a", 'bash', "echo 'adb devices' | bash -c 'cat'"]) {
      expect(classifyBashCommand(command).kind).toBe('unrelated');
    }
  });
});

describe('guard hardening, round three', () => {
  type Handler = (api: any, event: any, next: any) => Promise<unknown>;
  const handler = (): Handler => {
    let hook: Handler | undefined;
    installBashGuard(((...args: any[]) => { hook = args[2]; return { catch() {} }; }) as Parameters<Register>[0]);
    if (!hook) throw new Error('no handler');
    return hook;
  };
  const proceed = () => ({ result: 'continued' });

  test('shell options before -c are skipped, including options that take a value', () => {
    for (const command of ["bash -o pipefail -c 'adb reboot'", "bash --rcfile f -c 'adb reboot'", "bash +x -c 'adb reboot'", "bash -O extglob -c 'adb reboot'", "bash --norc --noprofile -c 'adb reboot'", "sh -eu -c 'adb uninstall com.example'"]) {
      expect(classifyBashCommand(command).kind).toBe('deny');
    }
    expect(classifyBashCommand("bash -o pipefail -c 'echo hi'").kind).toBe('unrelated');
  });

  test('a script is read even when the rest of the command is an allowed or confirmed adb command', async () => {
    const api = {
      fs: { read: async () => '#!/bin/sh\nadb reboot\n' },
      session: { cwd: async () => '/repo' },
      state: { get: async () => ({ value: undefined }) },
      ui: { ask: async () => 'Yes, continue' },
    };
    expect(await handler()(api, { command: 'adb devices && ./reboot.sh' }, proceed)).toEqual({ deny: expect.stringContaining('adb reboot is not allowed') });
    expect(await handler()(api, { command: 'adb logcat -d; bash x.sh' }, proceed)).toEqual({ deny: expect.stringContaining('adb reboot is not allowed') });
    expect(await handler()({ ...api, fs: { read: async () => 'echo hi\n' } }, { command: 'adb devices && ./ok.sh' }, proceed)).toEqual({ result: 'continued' });
  });

  test('quoted command lines behind wrappers and unknown programs are classified', () => {
    for (const command of ["xargs sh -c 'adb reboot'", "setsid sh -c 'adb reboot'", "flock /tmp/l sh -c 'adb reboot'", "stdbuf -oL sh -c 'adb reboot'", "watch 'adb reboot'", "su -c 'adb reboot'", "script -qc 'adb reboot' /dev/null", "tmux new 'adb reboot'", "mystery 'adb uninstall com.example'"]) {
      expect(classifyBashCommand(command).kind).toBe('deny');
    }
    expect(classifyBashCommand("watch 'adb devices'").kind).toBe('allow');
    expect(classifyBashCommand("tmux new 'adb devices'").kind).not.toBe('deny');
  });

  test('stdin shells: every shell, and arguments after -s', () => {
    for (const command of ["echo 'adb devices' | fish", "echo 'adb devices' | csh", "echo 'adb devices' | busybox sh", "echo 'adb devices' | bash -s -- x", "echo 'adb devices' | bash -s arg", "echo 'adb devices' | sh - arg"]) {
      expect(classifyBashCommand(command).kind).toBe('confirm');
    }
    for (const command of ["echo 'adb shell input tap 1 1' | sh", "echo 'adb shell screenrecord /sdcard/x.mp4' | bash", "echo 'scrcpy -s x' | sh", "echo 'adb shell am broadcast -a com.android.systemui.demo' | bash"]) {
      expect(classifyBashCommand(command).kind).toBe('deny');
    }
    expect(classifyBashCommand("echo 'scrcpy --version' | sh").kind).toBe('confirm');
  });

  test('device tools named as arguments of programs that only read them are not commands', () => {
    for (const command of ['echo adb reboot', 'grep adb install', 'apt install fastboot', 'pacman -S android-tools fastboot', 'git log --grep "adb reboot"', 'cat fastboot.log']) {
      expect(classifyBashCommand(command).kind).toBe('unrelated');
    }
    expect(classifyBashCommand('find . -exec scrcpy {} ;').kind).not.toBe('unrelated');
  });
});

describe('programs that can run their arguments', () => {
  type Handler = (api: any, event: any, next: any) => Promise<unknown>;
  const handler = (): Handler => {
    let hook: Handler | undefined;
    installBashGuard(((...args: any[]) => { hook = args[2]; return { catch() {} }; }) as Parameters<Register>[0]);
    if (!hook) throw new Error('no handler');
    return hook;
  };

  test('git, npm family, cargo, go, fd, rg, editors, tar and friends are not trusted to only read', () => {
    const asks = [
      "git -c alias.x='!adb reboot' x", "git -c core.pager='adb shell input tap 1 1' log", "git rebase --exec 'adb reboot' main", 'git bisect run adb reboot',
      'npx adb', 'npm exec -- adb', 'pnpm exec adb', 'yarn adb', 'cargo run -- adb', 'go run . adb', 'fd -x adb', 'rg --pre adb pattern .', "vim -c '!adb'",
      'less adb', 'man -P adb ls', 'tar --to-command=adb -xf a.tar', 'rg adb devices', 'man fastboot', 'docker run --entrypoint adb img',
    ];
    for (const command of asks) {
      expect(classifyBashCommand(command).kind, command).not.toBe('unrelated');
    }
    for (const command of ["git -c alias.x='!adb reboot' x", "git -c core.pager='adb shell input tap 1 1' log", "git rebase --exec 'adb reboot' main", 'git bisect run adb reboot']) {
      expect(classifyBashCommand(command).kind, command).toBe('deny');
    }
  });

  test('messages, patterns and read-only programs stay unrelated', () => {
    for (const command of ['git commit -m "fix adb"', 'git commit -m "run adb reboot after the build"', 'git log --grep=adb', 'git log --grep "adb reboot"', 'git log -S adb', 'echo adb reboot', 'grep adb install', 'grep -rn adb .', 'apt install fastboot', 'pacman -S android-tools fastboot', 'brew install android-platform-tools', 'which adb', 'command -v adb', 'type adb', 'cat adb.log', 'find / -name scrcpy', 'find . -name adb -type f', 'ls platform-tools/adb']) {
      expect(classifyBashCommand(command).kind, command).toBe('unrelated');
    }
  });

  test('a stored force-stop approval does not skip the dialog of a script that is merged into the same confirmation', async () => {
    let asked = 0;
    const api = {
      fs: { read: async () => '#!/bin/sh\nadb install -r app.apk\n' },
      session: { cwd: async () => '/repo' },
      state: { get: async (ref: { key: string }) => ({ value: ref.key === 'serial' ? 'emulator-5554' : 'emulator-5554|com.example' }) },
      ui: { ask: async () => { asked += 1; return 'Cancel'; } },
    };
    expect(await handler()(api, { command: 'adb shell am force-stop com.example && ./deploy.sh' }, () => ({ result: 'continued' }))).toEqual({ deny: 'Command cancelled.' });
    expect(asked).toBe(1);
  });
});
