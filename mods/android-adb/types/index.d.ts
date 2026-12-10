declare module 'claude-code' {
  interface PluginState {
    'android-adb': {
      package: string;
      serial: string;
      paneId: string;
      view: string;
      forceStopApproved: string;
      /** `serial|package` whose UI actions (tap, key, swipe, text) the person approved for the session. */
      uiInputApproved: string;
      /** `serial|package` whose private-file pulls the person approved for the session. */
      pullApproved: string;
      /** JSON map serial → initial screen and radio settings to restore at session end. */
      deviceRestore: string;
      /** `serial|package` whose screen recordings the person approved for the session. */
      recordApproved: string;
      /** JSON map handle → running recording (serial, device file) to kill and delete at session end. */
      recordings: string;
      /** JSON map serial → previous `sysui_demo_allowed` to restore on exit or at session end. */
      demoMode: string;
      /** `serial|package` whose scrcpy recordings the person approved for the session. */
      scrcpyApproved: string;
      /** JSON map handle → running scrcpy recorder (serial, pid, local temp dir) to stop and delete at session end. */
      scrcpyRecordings: string;
    };
  }
}
