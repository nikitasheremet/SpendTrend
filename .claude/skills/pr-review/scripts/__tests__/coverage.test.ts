import { describe, expect, it } from 'vitest'
import { changedLineCoverage } from '../coverage'

// istanbul coverage-final.json shape, as written by @vitest/coverage-v8 with the json reporter
const coverageJson = {
  '/scratch/packages/frontend/src/a.ts': {
    path: '/scratch/packages/frontend/src/a.ts',
    statementMap: {
      '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
      '1': { start: { line: 2, column: 0 }, end: { line: 3, column: 10 } },
      '2': { start: { line: 5, column: 0 }, end: { line: 5, column: 10 } },
    },
    s: { '0': 1, '1': 3, '2': 0 },
  },
}

describe('changedLineCoverage', () => {
  it('counts which changed executable lines a passing test ran', () => {
    const result = changedLineCoverage([coverageJson], '/scratch', [
      { file: 'packages/frontend/src/a.ts', addedLines: [1, 3, 4, 5] },
    ])
    // line 4 has no statement, so it is not executable
    expect(result).toEqual([
      {
        file: 'packages/frontend/src/a.ts',
        executable: 3,
        covered: 2,
        coveredLines: [1, 3],
        uncoveredLines: [5],
      },
    ])
  })

  it('does not expect coverage of test files', () => {
    const result = changedLineCoverage(
      [coverageJson],
      '/scratch',
      [{ file: 'packages/frontend/src/__tests__/a.test.ts', addedLines: [1] }],
      {
        isTest: (file) => file.includes('__tests__'),
      },
    )
    expect(result).toEqual([
      {
        file: 'packages/frontend/src/__tests__/a.test.ts',
        executable: 0,
        covered: 0,
        coveredLines: [],
        uncoveredLines: [],
        notApplicable: 'test file',
      },
    ])
  })

  it('reports files the coverage run never loaded as fully uncovered, and null for non-code', () => {
    const result = changedLineCoverage([coverageJson], '/scratch', [
      { file: 'packages/frontend/src/b.ts', addedLines: [7, 8] },
      { file: 'docs/x.md', addedLines: [1] },
    ])
    expect(result).toEqual([
      {
        file: 'packages/frontend/src/b.ts',
        executable: 2,
        covered: 0,
        coveredLines: [],
        uncoveredLines: [7, 8],
      },
      {
        file: 'docs/x.md',
        executable: 0,
        covered: 0,
        coveredLines: [],
        uncoveredLines: [],
        notApplicable: 'not code',
      },
    ])
  })
})
