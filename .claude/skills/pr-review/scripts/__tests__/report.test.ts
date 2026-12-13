import { describe, expect, it } from 'vitest'
import type { Candidate } from '../finders'
import type { ModelStageResult, Verification } from '../modelStage'
import { lookAtItems, renderReport, verdictFor, type ReviewResult } from '../report'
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
    model: null,
    ackedKeys: [],
    ...overrides,
  }
}

describe('verdictFor', () => {
  it('never says clear in P1, even when every check passes and nothing was found', () => {
    expect(verdictFor(result())).toBe('clear-with-checks')
  })

  it('says issues when any finding is confirmed, even over the size limit', () => {
    expect(verdictFor(result({ model: model([verification('confirmed')]) }))).toBe('issues')
    expect(
      verdictFor(
        result({
          size: { counted: 900, raw: 900, limit: 800, overLimit: true },
          model: model([verification('confirmed')]),
        }),
      ),
    ).toBe('issues')
    expect(verdictFor(result({ model: model([verification('unverified')]) }))).toBe(
      'clear-with-checks',
    )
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

  it('says the work item was not checked when there is no vault to look in', () => {
    const report = renderReport(result({ workItem: { id: 'W-0066', found: false, noVault: true } }))
    expect(report.split('\n')[0]).toContain('W-0066 not checked (no vault in this environment)')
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
    expect(gates).toContain('phase P1 never allows clear')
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

describe('renderReport with the model stage', () => {
  it('lists confirmed findings with what breaks, the evidence and the test patch', () => {
    const report = renderReport(
      result({
        model: model([
          verification('confirmed', {
            claim: {
              outcome: 'confirmed',
              evidence: {
                kind: 'failing-test',
                testFile: 'x.pr-review-c1.test.ts',
                testName: 'nets',
              },
              explanation: 'it fails',
              userImpact: 'Totals count paid-back expenses in full.',
            },
            patch: '+++ b/x.pr-review-c1.test.ts\n+it()',
          }),
        ]),
      }),
    )
    const findings = section(report, 'Findings (confirmed)')
    expect(findings).toContain(
      '1. [tier 1] packages/frontend/src/helpers/dataSummaryCalculations/total.ts:10. Uses the amount instead of the net amount',
    )
    expect(findings).toContain('Totals count paid-back expenses in full.')
    expect(findings).toContain('Evidence: failing test `nets` in `x.pr-review-c1.test.ts`')
    expect(findings).toContain('```diff\n+++ b/x.pr-review-c1.test.ts')
  })

  it('puts unverified candidates in "For you to look at" with why, and folds refuted ones with their evidence', () => {
    const report = renderReport(
      result({
        model: model([
          verification('unverified', { note: 'verifier unsure: no fixture' }),
          verification('refuted', {
            candidate: { ...candidate, id: 'c2', line: 30, endLine: 30, summary: 'Off by one' },
            claim: {
              outcome: 'refuted',
              evidence: { kind: 'passing-test', testFile: 't.test.ts', testName: 'month end' },
              explanation: 'the boundary is right',
            },
          }),
        ]),
      }),
    )
    const lookAt = section(report, 'For you to look at')
    expect(lookAt).toContain(
      '[tier 1] packages/frontend/src/helpers/dataSummaryCalculations/total.ts:10. Possible problem (combined finder, unverified): Uses the amount instead of the net amount',
    )
    expect(lookAt).toContain('verifier unsure: no fixture')
    expect(report).toContain('<details><summary>1 refuted candidate</summary>')
    expect(report).toContain('Off by one')
    expect(report).toContain('passing test `month end`')
  })

  it('cuts a long verifier answer short in "For you to look at", at a word boundary', () => {
    const long = `verifier unsure: ${'the input never reaches this branch today '.repeat(20)}`
    const lookAt = section(
      renderReport(result({ model: model([verification('unverified', { note: long })]) })),
      'For you to look at',
    )
    const item = lookAt.split('\n').find((line) => line.includes('Possible problem'))!
    expect(item.length).toBeLessThan(700)
    expect(item).toMatch(/\w … \(full answer in verifications\.json in the run folder\)\.$/)
  })

  it('fails gate 6 and lists the problem when a finder failed or the review stopped', () => {
    const report = renderReport(
      result({
        model: {
          ...model([]),
          finders: [{ id: 'deep-money', status: 'failed', reason: 'exit code 1', candidates: 0 }],
        },
      }),
    )
    expect(section(report, 'For you to look at')).toContain(
      '[review] Finder deep-money failed: exit code 1',
    )
    expect(section(report, 'Gates for clear')).toContain(
      '6. ✗ no candidate dropped without refutation evidence',
    )
    const ok = renderReport(result({ model: model([]) }))
    expect(section(ok, 'Gates for clear')).toContain('6. ✓ no candidate dropped')
  })

  it('folds items the owner acknowledged, out of the numbering', () => {
    const base = result({
      hunks: [
        hunk('packages/frontend/src/views/A.vue', 2, ['frontend-features']),
        hunk('packages/frontend/src/views/B.vue', 2, ['frontend-features']),
      ],
    })
    const items = lookAtItems(base)
    expect(items.map((i) => i.n)).toEqual([1, 2])
    const acked = renderReport({ ...base, ackedKeys: [items[0].key] })
    const lookAt = section(acked, 'For you to look at')
    expect(lookAt).toContain('1. [tier 2] packages/frontend/src/views/B.vue')
    expect(lookAt).toContain('<details><summary>1 acknowledged item</summary>')
    expect(lookAtItems({ ...base, ackedKeys: [items[0].key] }).map((i) => i.n)).toEqual([1])
  })

  it('keeps an item key while its lines are the same, and changes it when they change', () => {
    const a = lookAtItems(
      result({ hunks: [hunk('packages/frontend/src/views/A.vue', 2, ['frontend-features'])] }),
    )
    const same = lookAtItems(
      result({
        hunks: [
          hunk('packages/frontend/src/views/A.vue', 2, ['frontend-features'], {
            newStart: 40,
            newEnd: 42,
          }),
        ],
      }),
    )
    const changed = lookAtItems(
      result({
        hunks: [
          hunk('packages/frontend/src/views/A.vue', 2, ['frontend-features'], { added: ['y'] }),
        ],
      }),
    )
    expect(same[0].key).toBe(a[0].key)
    expect(changed[0].key).not.toBe(a[0].key)
  })

  it('records hunks a deep finder walked through as traced', () => {
    const tier1 = hunk('packages/frontend/src/helpers/dataSummaryCalculations/total.ts', 1, [
      'money',
    ])
    const report = renderReport(
      result({
        hunks: [tier1],
        model: {
          ...model([]),
          finders: [{ id: 'deep-money', area: 'money', status: 'ok', candidates: 0 }],
        },
      }),
    )
    expect(section(report, 'Coverage')).toContain('| 1 | traced | deep finder deep-money |')
  })
})

const candidate: Candidate = {
  id: 'c1',
  finder: 'combined',
  file: 'packages/frontend/src/helpers/dataSummaryCalculations/total.ts',
  line: 10,
  endLine: 10,
  tier: 1,
  summary: 'Uses the amount instead of the net amount',
  failureScenario: 'amount 100, paid back 40 counts 100',
}

function verification(
  status: Verification['status'],
  extra: Partial<Verification> = {},
): Verification {
  return { candidate, status, ...extra }
}

function model(verifications: Verification[]): ModelStageResult {
  return {
    finders: [{ id: 'combined', status: 'ok', candidates: verifications.length }],
    verifications,
    stopped: false,
    treeRestored: [],
  }
}

function section(report: string, title: string): string {
  const start = report.indexOf(`## ${title}`)
  const next = report.indexOf('\n## ', start + 1)
  return report.slice(start, next === -1 ? undefined : next)
}
