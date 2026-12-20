// Where a tool call sends the actor: shared by the page and its tests.
export type ToolKind = 'read' | 'web' | 'plan' | 'desk'

const READ = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead'])
const PLAN = new Set(['EnterPlanMode', 'ExitPlanMode', 'TaskCreate', 'TaskUpdate', 'TodoWrite'])

export function toolKind(tool: string | undefined): ToolKind {
  if (!tool) return 'desk'
  if (READ.has(tool)) return 'read'
  if (PLAN.has(tool)) return 'plan'
  if (tool === 'WebFetch' || tool === 'WebSearch' || tool.startsWith('mcp__claude-in-chrome__') || /^mcp__.*browser/i.test(tool)) return 'web'
  return 'desk'
}
