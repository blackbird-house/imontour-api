// Prints the "Progress" section for a PR description.
//
//   npm run -s pr:progress -- <tag> [--current <id>[,<id>...]] [--tasks <path>]
//
// <tag> is the Task Master tag (the epic). --current names the task(s) the PR delivers
// (e.g. 4 or 4.8); they are checked and marked "this PR". Paste the output into the PR body,
// and refresh it with `gh pr edit` before merging.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderProgress, type TaskMasterFile } from './lib/prProgress.js'

const args = process.argv.slice(2)
const option = (name: string): string | undefined => {
  const at = args.indexOf(name)
  if (at === -1) return undefined
  const value = args[at + 1]
  if (value === undefined || value.startsWith('--')) {
    console.error(`${name} needs a value`)
    process.exit(2)
  }
  args.splice(at, 2)
  return value
}

const current = option('--current')
const tasksPath = option('--tasks') ?? fileURLToPath(new URL('../.taskmaster/tasks/tasks.json', import.meta.url))
const [tag] = args
if (!tag || args.length > 1) {
  console.error('usage: npm run -s pr:progress -- <tag> [--current <id>[,<id>...]] [--tasks <path>]')
  process.exit(2)
}

let file: TaskMasterFile
try {
  file = JSON.parse(readFileSync(tasksPath, 'utf8')) as TaskMasterFile
} catch (error) {
  console.error(`Cannot read ${tasksPath}: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

try {
  process.stdout.write(renderProgress(file, tag, current ? current.split(',') : []))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
