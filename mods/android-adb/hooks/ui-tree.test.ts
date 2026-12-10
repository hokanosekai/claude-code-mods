import { describe, expect, test } from 'claude-code/testing';
import { getUiTree, projectUiXml, projectUiXmlBounded } from './ui-tree';

describe('Android UI tree projection', () => {
  test('projects useful attributes, strips package prefixes, merges empty wrappers and never returns XML', () => {
    const xml = '<hierarchy><node class="android.widget.FrameLayout" bounds="[0,0][100,100]"><node class="android.view.View"><node class="android.widget.Button" resource-id="com.example:id/ok" text="Continue" content-desc="Continue" bounds="[1,2][3,4]" clickable="true" focused="false" scrollable="false"/></node></node></hierarchy>';
    const projection = projectUiXml(xml, 8000);
    expect(projection).toBe('FrameLayout bounds=[0,0][100,100]\n  View\n    Button id=ok text="Continue" desc="Continue" bounds=[1,2][3,4] center=(2,3) clickable');
    expect(projection.includes('<node')).toBe(false);
    expect(projection.includes('resource-id="com.example')).toBe(false);
  });

  test('refuses to capture when the requested package is not in the focused window', async () => {
    const calls: string[][] = [];
    const result = await getUiTree('device-1', 'com.example.app', 8000, async (argv) => {
      calls.push(argv);
      return { ok: true, stdout: 'mDreamingLockscreen=false\nmCurrentFocus=Window{abc u0 com.android.launcher3/.Launcher}', stderr: '', exitCode: 0 };
    });
    expect(result).toEqual({ ok: false, message: 'The application com.example.app is not in the foreground (focus: com.android.launcher3); no UI capture was returned.' });
    expect(calls).toEqual([['shell', 'dumpsys', 'window']]);
  });

  test('projects only nodes whose package matches the requested foreground app', async () => {
    const xml = '<hierarchy><node package="com.example.app" class="android.widget.FrameLayout" bounds="[0,0][100,100]"><node package="com.other.app" class="android.widget.TextView" text="private other app" bounds="[0,0][1,1]"/><node package="com.example.app" class="android.widget.Button" text="Continue" bounds="[1,2][3,4]" clickable="true"/></node></hierarchy>';
    const result = await getUiTree('device-1', 'com.example.app', 8000, async (argv) => argv[0] === 'shell'
      ? { ok: true, stdout: 'mDreamingLockscreen=false\nmCurrentFocus=Window{abc u0 com.example.app/.MainActivity}', stderr: '', exitCode: 0 }
      : { ok: true, stdout: xml, stderr: '', exitCode: 0 });
    expect(result).toEqual({ ok: true, serial: 'device-1', package: 'com.example.app', tree: 'FrameLayout bounds=[0,0][100,100]\n  Button text="Continue" bounds=[1,2][3,4] center=(2,3) clickable', partial: false });
    expect(JSON.stringify(result).includes('private other app')).toBe(false);
  });

  test('returns a lock screen message after the one-second state check without capturing XML', async () => {
    const calls: Array<{ argv: string[]; timeout: number }> = [];
    const result = await getUiTree('device-1', 'com.example.app', 8000, async (argv, timeout) => {
      calls.push({ argv, timeout });
      return { ok: true, stdout: 'mDreamingLockscreen=true', stderr: '', exitCode: 0 };
    });
    expect(result).toEqual({ ok: false, message: 'The Android screen is locked; unlock it to inspect the interface.' });
    expect(calls).toEqual([{ argv: ['shell', 'dumpsys', 'window'], timeout: 3000 }]);
  });

  test('uses exec-out with a five-second bound, detects FLAG_SECURE and caps redacted projection', async () => {
    const calls: Array<{ argv: string[]; timeout: number }> = [];
    const secure = await getUiTree('device-1', 'com.example.app', 8000, async (argv, timeout) => {
      calls.push({ argv, timeout });
      return argv[0] === 'shell'
        ? { ok: true, stdout: 'mDreamingLockscreen=false\nmCurrentFocus=Window{abc u0 com.example.app/.MainActivity}', stderr: '', exitCode: 0 }
        : { ok: false, stdout: '', stderr: 'FLAG_SECURE prevents capture', exitCode: 1 };
    });
    expect(calls[1]).toEqual({ argv: ['exec-out', 'uiautomator', 'dump', '/dev/tty'], timeout: 5000 });
    expect(secure.ok).toBe(false);
    expect('message' in secure && secure.message.includes('FLAG_SECURE')).toBe(true);
    const projection = projectUiXml('<hierarchy><node class="android.widget.TextView" text="Bearer abcdefghijklmnopqrstuvwxyz123456" bounds="[0,0][1,1]"/></hierarchy>', 24);
    expect(projection.length).toBeLessThanOrEqual(24);
    expect(projection.includes('abcdefghijklmnopqrstuvwxyz')).toBe(false);
  });

  test('stops projection once the character budget is reached and marks the result partial', () => {
    const xml = `<hierarchy>${'<node class="android.widget.TextView" text="row"/>'.repeat(10000)}</hierarchy>`;
    const result = projectUiXmlBounded(xml, 48);
    expect(result.tree.length).toBeLessThanOrEqual(48);
    expect(result.truncated).toBe(true);
    expect(result.tree.includes('<node')).toBe(false);
  });

  test('bounds deeply nested traversal instead of building a full node tree', () => {
    const xml = `<hierarchy>${'<node class="android.view.View">'.repeat(2000)}${'</node>'.repeat(2000)}</hierarchy>`;
    const result = projectUiXmlBounded(xml, 64);
    expect(result.tree.length).toBeLessThanOrEqual(64);
    expect(result.truncated).toBe(true);
  });
});
