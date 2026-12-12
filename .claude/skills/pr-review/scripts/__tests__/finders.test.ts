import { describe, expect, it } from 'vitest'
import { planFinders } from '../finders'
import { loadRiskMap } from '../riskMap'
import type { TieredHunk } from '../tiering'

const riskMap = loadRiskMap()

function hunk(file: string, extra: Partial<TieredHunk> = {}): TieredHunk {
  return {
    file,
    status: 'modified',
    newStart: 1,
    newEnd: 3,
    oldStart: 1,
    addedLines: [2],
    added: ['x'],
    removed: [],
    removedCount: 0,
    tier: 3,
    pathTier: 3,
    areas: ['cosmetic'],
    triggers: [],
    ...extra,
  }
}

describe('planFinders', () => {
  it('runs only the combined finder when no tier 1 hunk changed', () => {
    const plans = planFinders([hunk('packages/frontend/src/App.vue')], riskMap)
    expect(plans.map((p) => p.id)).toEqual(['combined'])
    expect(plans[0].hunks).toHaveLength(1)
  })

  it('adds one deep finder per tier 1 area, given only that area hunks, invariants and baseline', () => {
    const repo = hunk('packages/backend/src/expense/repository/x.ts', {
      tier: 1,
      pathTier: 1,
      areas: ['auth'],
    })
    const handler = hunk('packages/backend/src/income/handler/y.ts', {
      tier: 1,
      pathTier: 1,
      areas: ['auth'],
    })
    const money = hunk('packages/backend/src/utilities/decimalToInteger.ts', {
      tier: 1,
      pathTier: 1,
      areas: ['money'],
    })
    const plans = planFinders([repo, money, handler, hunk('README.md')], riskMap)

    expect(plans.map((p) => p.id)).toEqual(['combined', 'deep-money', 'deep-auth'])
    const auth = plans.find((p) => p.id === 'deep-auth')!
    expect(auth.hunks.map((h) => h.file)).toEqual([repo.file, handler.file])
    expect(auth.area?.invariants.join(' ')).toContain('accountId')
    expect(auth.knownViolations.map((v) => v.id)).toEqual(['tenant-isolation'])
    expect(plans.find((p) => p.id === 'deep-money')!.knownViolations).toEqual([])
  })

  it('sends a hunk a content trigger moved to tier 1 to the trigger areas', () => {
    const plans = planFinders(
      [
        hunk('packages/frontend/src/components/Foo.vue', {
          tier: 1,
          pathTier: 2,
          areas: ['frontend-features'],
          triggers: ['browser-storage', 'suppressions'],
        }),
      ],
      riskMap,
    )
    expect(plans.map((p) => p.id)).toEqual(['combined', 'deep-drafts'])
  })

  it('skips the combined finder on a PR over the size limit, but still reviews tier 1 deeply', () => {
    const plans = planFinders(
      [
        hunk('packages/frontend/src/store/store.ts', { tier: 1, pathTier: 1, areas: ['drafts'] }),
        hunk('packages/frontend/src/App.vue'),
      ],
      riskMap,
      { tooLarge: true },
    )
    expect(plans.map((p) => p.id)).toEqual(['deep-drafts'])
  })
})
