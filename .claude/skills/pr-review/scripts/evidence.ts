import type { Candidate } from './finders'
import { matchesAny, type RiskMap } from './riskMap'

/** What a verifier returns about one candidate (its structured output). */
export interface VerifierClaim {
  outcome: 'confirmed' | 'refuted' | 'unsure'
  evidence: Evidence
  explanation: string
  /** what breaks for the user, for a confirmed finding */
  userImpact?: string
}

export interface Evidence {
  kind: 'failing-test' | 'passing-test' | 'trace' | 'known-violation' | 'none'
  testFile?: string
  testName?: string
  /** trace: the concrete input or state */
  input?: string
  /** trace: the path through the code, every step a real file and line in the head */
  steps?: { file: string; line: number; note: string }[]
  /** trace: the output it ends in (wrong for a finding, right for a refutation) */
  output?: string
  baselineId?: string
}

/** Facts the script established itself, so no evidence rests on the model's word. */
export interface EvidenceFacts {
  riskMap: RiskMap
  /** the script's own re-run of `evidence.testFile` / `testName` on the head */
  testStatus?: 'passed' | 'failed' | 'missing'
  /** lines in the head version of a file, undefined when it doesn't exist */
  lineCount: (file: string) => number | undefined
  /** lines of a file the PR added */
  addedLines: (file: string) => number[]
}

export interface Judgement {
  status: 'confirmed' | 'refuted' | 'unverified'
  /** why a confirmed or refuted claim did not hold up, or what the verifier was unsure about */
  note?: string
}

/**
 * Decide, by script, whether a verifier's claim holds (PRD R5.3, ADR-0005). A finding needs a failing
 * test the script re-ran, or a concrete trace through real lines. Dropping a candidate needs evidence
 * too: a passing test, a trace (not for tier 1), or a baseline entry the PR did not widen. Anything
 * else goes to "For you to look at".
 */
export function judgeEvidence(
  candidate: Candidate,
  claim: VerifierClaim,
  facts: EvidenceFacts,
): Judgement {
  if (claim.outcome === 'unsure') return unverified(`verifier unsure: ${claim.explanation}`)
  const problem =
    claim.outcome === 'confirmed'
      ? findingProblem(candidate, claim.evidence, facts)
      : refutationProblem(candidate, claim.evidence, facts)
  return problem ? unverified(problem) : { status: claim.outcome }
}

function findingProblem(
  candidate: Candidate,
  evidence: Evidence,
  facts: EvidenceFacts,
): string | undefined {
  if (evidence.kind === 'failing-test') return testProblem(candidate, evidence, facts, 'failed')
  if (evidence.kind === 'trace') return traceProblem(evidence, facts)
  return 'the verifier confirmed it with no failing test or trace'
}

function refutationProblem(
  candidate: Candidate,
  evidence: Evidence,
  facts: EvidenceFacts,
): string | undefined {
  if (evidence.kind === 'passing-test') return testProblem(candidate, evidence, facts, 'passed')
  if (evidence.kind === 'trace') {
    if (candidate.tier === 1)
      return 'a tier 1 candidate needs a passing test to be refuted, not a trace'
    return traceProblem(evidence, facts)
  }
  if (evidence.kind === 'known-violation') return baselineProblem(candidate, evidence, facts)
  return 'the verifier dropped it with no refutation evidence'
}

/** Only the verifier's own test counts: an existing test that passes says nothing about the claimed input. */
function testProblem(
  candidate: Candidate,
  evidence: Evidence,
  facts: EvidenceFacts,
  expected: 'passed' | 'failed',
): string | undefined {
  const name = `\`${evidence.testName ?? '?'}\` in ${evidence.testFile ?? '?'}`
  if (!evidence.testFile || !evidence.testName) return 'the verifier named no test file and test'
  if (!evidence.testFile.includes(`.pr-review-${candidate.id}.`))
    return `its test ${evidence.testFile} is not one the verifier wrote for this candidate`
  if (facts.testStatus === expected) return undefined
  if (facts.testStatus === undefined || facts.testStatus === 'missing')
    return `its test ${name} did not run when the script re-ran it`
  return `its test ${name} ${facts.testStatus} when the script re-ran it, but should have ${expected}`
}

function traceProblem(evidence: Evidence, facts: EvidenceFacts): string | undefined {
  if (!evidence.input?.trim() || !evidence.output?.trim())
    return 'its trace has no concrete input or output'
  const steps = evidence.steps ?? []
  if (steps.length === 0) return 'its trace cites no lines'
  for (const step of steps) {
    const lines = facts.lineCount(step.file)
    if (lines === undefined) return `its trace cites ${step.file}, which is not in the head`
    if (!Number.isInteger(step.line) || step.line < 1 || step.line > lines)
      return `its trace cites ${step.file}:${step.line}, past the end of the file (${lines} lines)`
  }
  return undefined
}

function baselineProblem(
  candidate: Candidate,
  evidence: Evidence,
  facts: EvidenceFacts,
): string | undefined {
  const entry = facts.riskMap.knownViolations.find((v) => v.id === evidence.baselineId)
  if (!entry) return `the known violation \`${evidence.baselineId ?? '?'}\` is not in the baseline`
  if (!matchesAny(candidate.file, entry.paths))
    return `${candidate.file} is outside the paths of known violation \`${entry.id}\``
  const added = facts.addedLines(candidate.file)
  for (let line = candidate.line; line <= candidate.endLine; line++) {
    if (added.includes(line))
      return `line ${line} was added by this PR, so it widens known violation \`${entry.id}\``
  }
  return undefined
}

function unverified(note: string): Judgement {
  return { status: 'unverified', note }
}
