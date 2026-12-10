import { describe, expect, test } from 'claude-code/testing';
import { createPaneLifecycle, type PaneDependencies } from './pane';

function harness() {
  const opened: unknown[] = [];
  const timers: Array<{ cancel(): void; tick(): Promise<void>; cancelled: boolean }> = [];
  const streams = { started: 0, closed: 0, refreshed: 0 };
  let closeHandler: ((event: { id: string; origin: unknown }) => Promise<void>) | undefined;
  const deps: PaneDependencies = {
    open: async (options) => { opened.push(options); },
    render: () => {},
    startTimer: (_ms, callback) => {
      const timer = { cancel: () => { timer.cancelled = true; }, tick: callback, cancelled: false };
      timers.push(timer);
      return timer;
    },
    startStream: async () => {
      streams.started += 1;
      return {
        closed: false,
        readNext: async () => false,
        refreshPid: async () => { streams.refreshed += 1; return true; },
        close: async () => { streams.closed += 1; },
      };
    },
    onClose: (handler) => { closeHandler = handler; },
    invalidate: () => {},
  };
  return { lifecycle: createPaneLifecycle(deps), deps, opened, timers, streams, close: (event: { id: string; origin: unknown }) => closeHandler?.(event), setClose: (handler: typeof closeHandler) => { closeHandler = handler; } };
}

describe('/adb pane lifecycle', () => {
  test('opens one pane and does not duplicate timer or stream on repeated command', async () => {
    const h = harness();
    await h.lifecycle.open();
    await h.lifecycle.selectView('logs');
    await h.lifecycle.open();
    // The second /adb re-raises the open pane (ui.open again) without a second timer or stream.
    expect(h.opened).toEqual([{ id: 'android-adb', title: 'Android ADB', focus: true }, { id: 'android-adb', title: 'Android ADB', focus: true }]);
    expect(h.timers.length).toBe(1);
    expect(h.streams.started).toBe(1);
  });

  test('timer refreshes the active logcat PID', async () => {
    const h = harness();
    await h.lifecycle.open();
    await h.lifecycle.selectView('logs');
    await h.timers[0]!.tick();
    expect(h.streams.refreshed).toBe(1);
  });

  test('ignores unrelated close and cancels only the matching pane handles', async () => {
    const h = harness();
    await h.lifecycle.open();
    await h.lifecycle.selectView('logs');
    await h.close({ id: 'other-pane', origin: { kind: 'user' } });
    expect(h.timers[0]!.cancelled).toBe(false);
    expect(h.streams.closed).toBe(0);
    await h.close({ id: 'android-adb', origin: { kind: 'user' } });
    expect(h.timers[0]!.cancelled).toBe(true);
    expect(h.streams.closed).toBe(1);
  });

  test('starts the stream only for Logs and closes it when switching views', async () => {
    const h = harness();
    await h.lifecycle.open();
    expect(h.streams.started).toBe(0);
    await h.lifecycle.selectView('logs');
    expect(h.streams.started).toBe(1);
    await h.lifecycle.selectView('application');
    expect(h.streams.closed).toBe(1);
    expect(h.timers[0]!.cancelled).toBe(false);
  });

  test('closes a stream whose startup finishes after the pane closes', async () => {
    let resolveStart: ((stream: any) => void) | undefined;
    let consumed = 0;
    let closed = 0;
    const h = harness();
    const lifecycle = createPaneLifecycle({
      ...baseDependencies(h),
      startStream: () => new Promise((resolve) => { resolveStart = resolve; }),
      consumeStream: () => { consumed++; },
    });
    await lifecycle.open();
    const starting = lifecycle.selectView('logs');
    await h.close({ id: 'android-adb', origin: { kind: 'user' } });
    resolveStart?.({
      refreshPid: async () => false,
      readNext: async () => false,
      closed: false,
      close: async () => { closed++; },
    });
    await starting;
    expect(closed).toBe(1);
    expect(consumed).toBe(0);
  });

  test('does not start polling when the pane closes while ui.open is pending', async () => {
    const h = harness();
    let resolveOpen: (() => void) | undefined;
    const lifecycle = createPaneLifecycle({
      ...baseDependencies(h),
      open: () => new Promise((resolve) => { resolveOpen = () => resolve(undefined); }),
    });
    const opening = lifecycle.open();
    await h.close({ id: 'android-adb', origin: { kind: 'user' } });
    resolveOpen?.();
    await opening;
    expect(h.timers).toHaveLength(0);
    expect(lifecycle.isOpen()).toBe(false);
  });

  test('discards pending streams when view or selected target changes', async () => {
    const h = harness();
    const starts: Array<(stream: any) => void> = [];
    const consumed: any[] = [];
    const closed: number[] = [];
    let startNumber = 0;
    const lifecycle = createPaneLifecycle({
      ...baseDependencies(h),
      startStream: () => {
        const index = startNumber++;
        return new Promise((resolve) => { starts[index] = resolve; });
      },
      consumeStream: (stream) => { consumed.push(stream); },
    });
    await lifecycle.open();
    const firstStart = lifecycle.selectView('logs');
    await lifecycle.selectView('application');
    starts[0]?.(testStream(() => closed.push(0)));
    await firstStart;
    expect(closed).toEqual([0]);
    expect(consumed).toEqual([]);

    const secondStart = lifecycle.selectView('logs');
    const replacementStart = lifecycle.restartStream();
    starts[1]?.(testStream(() => closed.push(1)));
    starts[2]?.(testStream(() => closed.push(2)));
    await Promise.all([secondStart, replacementStart]);
    expect(closed).toEqual([0, 1]);
    expect(consumed.length).toBe(1);
  });
});

function baseDependencies(h: ReturnType<typeof harness>): PaneDependencies {
  return {
    ...h.deps,
    startStream: async () => null,
  };
}

function testStream(close: () => void) {
  return {
    refreshPid: async () => false,
    readNext: async () => false,
    closed: false,
    close: async () => close(),
  };
}
