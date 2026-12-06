import { describe, expect, it } from 'vitest'
import { selectChecks } from '../checks'

const ids = (files: string[], postgresUp = false) => selectChecks(files, { postgresUp }).map((c) => c.id)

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

  it('skips backend e2e with a reason unless Postgres is up', () => {
    const skipped = selectChecks(['packages/backend/src/app.ts'], { postgresUp: false }).find((c) => c.id === 'backend-e2e')
    expect(skipped?.skip).toMatch(/Postgres/)
    const e2e = selectChecks(['packages/backend/src/app.ts'], { postgresUp: true }).find((c) => c.id === 'backend-e2e')
    expect(e2e?.skip).toMatch(/server/)
  })

  it('runs no package checks for docs, but runs the skill tests for a reviewer change', () => {
    expect(ids(['docs/adr/0001.md'])).toEqual([])
    expect(ids(['.claude/skills/pr-review/risk-map.json'])).toEqual(['pr-review-skill-types', 'pr-review-skill-unit'])
  })

  it('never runs a check in fix or watch mode', () => {
    const all = selectChecks(['tsconfig.json', '.claude/skills/pr-review/x.ts'], { postgresUp: true })
    for (const check of all) {
      const command = check.command.join(' ')
      expect(command).not.toMatch(/--fix|--watch|^npx vitest(?! run)/)
    }
  })
})
