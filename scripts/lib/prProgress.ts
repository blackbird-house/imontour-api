// Renders the "Progress" section of a PR description from Task Master's tasks.json:
// every task of a tag (subtasks indented under their task), done ones checked, and the
// task(s) the PR delivers checked too and marked "this PR". See CLAUDE.md "Pull request descriptions".

export interface TaskMasterItem {
  id: number | string
  title: string
  status: string
  subtasks?: TaskMasterItem[]
}

export type TaskMasterFile = Record<string, { tasks: TaskMasterItem[] } | undefined>

const NOTED_STATUSES: Record<string, string> = {
  'in-progress': 'in progress',
  review: 'in review',
  deferred: 'deferred',
  blocked: 'blocked',
  cancelled: 'cancelled',
}

/** Ids the PR delivers, e.g. `4` or `4.8`. A task listed here counts as done. */
export function renderProgress(file: TaskMasterFile, tag: string, current: readonly string[] = []): string {
  const entry = file[tag]
  if (!entry) {
    const known = Object.keys(file).sort().join(', ')
    throw new Error(`Unknown Task Master tag "${tag}". Known tags: ${known}`)
  }
  const wanted = new Set(current.map((id) => id.trim()).filter((id) => id !== ''))
  const seen = new Set<string>()

  const line = (item: TaskMasterItem, id: string, depth: number): string => {
    const isCurrent = wanted.has(id)
    if (isCurrent) seen.add(id)
    const done = isCurrent || item.status === 'done'
    const note = isCurrent ? ' ← this PR' : NOTED_STATUSES[item.status] ? ` (${NOTED_STATUSES[item.status]})` : ''
    return `${'  '.repeat(depth)}- [${done ? 'x' : ' '}] ${id}. ${item.title}${note}`
  }

  const lines: string[] = []
  let doneCount = 0
  for (const task of entry.tasks) {
    const id = String(task.id)
    if (wanted.has(id) || task.status === 'done') doneCount += 1
    lines.push(line(task, id, 0))
    for (const sub of task.subtasks ?? []) {
      lines.push(line(sub, `${id}.${String(sub.id)}`, 1))
    }
  }

  const missing = [...wanted].filter((id) => !seen.has(id))
  if (missing.length > 0) {
    throw new Error(`Task id(s) not found in tag "${tag}": ${missing.join(', ')}`)
  }

  const header = `## Progress\n\n\`${tag}\`: ${doneCount} of ${entry.tasks.length} tasks done once this PR merges.\n`
  return `${header}\n${lines.join('\n')}\n`
}
