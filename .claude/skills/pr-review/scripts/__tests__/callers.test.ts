import { describe, expect, it } from 'vitest'
import { findOneHopCallers, type Repo } from '../callers'
import type { TieredHunk } from '../tiering'

function repo(files: Record<string, string>): Repo {
  return { files: Object.keys(files), read: (file) => files[file] }
}

function hunk(
  file: string,
  newStart: number,
  newEnd: number,
  tier: 1 | 2 | 3 = 2,
  status: TieredHunk['status'] = 'modified',
): TieredHunk {
  return {
    file,
    status,
    newStart,
    newEnd,
    oldStart: newStart,
    addedLines: [],
    added: [],
    removed: [],
    removedCount: 0,
    tier,
    pathTier: tier,
    areas: [],
    triggers: [],
  }
}

const money = [
  "import { round } from './round'", // 1
  '', // 2
  'export function total(xs: number[]) {', // 3
  '  return xs.reduce((a, b) => a + b, 0)', // 4
  '}', // 5
  '', // 6
  'export function average(xs: number[]) {', // 7
  '  return total(xs) / xs.length', // 8
  '}', // 9
].join('\n')

describe('findOneHopCallers', () => {
  it('finds the unchanged code that uses a changed export, at the hunk tier', () => {
    const files = repo({
      'packages/frontend/src/helpers/money.ts': money,
      'packages/frontend/src/views/Summary.vue': [
        '<script setup lang="ts">',
        "import { total } from '@/helpers/money'",
        'const t = total([1, 2])',
        '</script>',
      ].join('\n'),
      'packages/frontend/src/views/Other.vue': [
        "import { average } from '../helpers/money'",
        'const a = average([1])',
      ].join('\n'),
    })
    const callers = findOneHopCallers(
      [hunk('packages/frontend/src/helpers/money.ts', 4, 4, 1)],
      files,
    )
    expect(callers).toEqual([
      {
        file: 'packages/frontend/src/views/Summary.vue',
        lines: [3],
        symbols: ['total'],
        of: 'packages/frontend/src/helpers/money.ts',
        tier: 1,
      },
    ])
  })

  it('ignores test files and files that are themselves in the diff', () => {
    const files = repo({
      'packages/frontend/src/helpers/money.ts': money,
      'packages/frontend/src/helpers/__tests__/money.test.ts':
        "import { total } from '../money'\ntotal([])",
      'packages/frontend/src/views/Summary.vue':
        "import { total } from '@/helpers/money'\ntotal([])",
    })
    const callers = findOneHopCallers(
      [
        hunk('packages/frontend/src/helpers/money.ts', 4, 4),
        hunk('packages/frontend/src/views/Summary.vue', 2, 2),
      ],
      files,
    )
    expect(callers).toEqual([])
  })

  it('treats a change outside any export as changing every export', () => {
    const files = repo({
      'packages/frontend/src/helpers/money.ts': money,
      'packages/frontend/src/views/Other.vue':
        "import { average } from '../helpers/money'\nconst a = average([1])",
    })
    const callers = findOneHopCallers([hunk('packages/frontend/src/helpers/money.ts', 1, 1)], files)
    expect(callers.map((c) => c.file)).toEqual(['packages/frontend/src/views/Other.vue'])
  })

  it('resolves contract imports and finds callers of a deleted file', () => {
    const files = repo({
      'packages/backend/src/expense/handler/create.ts':
        "import type { Expense } from '@contracts/expense/models'\nlet e: Expense",
    })
    const callers = findOneHopCallers(
      [hunk('contracts/expense/models.ts', 1, 3, 2, 'deleted')],
      files,
    )
    expect(callers).toEqual([
      {
        file: 'packages/backend/src/expense/handler/create.ts',
        lines: [2],
        symbols: ['Expense'],
        of: 'contracts/expense/models.ts',
        tier: 2,
      },
    ])
  })

  it('finds dynamic imports, such as lazy routes', () => {
    const files = repo({
      'packages/frontend/src/views/HomeView.vue': '<template><div /></template>',
      'packages/frontend/src/router/index.ts':
        "const routes = [{ component: () => import('../views/HomeView.vue') }]",
    })
    const callers = findOneHopCallers(
      [hunk('packages/frontend/src/views/HomeView.vue', 1, 1)],
      files,
    )
    expect(callers).toEqual([
      {
        file: 'packages/frontend/src/router/index.ts',
        lines: [1],
        symbols: ['default'],
        of: 'packages/frontend/src/views/HomeView.vue',
        tier: 2,
      },
    ])
  })

  it('follows a barrel file that re-exports the changed module', () => {
    const files = repo({
      'packages/frontend/src/components/Table/useSort.ts':
        'export function useSort() {\n  return 1\n}',
      'packages/frontend/src/components/Table/index.ts': "export * from './useSort'",
      'packages/frontend/src/views/List.vue':
        "import { useSort } from '@/components/Table'\nuseSort()",
    })
    const callers = findOneHopCallers(
      [hunk('packages/frontend/src/components/Table/useSort.ts', 2, 2)],
      files,
    )
    expect(callers.map((c) => c.file)).toEqual(['packages/frontend/src/views/List.vue'])
  })
})
