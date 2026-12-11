// Self-contained on purpose: `claude plugin validate` reads this file alone, an import hides the state keys.
declare module 'claude-code' {
  interface PluginState {
    remind: {
      panel: Shaped<{
        loaded: boolean // false until the pane is first opened: it says it is loading
        problem: string | null // the file cannot be read: shown instead of the groups
        // every project, as last read (a Reminder of hooks/model.ts)
        reminders: {
          id: string
          title: string
          note?: string
          due: string
          lead: string | null
          repeat: { every: string; anchorDay?: number } | { cron: string } | null
          project: string | null
          snoozedUntil: string | null
          created: string
          createdBy: 'user' | 'claude'
          done: string | null
          deleted: string | null
          history: { done: string; by: 'user' | 'claude' }[]
        }[]
        exists: Record<string, boolean> // project folder -> still on disk, checked outside the render
        now: number
        expanded: string[] // ids whose note is open
        rowsOpen: string[] // Later rows whose actions are shown
        path: string // the reminders file, as the footer shows it (~ for the home folder)
        confirm: string | null // id waiting for the inline delete confirmation, or 'end:' + id for the end-of-series one
        showDeleted: boolean
        error: string | null // last failed action, one line
      }>
      gate: Shaped<{ lastDay: string | null; forced: boolean }>
      tickGen: Shaped<number> // bumped at each session.start: only the newest timer acts
    }
  }
}
