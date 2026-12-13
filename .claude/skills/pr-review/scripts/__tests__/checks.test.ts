import { describe, expect, it } from 'vitest'
import { nodePrefix, selectChecks } from '../checks'

const ids = (files: string[], postgresUp = false) =>
  selectChecks(files, { postgresUp }).map((c) => c.id)

describe('selectChecks', () => {
  it('runs only the frontend checks for a frontend change', () => {
    expect(ids(['packages/frontend/src/views/HomeView.vue'])).toEqual([
      'contracts-build',
      'frontend-type-check',
      'frontend-unit',
      'frontend-lint',
      'frontend-build',
    ])
  })

  it('runs both packages for a contracts change, which CI path filters miss', () => {
    const checks = ids(['contracts/expense/models.ts'])
    expect(checks).toContain('frontend-unit')
    expect(checks).toContain('backend-unit')
  })

  it('runs both packages for a root config change', () => {
    expect(ids(['tsconfig.json'])).toContain('backend-types')
    expect(ids(['package-lock.json'])).toContain('frontend-build')
  })

  it('runs unit tests without coverage when the head has no coverage dependency', () => {
    const files = ['packages/frontend/src/a.ts', 'packages/backend/src/b.ts']
    const checks = selectChecks(files, {
      postgresUp: false,
      coverage: { frontend: false, backend: true },
    })
    const frontend = checks.find((c) => c.id === 'frontend-unit')!
    expect(frontend.coverage).toBeUndefined()
    expect(frontend.command.join(' ')).not.toContain('--coverage')
    expect(frontend.note).toMatch(/^frontend unit ran without coverage: @vitest\/coverage-v8/)
    const backend = checks.find((c) => c.id === 'backend-unit')!
    expect(backend.coverage).toBe('coverage-backend')
    expect(backend.command.join(' ')).toContain('--coverage.enabled')
  })

  it('measures the skill tests when either package brings the coverage dependency', () => {
    const skill = (coverage: { frontend: boolean; backend: boolean }) =>
      selectChecks(['.claude/skills/pr-review/scripts/report.ts'], {
        postgresUp: false,
        coverage,
      }).find((c) => c.id === 'pr-review-skill-unit')!
    expect(skill({ frontend: false, backend: true }).coverage).toBe('coverage-skill')
    expect(skill({ frontend: false, backend: false }).coverage).toBeUndefined()
  })

  it('skips backend e2e with a reason unless Postgres is up', () => {
    const skipped = selectChecks(['packages/backend/src/app.ts'], { postgresUp: false }).find(
      (c) => c.id === 'backend-e2e',
    )
    expect(skipped?.skip).toMatch(/Postgres/)
    const e2e = selectChecks(['packages/backend/src/app.ts'], { postgresUp: true }).find(
      (c) => c.id === 'backend-e2e',
    )
    expect(e2e?.skip).toMatch(/server/)
  })

  it('runs no package checks for docs, but runs the skill tests for a reviewer change', () => {
    expect(ids(['docs/adr/0001.md'])).toEqual([])
    expect(ids(['.claude/skills/pr-review/risk-map.json'])).toEqual([
      'pr-review-skill-types',
      'pr-review-skill-unit',
    ])
  })

  it('never runs a check in fix or watch mode', () => {
    const all = selectChecks(['tsconfig.json', '.claude/skills/pr-review/x.ts'], {
      postgresUp: true,
    })
    for (const check of all) {
      const command = check.command.join(' ')
      expect(command).not.toMatch(/--fix|--watch|^npx vitest(?! run)/)
    }
  })
})

describe('nodePrefix', () => {
  const workflow = "steps:\n  - uses: actions/setup-node@v4\n    with:\n      node-version: '20'\n"

  it("runs checks on CI's Node major through mise when the local Node differs", () => {
    expect(nodePrefix(workflow, 'v26.13.1', true)).toEqual({
      prefix: ['mise', 'exec', 'node@20', '--'],
      ciNode: '20',
    })
  })

  it('runs checks directly when the local Node already matches', () => {
    expect(nodePrefix(workflow, 'v20.11.0', true)).toEqual({ prefix: [], ciNode: '20' })
  })

  it('warns when it cannot match CI', () => {
    expect(nodePrefix(workflow, 'v26.13.1', false)).toEqual({
      prefix: [],
      ciNode: '20',
      warning: 'checks ran on Node v26.13.1, but CI uses Node 20 and mise is not installed',
    })
  })
})
