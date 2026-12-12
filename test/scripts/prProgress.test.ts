import { describe, expect, it } from 'vitest'
import { renderProgress, type TaskMasterFile } from '../../scripts/lib/prProgress.js'

const file: TaskMasterFile = {
  serverless: {
    tasks: [
      { id: 1, title: 'Account and tooling', status: 'done' },
      {
        id: 2,
        title: 'Data layer',
        status: 'in-progress',
        subtasks: [
          { id: 1, title: 'Table', status: 'done' },
          { id: 2, title: 'Index', status: 'deferred' },
        ],
      },
      { id: 3, title: 'Deploy', status: 'pending' },
    ],
  },
  push: { tasks: [] },
}

describe('renderProgress', () => {
  it('lists every task and subtask, checking the done ones and noting open statuses', () => {
    expect(renderProgress(file, 'serverless')).toBe(
      [
        '## Progress',
        '',
        '`serverless`: 1 of 3 tasks done once this PR merges.',
        '',
        '- [x] 1. Account and tooling',
        '- [ ] 2. Data layer (in progress)',
        '  - [x] 2.1. Table',
        '  - [ ] 2.2. Index (deferred)',
        '- [ ] 3. Deploy',
        '',
      ].join('\n'),
    )
  })

  it('checks and marks the tasks this PR delivers, counting them as done', () => {
    const out = renderProgress(file, 'serverless', ['2', '3'])
    expect(out).toContain('`serverless`: 3 of 3 tasks done once this PR merges.')
    expect(out).toContain('- [x] 2. Data layer ← this PR')
    expect(out).toContain('- [x] 3. Deploy ← this PR')
  })

  it('marks a subtask as this PR without counting its parent as done', () => {
    const out = renderProgress(file, 'serverless', ['2.2'])
    expect(out).toContain('  - [x] 2.2. Index ← this PR')
    expect(out).toContain('- [ ] 2. Data layer (in progress)\n')
    expect(out).toContain('1 of 3 tasks done')
  })

  it('counts deferred tasks in the header', () => {
    const withDeferred: TaskMasterFile = {
      chat: {
        tasks: [
          { id: 1, title: 'Rooms', status: 'done' },
          { id: 2, title: 'Scanning', status: 'deferred' },
          { id: 3, title: 'Moderation', status: 'review' },
          { id: 4, title: 'Old idea', status: 'cancelled' },
        ],
      },
    }
    const out = renderProgress(withDeferred, 'chat')
    expect(out).toContain('`chat`: 1 of 4 tasks done once this PR merges (1 deferred).')
    expect(out).toContain('- [ ] 3. Moderation (in review)')
    expect(out).toContain('- [ ] 4. Old idea (cancelled)')
  })

  it('checks the subtasks of a task this PR delivers', () => {
    const out = renderProgress(file, 'serverless', ['2'])
    expect(out).toContain('- [x] 2. Data layer ← this PR')
    expect(out).toContain('  - [x] 2.1. Table\n')
    expect(out).toContain('  - [x] 2.2. Index\n')
  })

  it('says how many subtasks a done task still has open', () => {
    const doneParent: TaskMasterFile = {
      t: {
        tasks: [
          {
            id: 1,
            title: 'Parent',
            status: 'done',
            subtasks: [
              { id: 1, title: 'A', status: 'deferred' },
              { id: 2, title: 'B', status: 'pending' },
            ],
          },
        ],
      },
    }
    const out = renderProgress(doneParent, 't')
    expect(out).toContain('- [x] 1. Parent (2 subtasks open)')
    expect(out).toContain('  - [ ] 1.1. A (deferred)')
  })

  it('trims ids and rejects empty ones', () => {
    expect(renderProgress(file, 'serverless', [' 3 '])).toContain('- [x] 3. Deploy ← this PR')
    expect(() => renderProgress(file, 'serverless', ['1', ''])).toThrow('Empty task id')
  })

  it('rejects a tag without a tasks list', () => {
    expect(() => renderProgress({ broken: {} }, 'broken')).toThrow('Task Master tag "broken" has no tasks list')
  })

  it('rejects an unknown tag, naming the known ones', () => {
    expect(() => renderProgress(file, 'chatt')).toThrow('Unknown Task Master tag "chatt". Known tags: push, serverless')
  })

  it('rejects a current id that is not in the tag', () => {
    expect(() => renderProgress(file, 'serverless', ['9'])).toThrow('Task id(s) not found in tag "serverless": 9')
  })
})
