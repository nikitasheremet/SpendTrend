import { isTestFile, matchesAny, type RiskMap } from './riskMap'

export interface FileLineCounts {
  file: string
  added: number
  removed: number
}

export interface Size {
  /** the number compared with the limit: tests at half weight, generated files left out */
  counted: number
  /** every added and removed line */
  raw: number
  limit: number
  overLimit: boolean
}

/** PR size for the size limit (PRD R7). Excluded files are still reviewed; they just don't count. */
export function countSize(files: FileLineCounts[], riskMap: RiskMap): Size {
  let counted = 0
  let raw = 0
  for (const { file, added, removed } of files) {
    raw += added + removed
    if (matchesAny(file, riskMap.sizeExcluded)) continue
    counted += (added + removed) * (isTestFile(file, riskMap) ? 0.5 : 1)
  }
  return { counted, raw, limit: riskMap.sizeLimit, overLimit: counted > riskMap.sizeLimit }
}
