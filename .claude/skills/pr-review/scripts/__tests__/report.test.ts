import { describe, expect, it } from 'vitest'
import { renderReport, verdictFor, type ReviewResult } from '../report'
import { loadRiskMap } from '../riskMap'
import type { TieredHunk } from '../tiering'

const riskMap = loadRiskMap()

function hunk(
  file: string,
  tier: 1 | 2 | 3,
  areas: string[],
  extra: Partial<TieredHunk> = {},
): TieredHunk {
  return {
    file,
    status: 'modified',
    newStart: 10,
    newEnd: 12,
    oldStart: 10,
    addedLines: [11],
    added: ['x'],
    removed: [],
    removedCount: 0,
    tier,
    pathTier: tier,
    areas,
    triggers: [],
    ...extra,
  }
}

function result(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    target: {
      pr: 12,
      branch: 'w/0066',
      headSha: '1a2b3c4d5e',
      baseSha: '5d6e7f8a9b',
      baseRef: 'dev',
      title: 'Catalogue',
    },
    workItem: { id: 'W-0066', found: true },
    size: { counted: 40, raw: 40, limit: 800, overLimit: false },
    hunks: [],
    callers: [],
    coverage: [],
    checks: [{ id: 'frontend-unit', label: 'frontend unit', status: 'passed', durationMs: 1000 }],
    treeChanges: [],
    mapGaps: [],
    stopped: null,
    warnings: [],
    durationMs: 60_000,
    riskMap,
    ...overrides,
  }
}

describe('verdictFor', () => {
  it('never says clear in P0, even when every check passes', () => {
    expect(verdictFor(result())).toBe('clear-with-checks')
  })

  it('says too-large over the size limit', () => {
    expect(
      verdictFor(result({ size: { counted: 900, raw: 900, limit: 800, overLimit: true } })),
    ).toBe('too-large')
  })
})

describe('renderReport', () => {
  it('opens with the verdict, work item, SHAs and size', () => {
    const report = renderReport(result())
    expect(report.split('\n')[0]).toBe(
      'Verdict: clear-with-checks · W-0066 linked · head 1a2b3c4 on dev 5d6e7f8 · 40 lines',
    )
  })

  it('lists every tier 1 area touched, and every tier 1 item to look at with its invariants', () => {
    const report = renderReport(
      result({
        hunks: [
          hunk(
            'packages/frontend/src/helpers/dataSummaryCalculations/getTotalAmountForMonth.ts',
            1,
            ['money'],
          ),
          hunk('packages/frontend/src/helpers/date/formatDate.ts', 1, ['dates']),
        ],
        coverage: [
          {
            file: 'packages/frontend/src/helpers/dataSummaryCalculations/getTotalAmountForMonth.ts',
            executable: 1,
            covered: 1,
            coveredLines: [11],
            uncoveredLines: [],
          },
          {
            file: 'packages/frontend/src/helpers/date/formatDate.ts',
            executable: 1,
            covered: 0,
            coveredLines: [],
            uncoveredLines: [11],
          },
        ],
      }),
    )
    expect(report).toContain(
      '## Tier 1 touched\n\nMoney maths and totals: getTotalAmountForMonth.ts (executed) · Dates and periods: formatDate.ts (not executed)',
    )
    const lookAt = section(report, 'For you to look at')
    expect(lookAt).toContain('[tier 1] packages/frontend/src/helpers/date/formatDate.ts:10-12')
    expect(lookAt).toContain('A transaction stays in its calendar month')
    expect(lookAt).toContain(
      '[tier 1] packages/frontend/src/helpers/dataSummaryCalculations/getTotalAmountForMonth.ts:10-12',
    )
  })

  it('shows 5 tier 2/3 items and folds the rest, keeping all of them', () => {
    const hunks = Array.from({ length: 7 }, (_, i) =>
      hunk(`packages/frontend/src/views/View${i}.vue`, 2, ['frontend-features']),
    )
    const report = renderReport(result({ hunks }))
    const lookAt = section(report, 'For you to look at')
    expect(lookAt).toContain('<details><summary>2 more tier 2/3 items</summary>')
    for (let i = 0; i < 7; i++) expect(lookAt).toContain(`View${i}.vue`)
    expect(lookAt.indexOf('View4.vue')).toBeLessThan(lookAt.indexOf('<details>'))
  })

  it('lists tier 2 files that tests cannot cover, and compresses line lists', () => {
    const report = renderReport(
      result({
        hunks: [
          hunk('.claude/settings.json', 2, ['review-tooling']),
          hunk('packages/frontend/src/views/A.vue', 2, ['frontend-features'], {
            addedLines: [3, 4, 5, 9],
          }),
        ],
        coverage: [
          {
            file: '.claude/settings.json',
            executable: 0,
            covered: 0,
            coveredLines: [],
            uncoveredLines: [],
            notApplicable: 'not code',
          },
          {
            file: 'packages/frontend/src/views/A.vue',
            executable: 4,
            covered: 0,
            coveredLines: [],
            uncoveredLines: [3, 4, 5, 9],
          },
        ],
      }),
    )
    expect(section(report, 'For you to look at')).toContain(
      '[tier 2] .claude/settings.json:10-12. Not code, so no test covers it.',
    )
    expect(section(report, 'Coverage')).toContain('lines 3-5,9 not run by any passing test')
  })

  it('reports failed checks, a changed tree and the gates that failed', () => {
    const report = renderReport(
      result({
        checks: [
          {
            id: 'frontend-unit',
            label: 'frontend unit',
            status: 'failed',
            reason: 'exit code 1',
            durationMs: 1,
          },
          {
            id: 'backend-e2e',
            label: 'backend e2e',
            status: 'skipped',
            reason: 'Postgres is not up',
            durationMs: 0,
          },
        ],
        treeChanges: [' M packages/frontend/src/a.ts'],
      }),
    )
    expect(section(report, 'Mechanical checks')).toContain(
      'frontend unit ✗ · backend e2e skipped (Postgres is not up) · tree changed ✗',
    )
    const gates = section(report, 'Gates for clear')
    expect(gates).toMatch(/passed/)
    expect(gates).toContain('mechanical checks')
    expect(gates).toContain('phase P0 never allows clear')
  })

  it('says when the review hit the time ceiling and what it did not check', () => {
    const report = renderReport(
      result({
        stopped: { reason: 'time ceiling', notChecked: ['frontend build'] },
        checks: [
          {
            id: 'frontend-build',
            label: 'frontend build',
            status: 'not-run',
            reason: 'stopped: time ceiling',
            durationMs: 0,
          },
        ],
      }),
    )
    expect(report.split('\n')[0]).toContain('stopped: time ceiling')
    expect(report).toContain('Not checked: frontend build')
  })
})

function section(report: string, title: string): string {
  const start = report.indexOf(`## ${title}`)
  const next = report.indexOf('\n## ', start + 1)
  return report.slice(start, next === -1 ? undefined : next)
}
