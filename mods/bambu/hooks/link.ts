import type { Child } from 'claude-code'

// The token of the live helper child, if any. One child at a time: the supervisor sets it when the child opens
// and clears it when the child ends. Whoever needs to talk to the child (rpc.ts) or stop it (register.tsx) reads it here.
// The engine's token is opaque; the tests of this mod script it as a plain string, hence the wide parameter types.
let live: Child | null = null

export const attach = (token: Child | string): void => {
  live = token as Child
}
// Clears only the child that is ending: a late close of an old child must not drop its successor's token.
export const detach = (token?: Child | string): boolean => {
  if (token !== undefined && (live as unknown) !== token) return false
  live = null
  return true
}
export const liveToken = (): Child | null => live
