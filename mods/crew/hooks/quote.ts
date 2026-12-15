// Shell quoting for the "window" backend launch line. Pure: no $.

export type ShellKind = 'posix' | 'fish'

export function shellKind(shellPath: string): ShellKind {
  const base = shellPath.slice(shellPath.lastIndexOf('/') + 1)
  return base === 'fish' ? 'fish' : 'posix'
}

const one = (kind: ShellKind, a: string): string =>
  kind === 'fish' ? `'${a.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` : `'${a.replace(/'/g, "'\\''")}'`

export function quote(kind: ShellKind, argv: string[]): string {
  return argv.map((a) => one(kind, a)).join(' ')
}
