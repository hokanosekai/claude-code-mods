import { describe, expect, test } from 'claude-code/testing';
import { classifyBashCommand, classifyScriptSource, scriptPathOf } from './bash-guard';

describe('Bash guard additions from the dev-session audit', () => {
  test('refuses AGP connected tests, which uninstall the app and wipe its data', () => {
    for (const command of ['./gradlew connectedDebugAndroidTest', './gradlew :app:connectedCheck -q', 'cd ~/myapp && ./gradlew :app:connectedAndroidTest']) {
      const decision = classifyBashCommand(command);
      expect(decision.kind).toBe('deny');
      expect((decision as { reason: string }).reason).toContain('connectedCheck');
    }
    expect(classifyBashCommand('./gradlew :app:assembleDebug :app:testDebugUnitTest -q').kind).toBe('unrelated');
  });

  test('refuses svc, wm, cmd window and settings put with a pointer to the restoring tools; settings get stays a read', () => {
    for (const command of ['adb shell svc wifi disable', 'adb shell wm size 1080x2400', 'adb shell cmd window user-rotation lock 1', 'adb shell settings put system accelerometer_rotation 0', 'adb shell settings delete system user_rotation']) {
      const decision = classifyBashCommand(command);
      expect(decision.kind).toBe('deny');
      expect((decision as { reason: string }).reason).toMatch(/adb_set_screen|adb_set_connectivity/);
    }
    expect(classifyBashCommand('adb shell settings get system user_rotation').kind).toBe('allow');
  });

  test('refuses raw scrcpy, alone, wrapped, chained or in a script, with a pointer to the tools; --version stays free', () => {
    for (const command of ['scrcpy', 'scrcpy -s S1 --record=/tmp/x.mp4', '/usr/bin/scrcpy --no-window --record x.mp4', 'timeout 20 scrcpy --record=x.mp4', 'env FOO=1 scrcpy -r x.mp4', 'cd /tmp && scrcpy --record=x.mp4', 'echo go; scrcpy -r x.mp4', 'scrcpy --record=x.mp4 > /dev/null']) {
      const decision = classifyBashCommand(command);
      expect(decision.kind).toBe('deny');
      expect((decision as { reason: string }).reason).toContain('adb_scrcpy_record');
    }
    for (const command of ['scrcpy --version', 'scrcpy -h', 'echo scrcpy', 'which scrcpy']) expect(classifyBashCommand(command).kind).toBe('unrelated');
    expect(classifyScriptSource('rec.sh', '#!/bin/sh\nscrcpy -s "$1" --record=x.mp4\n').kind).toBe('deny');
  });

  test('the raw screenrecord refusal also names the scrcpy tool', () => {
    expect((classifyBashCommand('adb shell screenrecord /sdcard/x.mp4') as { reason: string }).reason).toContain('adb_scrcpy_record');
  });

  test('refuses raw screenrecord and demo mode commands with a pointer to the tools', () => {
    for (const command of ['adb shell screenrecord /sdcard/x.mp4', 'adb -s S1 shell screenrecord --time-limit 10 /sdcard/x.mp4']) {
      const decision = classifyBashCommand(command);
      expect(decision.kind).toBe('deny');
      expect((decision as { reason: string }).reason).toContain('adb_screenrecord');
    }
    for (const command of ['adb shell settings put global sysui_demo_allowed 1', 'adb shell am broadcast -a com.android.systemui.demo -e command enter']) {
      const decision = classifyBashCommand(command);
      expect(decision.kind).toBe('deny');
      expect((decision as { reason: string }).reason).toContain('adb_demo_mode');
    }
  });

  test('every refusal of a raw command that has a tool names that tool', () => {
    expect((classifyBashCommand('adb shell input tap 1 2') as { reason: string }).reason).toContain('adb_tap_element');
    expect((classifyBashCommand('adb wait-for-device') as { reason: string }).reason).toContain('adb_wait_device');
    expect((classifyBashCommand('adb exec-out uiautomator dump /sdcard/ui.xml') as { reason: string }).reason).toContain('adb_get_ui_tree');
    expect((classifyBashCommand('adb logcat') as { reason: string }).reason).toContain('adb_logcat_follow');
  });

  test('exec-out run-as asks and points at adb_pull_app_file', () => {
    const decision = classifyBashCommand('adb exec-out run-as io.github.example cat databases/app.db');
    expect(decision.kind).toBe('confirm');
    expect((decision as { reason: string }).reason).toContain('adb_pull_app_file');
  });

  test('a script called by path is read and classified line by line', () => {
    expect(scriptPathOf('/tmp/scratch/key.sh 111')).toBe('/tmp/scratch/key.sh');
    expect(scriptPathOf('bash ./tapt.sh "Load model"')).toBe('./tapt.sh');
    expect(scriptPathOf('ls -la')).toBeNull();
    expect(scriptPathOf('$S/key.sh 111')).toBeNull();

    const denied = classifyScriptSource('./key.sh', '#!/bin/bash\n# send a key\nadb shell input keyevent "$1"\n');
    expect(denied.kind).toBe('deny');
    expect((denied as { reason: string }).reason).toContain('line 3');

    const confirm = classifyScriptSource('./deploy.sh', 'adb install -r app/build/outputs/apk/debug/app-debug.apk\nadb logcat -d -s MyApp:I | grep "$1"\nadb shell $(cat cmd.txt)\n');
    expect(confirm.kind).toBe('confirm');
    expect((confirm as { reason: string }).reason).toContain('line 1');
    expect((confirm as { reason: string }).reason).not.toContain('ligne 2');
    expect((confirm as { reason: string }).reason).toContain('line 3 cannot be analyzed');

    expect(classifyScriptSource('./build.sh', './gradlew :app:assembleDebug -q\necho done\n').kind).toBe('unrelated');
    expect(classifyScriptSource('./wipe.sh', './gradlew connectedCheck\n').kind).toBe('deny');
  });
});
