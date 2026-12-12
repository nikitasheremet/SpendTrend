import { describe, expect, it } from 'vitest'
import { judgeEvidence, type EvidenceFacts, type VerifierClaim } from '../evidence'
import type { Candidate } from '../finders'
import { loadRiskMap } from '../riskMap'

const riskMap = loadRiskMap()

const candidate: Candidate = {
  id: 'c1',
  finder: 'combined',
  file: 'packages/frontend/src/helpers/dataSummaryCalculations/total.ts',
  line: 10,
  endLine: 12,
  tier: 2,
  summary: 'Uses the amount instead of the net amount',
  failureScenario: 'An expense of 100 with 40 paid back counts as 100',
}

function facts(overrides: Partial<EvidenceFacts> = {}): EvidenceFacts {
  return {
    riskMap,
    lineCount: (file) => (file === candidate.file ? 40 : file === 'other.ts' ? 5 : undefined),
    addedLines: () => [],
    ...overrides,
  }
}

function claim(overrides: Partial<VerifierClaim>): VerifierClaim {
  return { outcome: 'unsure', evidence: { kind: 'none' }, explanation: 'why', ...overrides }
}

const trace = {
  kind: 'trace' as const,
  input: 'amount 100, paid back 40',
  steps: [
    { file: candidate.file, line: 11, note: 'sums e.amount' },
    { file: 'other.ts', line: 3, note: 'displays the sum' },
  ],
  output: 'shows 100 instead of 60',
}

describe('judgeEvidence', () => {
  it('confirms a candidate when the script re-ran the verifier test and it failed', () => {
    const verdict = judgeEvidence(
      candidate,
      claim({
        outcome: 'confirmed',
        evidence: { kind: 'failing-test', testFile: 'a.pr-review-c1.test.ts', testName: 'nets' },
      }),
      facts({ testStatus: 'failed' }),
    )
    expect(verdict.status).toBe('confirmed')
  })

  it('does not confirm when the claimed failing test passes or never ran', () => {
    for (const testStatus of ['passed', 'missing'] as const) {
      const verdict = judgeEvidence(
        candidate,
        claim({
          outcome: 'confirmed',
          evidence: { kind: 'failing-test', testFile: 'a.pr-review-c1.test.ts', testName: 'nets' },
        }),
        facts({ testStatus }),
      )
      expect(verdict.status).toBe('unverified')
      expect(verdict.note).toMatch(testStatus === 'passed' ? /passed/ : /did not run/)
    }
  })

  it('only counts a test the verifier wrote for this candidate', () => {
    const verdict = judgeEvidence(
      candidate,
      claim({
        outcome: 'refuted',
        evidence: { kind: 'passing-test', testFile: 'existing.test.ts', testName: 'sums' },
      }),
      facts({ testStatus: 'passed' }),
    )
    expect(verdict.status).toBe('unverified')
    expect(verdict.note).toMatch(/not one the verifier wrote/)
  })

  it('confirms with a concrete trace whose every step is a real file and line', () => {
    expect(
      judgeEvidence(candidate, claim({ outcome: 'confirmed', evidence: trace }), facts()).status,
    ).toBe('confirmed')
  })

  it('rejects a trace that cites a line past the end of the file, or a missing file', () => {
    for (const step of [
      { file: 'other.ts', line: 6, note: 'x' },
      { file: 'nope.ts', line: 1, note: 'x' },
    ]) {
      const verdict = judgeEvidence(
        candidate,
        claim({ outcome: 'confirmed', evidence: { ...trace, steps: [step] } }),
        facts(),
      )
      expect(verdict.status).toBe('unverified')
      expect(verdict.note).toContain(step.file)
    }
  })

  it('rejects a trace with no input or no wrong output', () => {
    const verdict = judgeEvidence(
      candidate,
      claim({ outcome: 'confirmed', evidence: { ...trace, output: ' ' } }),
      facts(),
    )
    expect(verdict.status).toBe('unverified')
  })

  it('refutes when the script re-ran the verifier test of the claimed input and it passed', () => {
    const verdict = judgeEvidence(
      candidate,
      claim({
        outcome: 'refuted',
        evidence: { kind: 'passing-test', testFile: 'a.pr-review-c1.test.ts', testName: 'nets' },
      }),
      facts({ testStatus: 'passed' }),
    )
    expect(verdict.status).toBe('refuted')
  })

  it('never drops a candidate without refutation evidence', () => {
    const verdict = judgeEvidence(candidate, claim({ outcome: 'refuted' }), facts())
    expect(verdict.status).toBe('unverified')
    expect(verdict.note).toMatch(/no refutation evidence/)
  })

  it('refutes a tier 2 or 3 candidate with a trace, but needs a passing test for tier 1', () => {
    expect(
      judgeEvidence(candidate, claim({ outcome: 'refuted', evidence: trace }), facts()).status,
    ).toBe('refuted')
    const tier1 = judgeEvidence(
      { ...candidate, tier: 1 },
      claim({ outcome: 'refuted', evidence: trace }),
      facts(),
    )
    expect(tier1.status).toBe('unverified')
    expect(tier1.note).toMatch(/tier 1/)
  })

  describe('known violations', () => {
    const repo = {
      ...candidate,
      tier: 1 as const,
      file: 'packages/backend/src/expense/repository/expenseRepository.ts',
    }
    const known = claim({
      outcome: 'refuted',
      evidence: { kind: 'known-violation', baselineId: 'tenant-isolation' },
    })

    it('drops a candidate that is a baseline entry the PR did not touch', () => {
      expect(judgeEvidence(repo, known, facts()).status).toBe('refuted')
    })

    it('still reports it when the PR added any of its lines: that widens the violation', () => {
      const verdict = judgeEvidence(repo, known, facts({ addedLines: () => [12] }))
      expect(verdict.status).toBe('unverified')
      expect(verdict.note).toMatch(/added by this PR/)
    })

    it('does not accept an unknown baseline entry or a file outside its paths', () => {
      expect(
        judgeEvidence(
          repo,
          claim({ outcome: 'refuted', evidence: { kind: 'known-violation', baselineId: 'nope' } }),
          facts(),
        ).status,
      ).toBe('unverified')
      expect(judgeEvidence(candidate, known, facts()).status).toBe('unverified')
    })
  })

  it('leaves an unsure candidate for the owner to look at', () => {
    const verdict = judgeEvidence(candidate, claim({ explanation: 'could not run it' }), facts())
    expect(verdict.status).toBe('unverified')
  })
})
