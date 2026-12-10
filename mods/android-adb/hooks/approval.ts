// Confirmation of device-mutating actions, with an opt-in "for this session" answer.
//
// The person confirms the first tap, key, swipe or text on a (serial, package) pair and may
// extend the approval to the session; later actions on the same pair skip the dialog. The
// foreground check still runs before every action, so the approval never reaches another app.
// Actions aimed at a system window (picker, permission dialog) always ask.

export type Ask = (question: string, options: string[]) => Promise<string>;
export type ApprovalState = { get(): Promise<string>; set(value: string): Promise<void> };

export const YES = 'Yes, run';
export const YES_SESSION = 'Yes, for this session';
export const CANCEL = 'Cancel';

export function approvalKey(serial: string, packageName: string): string {
  return `${serial}|${packageName}`;
}

export type ConfirmDetails = {
  command: string;
  serial: string;
  packageName: string;
  /** Short verb phrase ending the question, e.g. "Confirm this tap?". */
  question: string;
  /** When false the session answer is not offered (system window, destructive action). */
  allowSession?: boolean;
  /** Extra lines shown before the question. */
  details?: string[];
};

export async function confirmAction(ask: Ask, state: ApprovalState | undefined, input: ConfirmDetails): Promise<boolean> {
  const key = approvalKey(input.serial, input.packageName);
  const allowSession = input.allowSession !== false && Boolean(state);
  if (allowSession && state) {
    try { if (await state.get() === key) return true; } catch { /* no stored approval */ }
  }
  const lines = [`Command: ${input.command}`, `Package: ${input.packageName}`, `Target serial: ${input.serial}`, ...(input.details ?? []), input.question];
  const options = allowSession ? [YES, YES_SESSION, CANCEL] : [YES, CANCEL];
  let answer = '';
  try { answer = await ask(lines.join('\n'), options); } catch { return false; }
  if (answer === YES_SESSION && allowSession && state) {
    try { await state.set(key); } catch { /* approval not persisted, action still confirmed */ }
    return true;
  }
  return answer === YES;
}
