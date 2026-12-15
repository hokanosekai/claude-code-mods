// Terminal backends: open a tab, window or pane running an already validated argv. No $ here: `exec` stands in.
export type ExecResult = { exitCode: number; stdout: string; stderr: string }
export type Exec = (argv: string[], opts?: { cwd?: string; timeoutMs?: number }) => Promise<ExecResult>
export type LaunchReq = {
  group: string
  title: string
  cwd: string
  line: string[]
  env: Record<string, string | undefined> // the session env, for the window backend (SHELL, TERMINAL)
}
export type Backend = {
  id: 'kitty' | 'tmux' | 'tmux-detached' | 'window'
  tier: 'managed' | 'window'
  probe(exec: Exec, env: LaunchReq['env']): Promise<boolean>
  launch(exec: Exec, req: LaunchReq): Promise<{ ok: true; handle?: string } | { ok: false; error: string }>
  layout?(exec: Exec, group: string): Promise<void>
  note?: string
}
