import { isTestFile, matchesAny, tierForPath, type RiskMap, type Tier } from './riskMap'

export interface Hunk {
  file: string
  status: 'added' | 'deleted' | 'modified'
  /** start and end of the hunk in the new file (inclusive). For a deleted file, the old range. */
  newStart: number
  newEnd: number
  oldStart: number
  /** line numbers in the new file of every added line */
  addedLines: number[]
  added: string[]
  removed: string[]
  removedCount: number
}

export interface TieredHunk extends Hunk {
  tier: Tier
  pathTier: Tier
  areas: string[]
  /** ids of content triggers hit by the changed lines */
  triggers: string[]
}

/** Split a unified diff into hunks and give each the tier of its path, raised to 1 by any content trigger. */
export function tierHunks(diff: string, riskMap: RiskMap): TieredHunk[] {
  return parseDiff(diff).map((hunk) => {
    const { tier: pathTier, areas } = tierForPath(hunk.file, riskMap)
    const triggers = contentTriggersFor(hunk, riskMap)
    return { ...hunk, pathTier, areas, triggers, tier: triggers.length > 0 ? 1 : pathTier }
  })
}

export function parseDiff(diff: string): Hunk[] {
  const hunks: Hunk[] = []
  let file = ''
  let status: Hunk['status'] = 'modified'
  let current: Hunk | undefined
  let newLine = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = undefined
      status = 'modified'
      file = line.replace(/^diff --git a\/.* b\//, '')
    } else if (line.startsWith('new file mode')) status = 'added'
    else if (line.startsWith('deleted file mode')) status = 'deleted'
    else if (line.startsWith('+++ ') && !line.startsWith('+++ /dev/null')) file = line.slice(6)
    else if (line.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!match) continue
      const oldStart = Number(match[1])
      const newStart = Number(match[3])
      const newCount = match[4] === undefined ? 1 : Number(match[4])
      const oldCount = match[2] === undefined ? 1 : Number(match[2])
      current = {
        file,
        status,
        oldStart,
        newStart: status === 'deleted' ? oldStart : newStart,
        newEnd:
          status === 'deleted' ? oldStart + oldCount - 1 : newStart + Math.max(newCount, 1) - 1,
        addedLines: [],
        added: [],
        removed: [],
        removedCount: 0,
      }
      hunks.push(current)
      newLine = newStart
    } else if (current) {
      if (line.startsWith('+')) {
        current.added.push(line.slice(1))
        current.addedLines.push(newLine++)
      } else if (line.startsWith('-')) {
        current.removed.push(line.slice(1))
        current.removedCount++
      } else if (line.startsWith(' ')) newLine++
    }
  }
  return hunks
}

function contentTriggersFor(hunk: Hunk, riskMap: RiskMap): string[] {
  if (matchesAny(hunk.file, riskMap.triggerExempt)) return []
  return riskMap.contentTriggers
    .filter((trigger) => {
      if (trigger.files && !matchesAny(hunk.file, trigger.files)) return false
      if (trigger.excludeTests && isTestFile(hunk.file, riskMap)) return false
      const lines =
        trigger.side === 'added'
          ? hunk.added
          : trigger.side === 'removed'
            ? hunk.removed
            : [...hunk.added, ...hunk.removed]
      const pattern = new RegExp(trigger.pattern, trigger.flags ?? '')
      return lines.some((line) => pattern.test(line))
    })
    .map((trigger) => trigger.id)
}
