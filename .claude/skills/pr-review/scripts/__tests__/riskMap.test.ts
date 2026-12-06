import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { loadRiskMap, tierForPath, unmatchedPaths } from '../riskMap'

const riskMap = loadRiskMap()

describe('map completeness', () => {
  it('reports files that match no glob', () => {
    expect(
      unmatchedPaths(['packages/frontend/src/views/HomeView.vue', 'mystery/file.xyz'], riskMap),
    ).toEqual(['mystery/file.xyz'])
  })

  it('covers every git-tracked file in this repo', () => {
    const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
    expect(unmatchedPaths(files, riskMap)).toEqual([])
  })
})

describe('tierForPath', () => {
  it('puts money maths in tier 1 with its area', () => {
    expect(
      tierForPath(
        'packages/frontend/src/helpers/dataSummaryCalculations/getTotalAmountForMonth.ts',
        riskMap,
      ),
    ).toEqual({
      tier: 1,
      areas: ['money'],
    })
  })

  it('takes the highest tier when a file matches several areas', () => {
    // a test inside a tier 1 folder stays tier 1: weakening it is a tier 1 risk
    const result = tierForPath(
      'packages/frontend/src/helpers/bankInfoFormatting/__tests__/formatBankData.test.ts',
      riskMap,
    )
    expect(result.tier).toBe(1)
    expect(result.areas).toContain('paste-parsing')
  })

  it('matches every handler folder for tenant isolation', () => {
    expect(
      tierForPath('packages/backend/src/income/handler/updateIncomeHandler.ts', riskMap).tier,
    ).toBe(1)
  })

  it('puts design system components in tier 3', () => {
    expect(
      tierForPath('packages/frontend/src/components/DesignSystem/Spinner.vue', riskMap).tier,
    ).toBe(3)
  })

  it('defaults unmatched files to tier 2 with no area', () => {
    expect(tierForPath('mystery/file.xyz', riskMap)).toEqual({ tier: 2, areas: [] })
  })
})
