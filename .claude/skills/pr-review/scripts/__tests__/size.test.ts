import { describe, expect, it } from 'vitest'
import { loadRiskMap } from '../riskMap'
import { countSize } from '../size'

const riskMap = loadRiskMap()

describe('countSize', () => {
  it('counts added and removed lines, tests at half weight, and skips generated files', () => {
    const size = countSize(
      [
        { file: 'packages/frontend/src/a.ts', added: 10, removed: 4 },
        { file: 'packages/frontend/src/__tests__/a.test.ts', added: 9, removed: 0 },
        { file: 'package-lock.json', added: 500, removed: 500 },
        { file: 'packages/backend/drizzle/meta/0002_snapshot.json', added: 300, removed: 0 },
        { file: 'packages/backend/drizzle/0002_x.sql', added: 6, removed: 0 },
      ],
      riskMap,
    )
    expect(size).toEqual({ counted: 24.5, raw: 1329, limit: 800, overLimit: false })
  })

  it('is over the limit above 800 counted lines', () => {
    expect(
      countSize([{ file: 'packages/frontend/src/a.ts', added: 801, removed: 0 }], riskMap)
        .overLimit,
    ).toBe(true)
  })
})
