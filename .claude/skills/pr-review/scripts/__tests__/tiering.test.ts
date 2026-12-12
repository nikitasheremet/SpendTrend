import { describe, expect, it } from 'vitest'
import { loadRiskMap } from '../riskMap'
import { tierHunks } from '../tiering'

const riskMap = loadRiskMap()

function diffFor(file: string, body: string, header = '@@ -10,3 +10,3 @@ function x() {'): string {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, header, body].join(
    '\n',
  )
}

describe('tierHunks', () => {
  it('tiers a hunk by its path and records its new line range', () => {
    const diff = diffFor(
      'packages/frontend/src/components/DesignSystem/Spinner.vue',
      [' <div>', '-  <span class="a" />', '+  <span class="b" />', ' </div>'].join('\n'),
    )
    const [hunk] = tierHunks(diff, riskMap)
    expect(hunk).toMatchObject({
      file: 'packages/frontend/src/components/DesignSystem/Spinner.vue',
      tier: 3,
      areas: ['cosmetic'],
      triggers: [],
      addedLines: [11],
      removedCount: 1,
      newStart: 10,
      newEnd: 12,
    })
  })

  it('moves a hunk to tier 1 when a changed line hits a content trigger', () => {
    const diff = diffFor(
      'packages/frontend/src/components/DesignSystem/Spinner.vue',
      [' const a = 1', '+localStorage.setItem("x", "y")'].join('\n'),
    )
    const [hunk] = tierHunks(diff, riskMap)
    expect(hunk.tier).toBe(1)
    expect(hunk.pathTier).toBe(3)
    expect(hunk.triggers).toEqual(['browser-storage'])
  })

  it('ignores triggers that only appear in unchanged context lines', () => {
    const diff = diffFor(
      'packages/frontend/src/components/DesignSystem/Spinner.vue',
      [' const amount = 1', '+const b = 2'].join('\n'),
    )
    expect(tierHunks(diff, riskMap)[0].tier).toBe(3)
  })

  it('flags deleted tests only on removed lines', () => {
    const removed = diffFor(
      'packages/frontend/src/views/__tests__/x.test.ts',
      ["-  it('works', () => {})"].join('\n'),
    )
    const added = diffFor(
      'packages/frontend/src/views/__tests__/x.test.ts',
      ["+  it('works', () => {})"].join('\n'),
    )
    expect(tierHunks(removed, riskMap)[0].triggers).toEqual(['removed-tests'])
    expect(tierHunks(added, riskMap)[0].triggers).toEqual([])
  })

  it('does not flag suppressions in test files', () => {
    const diff = diffFor(
      'packages/frontend/src/views/__tests__/x.test.ts',
      ['+const a = b as any'].join('\n'),
    )
    expect(tierHunks(diff, riskMap)[0].triggers).toEqual([])
  })

  it('does not apply content triggers to docs or to the reviewer itself', () => {
    const doc = diffFor('docs/agents/x.md', ['+Set the amount in localStorage'].join('\n'))
    const skill = diffFor(
      '.claude/skills/pr-review/scripts/checks.ts',
      ["+env: { NODE_ENV: 'test' }"].join('\n'),
    )
    expect(tierHunks(doc, riskMap)[0]).toMatchObject({ tier: 3, triggers: [] })
    expect(tierHunks(skill, riskMap)[0]).toMatchObject({ tier: 2, triggers: [] })
  })

  it('moves id fields in contracts to tier 1', () => {
    const diff = diffFor('contracts/expense/models.ts', ['+  categoryId: string'].join('\n'))
    expect(tierHunks(diff, riskMap)[0]).toMatchObject({ tier: 1, triggers: ['contract-ids'] })
  })

  it('splits several files and hunks, and handles new and deleted files', () => {
    const diff = [
      'diff --git a/docs/a.md b/docs/a.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/docs/a.md',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
      'diff --git a/docs/b.md b/docs/b.md',
      'deleted file mode 100644',
      '--- a/docs/b.md',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-gone',
      'diff --git a/docs/c.md b/docs/c.md',
      '--- a/docs/c.md',
      '+++ b/docs/c.md',
      '@@ -1 +1 @@',
      '-x',
      '+y',
      '@@ -20,2 +20,3 @@',
      ' z',
      '+w',
      ' v',
    ].join('\n')
    const hunks = tierHunks(diff, riskMap)
    expect(hunks.map((h) => [h.file, h.status, h.addedLines, h.removedCount])).toEqual([
      ['docs/a.md', 'added', [1, 2], 0],
      ['docs/b.md', 'deleted', [], 1],
      ['docs/c.md', 'modified', [1], 1],
      ['docs/c.md', 'modified', [21], 0],
    ])
  })
})
