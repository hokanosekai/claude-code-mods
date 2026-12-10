// Reads the foreground package from `dumpsys window` (mCurrentFocus / mFocusedApp) or, as a
// fallback, from `dumpsys activity activities` (topResumedActivity / ResumedActivity).
// `dumpsys window windows` must NOT be used: on some OEM builds (Android 13
// among them) it carries no focus line at all.
export const FOCUS_ARGV: readonly string[] = ['shell', 'dumpsys', 'window'];
export const FOCUS_TIMEOUT_MS = 3000;

const patterns = [
  /mCurrentFocus=Window\{[^\n]*?\bu\d+\s+([A-Za-z0-9_.]+)\//,
  /mFocusedApp=ActivityRecord\{[^\n]*?\bu\d+\s+([A-Za-z0-9_.]+)\//,
  /topResumedActivity=ActivityRecord\{[^\n]*?\bu\d+\s+([A-Za-z0-9_.]+)\//,
  /\bResumedActivity:\s*ActivityRecord\{[^\n]*?\bu\d+\s+([A-Za-z0-9_.]+)\//,
];

export function focusedPackage(dump: string): string | undefined {
  for (const pattern of patterns) {
    const match = dump.match(pattern)?.[1];
    if (match) return match;
  }
  return undefined;
}
