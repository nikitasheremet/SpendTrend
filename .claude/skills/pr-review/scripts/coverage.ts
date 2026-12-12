import path from 'node:path'

/** One file's entry in istanbul's coverage-final.json, which @vitest/coverage-v8 writes with the json reporter. */
export interface FileCoverage {
  path: string
  statementMap: Record<string, { start: { line: number }; end: { line: number } }>
  s: Record<string, number>
}

export interface ChangedLines {
  file: string
  addedLines: number[]
}

export interface ChangedLineCoverage {
  file: string
  /** changed lines that hold a statement */
  executable: number
  /** of those, lines a passing test ran */
  covered: number
  coveredLines: number[]
  uncoveredLines: number[]
  /** why coverage doesn't apply to this file */
  notApplicable?: 'not code' | 'test file'
}

const CODE = /\.(ts|js|vue|mjs|cjs)$/

/**
 * How many changed lines the unit tests executed, per file. A file the run never loaded counts every
 * changed line as executable and uncovered, since nothing tells us which lines hold statements.
 */
export function changedLineCoverage(
  reports: Record<string, FileCoverage>[],
  root: string,
  changes: ChangedLines[],
  options: { isTest?: (file: string) => boolean } = {},
): ChangedLineCoverage[] {
  const byFile = new Map<string, FileCoverage[]>()
  for (const report of reports) {
    for (const entry of Object.values(report)) {
      const relative = path.relative(root, entry.path).split(path.sep).join('/')
      byFile.set(relative, [...(byFile.get(relative) ?? []), entry])
    }
  }
  return changes.map(({ file, addedLines }) => {
    if (!CODE.test(file)) return notApplicable(file, 'not code')
    if (options.isTest?.(file)) return notApplicable(file, 'test file')
    const entries = byFile.get(file)
    if (!entries)
      return {
        file,
        executable: addedLines.length,
        covered: 0,
        coveredLines: [],
        uncoveredLines: [...addedLines],
      }
    const lineHits = new Map<number, number>()
    for (const entry of entries) {
      for (const [id, location] of Object.entries(entry.statementMap)) {
        for (let line = location.start.line; line <= location.end.line; line++) {
          lineHits.set(line, (lineHits.get(line) ?? 0) + (entry.s[id] ?? 0))
        }
      }
    }
    const executable = addedLines.filter((line) => lineHits.has(line))
    const uncoveredLines = executable.filter((line) => lineHits.get(line) === 0)
    const coveredLines = executable.filter((line) => lineHits.get(line)! > 0)
    return {
      file,
      executable: executable.length,
      covered: coveredLines.length,
      coveredLines,
      uncoveredLines,
    }
  })
}

function notApplicable(file: string, reason: 'not code' | 'test file'): ChangedLineCoverage {
  return {
    file,
    executable: 0,
    covered: 0,
    coveredLines: [],
    uncoveredLines: [],
    notApplicable: reason,
  }
}
