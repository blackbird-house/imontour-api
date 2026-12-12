/**
 * The GitHub workflows must agree with the rest of the repo: the deploy roles in `bootstrap.yaml`
 * trust only the triggers `scripts/aws-bootstrap.sh` gives them, in the accounts `samconfig.toml`
 * names. A drift here only shows up as a failed (or wrong) deploy, so it is checked without one.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  id?: string
  uses?: string
  run?: string
  if?: string
  with?: Record<string, unknown>
}
interface Job {
  uses?: string
  if?: string
  needs?: string | string[]
  permissions?: Record<string, string>
  steps?: Step[]
}
interface Workflow {
  on: Record<string, { branches?: string[]; tags?: string[] } | null>
  permissions?: Record<string, string>
  jobs: Record<string, Job>
}

const dir = '.github/workflows'
const workflows = new Map(
  readdirSync(dir).map((file) => [file, parse(readFileSync(`${dir}/${file}`, 'utf8')) as Workflow]),
)
const workflow = (file: string): Workflow => {
  const found = workflows.get(file)
  if (!found) throw new Error(`no ${dir}/${file}`)
  return found
}
const steps = (file: string): Step[] => Object.values(workflow(file).jobs).flatMap((job) => job.steps ?? [])
const scripts = (file: string): string =>
  steps(file)
    .map((step) => step.run ?? '')
    .join('\n')

const samconfig = readFileSync('samconfig.toml', 'utf8')
const account = (env: string): string => {
  const match = samconfig.match(new RegExp(`\\[${env}\\.deploy\\.parameters\\][^[]*?arn:aws:iam::(\\d{12}):role/`))
  if (!match?.[1]) throw new Error(`no role_arn for ${env} in samconfig.toml`)
  return match[1]
}

describe('every workflow', () => {
  it('pins each third-party action to a commit SHA', () => {
    const uses = [...workflows.keys()].flatMap((file) =>
      Object.values(workflow(file).jobs).flatMap((job) => [job.uses, ...(job.steps ?? []).map((step) => step.uses)]),
    )
    const unpinned = uses.filter((use) => use && !use.startsWith('./') && !/@[0-9a-f]{40}$/.test(use))
    expect(unpinned).toEqual([])
  })

  it('uses no long-lived AWS keys', () => {
    for (const file of workflows.keys()) {
      expect(readFileSync(`${dir}/${file}`, 'utf8')).not.toMatch(/aws-access-key-id|AWS_SECRET_ACCESS_KEY/)
    }
  })
})

describe('ci.yml', () => {
  it('runs on every pull request, and can be called by the deploy', () => {
    expect(Object.keys(workflow('ci.yml').on)).toEqual(expect.arrayContaining(['pull_request', 'workflow_call']))
  })

  it('runs the gate checks, the tests and the SAM checks', () => {
    for (const command of [
      'npm run format:check',
      'npm run lint',
      'npm run build',
      'npm test',
      'npm run openapi:check',
      'npm run collection:check',
      'npm run legal:check',
      'sam validate --lint',
      'sam build',
    ]) {
      expect(scripts('ci.yml')).toContain(command)
    }
  })

  it('never gets an AWS identity', () => {
    expect(readFileSync(`${dir}/ci.yml`, 'utf8')).not.toContain('id-token')
  })
})

describe('deploy.yml', () => {
  it('is triggered by exactly the refs the deploy roles trust', () => {
    expect(workflow('deploy.yml').on['push']).toEqual({ branches: ['develop', 'staging'], tags: ['v*'] })
    const bootstrap = readFileSync('scripts/aws-bootstrap.sh', 'utf8')
    // GitHub sends immutable subjects for this repo (owner and repo ids in the name):
    // gh api repos/blackbird-house/imontour-api/actions/oidc/customization/sub
    expect(bootstrap).toContain('repo="blackbird-house@168590626/imontour-api@1426717608"')
    expect(bootstrap).toContain('dev)     subjects="repo:$repo:ref:refs/heads/develop"')
    expect(bootstrap).toContain('staging) subjects="repo:$repo:ref:refs/heads/staging"')
    expect(bootstrap).toContain('prod)    subjects="repo:$repo:ref:refs/tags/v*"')
  })

  it.each([
    ['refs/heads/develop', 'dev'],
    ['refs/heads/staging', 'staging'],
    ['refs/tags/v*', 'prod'],
  ])('deploys %s to %s, in the account samconfig.toml names', (ref, env) => {
    expect(scripts('deploy.yml')).toContain(`${ref}) env=${env} account=${account(env)} ;;`)
  })

  it('deploys only after the checks, without GitHub environments (the role trusts the ref)', () => {
    const jobs = workflow('deploy.yml').jobs
    expect(jobs['checks']?.uses).toBe('./.github/workflows/ci.yml')
    expect(jobs['build']?.needs).toBe('checks')
    expect(jobs['deploy']?.needs).toBe('build')
    expect(jobs['deploy']).not.toHaveProperty('environment')
    expect(jobs['deploy']?.permissions).toEqual({ contents: 'read', 'id-token': 'write' })
  })

  it('does nothing at all on a ref that does not deploy', () => {
    const condition = workflow('deploy.yml').jobs['checks']?.if
    for (const ref of ['refs/heads/develop', 'refs/heads/staging', 'refs/tags/v']) expect(condition).toContain(ref)
  })

  it('never runs anything from npm in a job that can get AWS credentials', () => {
    const jobs = workflow('deploy.yml').jobs
    expect(jobs['build']?.permissions?.['id-token']).toBeUndefined()
    const deploy = (jobs['deploy']?.steps ?? []).map((step) => `${step.run ?? ''} ${step.uses ?? ''}`).join('\n')
    expect(deploy).not.toMatch(/\bnpm\b|\bnpx\b|node_modules|sam build|setup-node/)
    expect(deploy).toContain('sam deploy')
  })
})

describe('release-please.yml', () => {
  it('starts the prod deploy on the new tag, since a tag made with the workflow token triggers nothing', () => {
    expect(workflow('deploy.yml').on).toHaveProperty('workflow_dispatch')
    const dispatch = steps('release-please.yml').find((step) => step.run?.includes('gh workflow run deploy.yml'))
    expect(dispatch?.run).toContain('--ref "$TAG"')
    expect(workflow('release-please.yml').jobs['deploy']?.if).toContain('release_created')
  })

  it('never gives the third-party action a token that can start a workflow', () => {
    const release = workflow('release-please.yml')
    expect(release.permissions).toEqual({})
    expect(release.jobs['release-please']?.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' })
    expect(release.jobs['deploy']?.permissions).toEqual({ actions: 'write' })
    expect((release.jobs['deploy']?.steps ?? []).map((step) => step.uses).filter(Boolean)).toEqual([])
  })
})
