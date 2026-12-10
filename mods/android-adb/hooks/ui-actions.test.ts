import { describe, expect, test } from 'claude-code/testing';
import { runUiAction, KEY_CODES } from './ui-actions';
import { YES, YES_SESSION } from './approval';

const PKG = 'com.example.app';
const WINDOW = `mAwake=true mScreenOnEarly=true\n  mDreamingLockscreen=false\n  mCurrentFocus=Window{a u0 ${PKG}/${PKG}.MainActivity}\n`;
const PICKER = 'mAwake=true\n  mDreamingLockscreen=false\n  mCurrentFocus=Window{b u0 com.google.android.documentsui/.picker.PickActivity}\n';
const XML = `<?xml version='1.0'?><hierarchy rotation="0"><node index="0" text="" class="android.widget.FrameLayout" package="${PKG}" bounds="[0,0][1080,2400]" clickable="false" enabled="true"><node index="0" text="Load model" class="android.widget.Button" package="${PKG}" bounds="[100,200][500,300]" clickable="true" enabled="true"/><node index="1" text="Load model" class="android.widget.Button" package="${PKG}" bounds="[100,400][500,500]" clickable="true" enabled="true"/><node index="2" text="" content-desc="Conversation settings" resource-id="${PKG}:id/settings" class="android.view.View" package="${PKG}" bounds="[900,300][1000,400]" clickable="true" enabled="false"/><node index="3" text="Private other" class="android.widget.TextView" package="com.other.app" bounds="[0,0][10,10]" clickable="true" enabled="true"/></node></hierarchy>`;
const ok = (stdout: string) => ({ ok: true, stdout, stderr: '', exitCode: 0 });

function world(options: { window?: string; xml?: string; answer?: string; approved?: string } = {}) {
  const calls: string[][] = [];
  const asked: string[] = [];
  let approval = options.approved ?? '';
  const uiRun = async (argv: string[]) => { calls.push(argv); return argv[1] === 'dumpsys' ? ok(options.window ?? WINDOW) : ok(options.xml ?? XML); };
  const deps = {
    run: async (argv: string[]) => { calls.push(argv); return argv.includes('wm') ? ok('Physical size: 1080x2400\n') : ok(''); },
    uiRun,
    // Answers like a person: the session choice only when the dialog offers it.
    ask: async (question: string, choices: string[]) => { asked.push(question); const wanted = options.answer ?? YES; return choices.includes(wanted) ? wanted : YES; },
    approval: { get: async () => approval, set: async (value: string) => { approval = value; } },
    sleep: async () => {},
  };
  return { deps, calls, asked, approval: () => approval };
}

describe('UI actions by element', () => {
  test('taps the centre of the first matching text node after confirmation', async () => {
    const w = world();
    const result = await runUiAction('adb_tap_element', { text: 'load model' }, 'device-1', PKG, w.deps);
    expect(result.ok).toBe(true);
    expect(result.x).toBe(300);
    expect(result.y).toBe(250);
    expect(result.matches).toBe(2);
    expect(w.calls.at(-1)).toEqual(['shell', 'input', 'tap', '300', '250']);
    expect(w.asked.length).toBe(1);
    expect(w.asked[0]).toContain('input tap 300 250');
  });

  test('index picks the second match and exact refuses a substring', async () => {
    const w = world();
    const second = await runUiAction('adb_tap_element', { text: 'Load model', index: 1 }, 'device-1', PKG, w.deps);
    expect(second.y).toBe(450);
    const none = await runUiAction('adb_tap_element', { text: 'Load', exact: true }, 'device-1', PKG, w.deps);
    expect(none.ok).toBe(false);
    expect(JSON.stringify(none.candidates)).toContain('Load model');
    expect(JSON.stringify(none.candidates)).not.toContain('Private other');
  });

  test('refuses a disabled node and never reaches nodes of another package', async () => {
    const w = world();
    const disabled = await runUiAction('adb_tap_element', { desc: 'Conversation settings' }, 'device-1', PKG, w.deps);
    expect(disabled.ok).toBe(false);
    expect(disabled.message).toContain('is disabled');
    const foreign = await runUiAction('adb_tap_element', { text: 'Private other' }, 'device-1', PKG, w.deps);
    expect(foreign.ok).toBe(false);
    expect(w.calls.some((argv) => argv[1] === 'input')).toBe(false);
  });

  test('the session answer skips the next dialog for the same serial and package only', async () => {
    const w = world({ answer: YES_SESSION });
    await runUiAction('adb_tap_element', { text: 'Load model' }, 'device-1', PKG, w.deps);
    expect(w.approval()).toBe(`device-1|${PKG}`);
    await runUiAction('adb_key', { key: 'BACK' }, 'device-1', PKG, w.deps);
    expect(w.asked.length).toBe(1);
    await runUiAction('adb_key', { key: 'BACK' }, 'device-2', PKG, w.deps);
    expect(w.asked.length).toBe(2);
  });

  test('a system window is reachable only with allowSystemUi and always asks', async () => {
    const refused = world({ window: PICKER, answer: YES_SESSION });
    const blocked = await runUiAction('adb_key', { key: 'BACK' }, 'device-1', PKG, refused.deps);
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('documentsui');
    const allowed = world({ window: PICKER, answer: YES_SESSION });
    const first = await runUiAction('adb_key', { key: 'BACK', allowSystemUi: true }, 'device-1', PKG, allowed.deps);
    expect(first.ok).toBe(true);
    expect(allowed.approval()).toBe('');
    await runUiAction('adb_key', { key: 'BACK', allowSystemUi: true }, 'device-1', PKG, allowed.deps);
    expect(allowed.asked.length).toBe(2);
  });

  test('key events use the whitelist, HOME needs no focus, unknown keys are refused', async () => {
    const w = world({ window: 'mAwake=true\nmCurrentFocus=Window{c u0 com.android.launcher3/.Launcher}\n' });
    const home = await runUiAction('adb_key', { key: 'home' }, 'device-1', PKG, w.deps);
    expect(home.ok).toBe(true);
    expect(w.calls.at(-1)).toEqual(['shell', 'input', 'keyevent', String(KEY_CODES.HOME)]);
    const back = await runUiAction('adb_key', { key: 'BACK' }, 'device-1', PKG, w.deps);
    expect(back.ok).toBe(false);
    const bogus = await runUiAction('adb_key', { key: 'POWER' }, 'device-1', PKG, w.deps);
    expect(bogus.ok).toBe(false);
    expect(bogus.message).toContain('Unknown key');
  });

  test('swipe derives coordinates from the screen size and direction', async () => {
    const w = world();
    const result = await runUiAction('adb_swipe', { direction: 'up', distance: 0.5, durationMs: 300 }, 'device-1', PKG, w.deps);
    expect(result.ok).toBe(true);
    expect(w.calls.at(-1)).toEqual(['shell', 'input', 'swipe', '540', '1800', '540', '600', '300']);
    const explicit = await runUiAction('adb_swipe', { x1: 10, y1: 20, x2: 30, y2: 40 }, 'device-1', PKG, w.deps);
    expect(w.calls.at(-1)).toEqual(['shell', 'input', 'swipe', '10', '20', '30', '40', '300']);
    expect(explicit.ok).toBe(true);
  });

  test('wait_for polls until the node appears and reports a timeout otherwise', async () => {
    let dumps = 0;
    const w = world();
    const uiRun = async (argv: string[]) => {
      if (argv[1] === 'dumpsys') return ok(WINDOW);
      dumps++;
      return ok(dumps >= 3 ? XML : XML.replace(/Load model/g, 'Loading…'));
    };
    let clock = 0;
    const timed = { ...w.deps, uiRun, now: () => clock, sleep: async (ms: number) => { clock += ms; } };
    const found = await runUiAction('adb_wait_for', { text: 'Load model', timeoutMs: 5000, intervalMs: 500 }, 'device-1', PKG, timed);
    expect(found.ok).toBe(true);
    expect(found.polls).toBe(3);
    expect(found.totalElapsedMs).toBe(1000);
    const gone = await runUiAction('adb_wait_for', { text: 'Load model', gone: true, timeoutMs: 1500, intervalMs: 500 }, 'device-1', PKG, timed);
    expect(gone.ok).toBe(false);
    expect(gone.timedOut).toBe(true);
    expect(gone.seenBefore).toBe(true);
    expect(w.asked.length).toBe(0);
  });
});
