// Renders the "Progress" section of a PR description from Task Master's tasks.json:
// every task of a tag (subtasks indented under their task), done ones checked, and the
// task(s) the PR delivers checked too and marked "this PR". See CLAUDE.md "Pull request descriptions".

export interface TaskMasterItem {
  id: number | string
  title: string
  status: string
  subtasks?: TaskMasterItem[]
}

export type TaskMasterFile = Record<string, { tasks?: TaskMasterItem[] } | undefined>

const NOTED_STATUSES: Record<string, string> = {
  'in-progress': 'in progress',
  review: 'in review',
  deferred: 'deferred',
  blocked: 'blocked',
  cancelled: 'cancelled',
}

/**
 * `current` are the ids the PR delivers, e.g. `4` or `4.8`; they count as done. A delivered
 * task delivers its subtasks too. A done task whose subtasks are still open says how many.
 */
export function renderProgress(file: TaskMasterFile, tag: string, current: readonly string[] = []): string {
  const entry = file[tag]
  if (!entry) {
    const known = Object.keys(file).sort().join(', ')
    throw new Error(`Unknown Task Master tag "${tag}". Known tags: ${known}`)
  }
  if (!Array.isArray(entry.tasks)) {
    throw new Error(`Task Master tag "${tag}" has no tasks list`)
  }
  const ids = current.map((id) => id.trim())
  if (ids.some((id) => id === '')) {
    throw new Error('Empty task id in the list of tasks this PR delivers')
  }
  const wanted = new Set(ids)
  const seen = new Set<string>()

  const lines: string[] = []
  let doneCount = 0
  let deferredCount = 0
  for (const task of entry.tasks) {
    const id = String(task.id)
    const delivered = wanted.has(id)
    if (delivered) seen.add(id)
    const done = delivered || task.status === 'done'
    if (done) doneCount += 1
    else if (task.status === 'deferred') deferredCount += 1

    const subLines: string[] = []
    let openSubtasks = 0
    for (const sub of task.subtasks ?? []) {
      const subId = `${id}.${String(sub.id)}`
      const subMarked = wanted.has(subId)
      if (subMarked) seen.add(subId)
      const subDone = delivered || subMarked || sub.status === 'done'
      if (!subDone) openSubtasks += 1
      const subNote = subMarked ? ' ← this PR' : subDone ? '' : noteFor(sub.status)
      subLines.push(`  - [${subDone ? 'x' : ' '}] ${subId}. ${sub.title}${subNote}`)
    }

    let note = delivered ? ' ← this PR' : done ? '' : noteFor(task.status)
    if (done && openSubtasks > 0) note += ` (${openSubtasks} subtask${openSubtasks === 1 ? '' : 's'} open)`
    lines.push(`- [${done ? 'x' : ' '}] ${id}. ${task.title}${note}`, ...subLines)
  }

  const missing = [...wanted].filter((id) => !seen.has(id))
  if (missing.length > 0) {
    throw new Error(`Task id(s) not found in tag "${tag}": ${missing.join(', ')}`)
  }

  const deferred = deferredCount > 0 ? ` (${deferredCount} deferred)` : ''
  const header = `## Progress\n\n\`${tag}\`: ${doneCount} of ${entry.tasks.length} tasks done once this PR merges${deferred}.\n`
  return `${header}\n${lines.join('\n')}\n`
}

function noteFor(status: string): string {
  const label = NOTED_STATUSES[status]
  return label ? ` (${label})` : ''
}
