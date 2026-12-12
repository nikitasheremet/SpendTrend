import { tier1AreasOf, type Candidate, type FinderPlan } from './finders'
import type { KnownViolation, RiskMap } from './riskMap'
import type { TieredHunk } from './tiering'

/** What every model pass is told about the PR (PRD R2). */
export interface ReviewContext {
  title: string
  body: string
  baseSha: string
  headSha: string
  /** `git diff base head`, written by the review */
  diffFile: string
  /** the linked work item note in the vault */
  workItem: { id: string; file: string; text: string } | null
}

export const CANDIDATES_SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'path from the repo root' },
          line: { type: 'integer', description: 'first line in the head version' },
          endLine: { type: 'integer' },
          tier: {
            type: 'integer',
            enum: [1, 2, 3],
            description: 'only to raise the tier above what the hunk has',
          },
          summary: { type: 'string', description: 'the problem, in one or two sentences' },
          failureScenario: {
            type: 'string',
            description: 'concrete input or state, and the wrong result it leads to',
          },
          invariant: { type: 'string', description: 'the risk map invariant it breaks, if any' },
        },
        required: ['file', 'line', 'summary', 'failureScenario'],
      },
    },
  },
  required: ['candidates'],
}

export const VERIFICATION_SCHEMA = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['confirmed', 'refuted', 'unsure'] },
    evidence: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['failing-test', 'passing-test', 'trace', 'known-violation', 'none'],
        },
        testFile: { type: 'string', description: 'path from the repo root' },
        testName: { type: 'string', description: 'the full test name, describe blocks included' },
        input: {
          type: 'string',
          description:
            'an input or state that can occur with the code, data and config at the head as they are',
        },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string' },
              line: { type: 'integer' },
              note: { type: 'string' },
            },
            required: ['file', 'line', 'note'],
          },
        },
        output: { type: 'string' },
        baselineId: { type: 'string' },
      },
      required: ['kind'],
    },
    explanation: { type: 'string' },
    userImpact: { type: 'string', description: 'what breaks for the user, if confirmed' },
  },
  required: ['outcome', 'evidence', 'explanation'],
}

/**
 * A finder's prompt. Self-contained rather than built on `/code-review`: the built-in command reviews
 * the working tree or checks out a branch, and the scratch worktree is a clean detached head.
 * Finders over-report on purpose; a verifier decides what holds.
 */
export function finderPrompt(plan: FinderPlan, context: ReviewContext, riskMap: RiskMap): string {
  const focus =
    plan.kind === 'combined'
      ? [
          'You are the combined finder. Look at the whole PR on four axes:',
          '1. Spec: does the change do what the linked work item asks, and nothing it rules out?',
          '2. Correctness: logic errors, edge cases (empty, zero, negative, month and year boundaries, time zones), error paths, async races.',
          '3. Data: what is stored, sent or shown; shape changes between frontend, contracts and backend; old data still readable.',
          '4. Tests: do the tests check the new behaviour, or only run it? Missing tests for a risky branch are a candidate.',
          'Also check every tier 1 invariant below for the hunks in its area.',
        ]
      : [
          `You are the deep finder for the tier 1 area "${plan.area!.name}". Only these hunks are yours. Read each one and its callers closely, and check every invariant of the area against it:`,
          ...plan.area!.invariants.map((rule) => `- ${rule}`),
        ]
  return [
    `Review a SpendTrend pull request and list every possible problem as a candidate. You are a finder: report anything plausible, with a concrete failure scenario that can happen with the head as it is: a real user action, data the app already stores or accepts, config in the repo. Not "if someone later adds X". A separate verifier will try to refute each candidate, so do not filter for confidence. Do not report style unless it breaks a rule in AGENTS.md.`,
    '',
    ...focus,
    '',
    ...prContext(context),
    '',
    '## Hunks to review',
    'Tier 1 loses money, data or privacy, or breaks prod; tier 2 breaks a feature visibly; tier 3 is cosmetic.',
    ...plan.hunks.map(hunkLine),
    '',
    ...(plan.kind === 'combined' ? tier1Invariants(plan, riskMap) : []),
    ...knownViolations(plan),
    '## How to work',
    `- You are in a checkout of the head commit. The diff is in ${context.diffFile}; \`git diff ${short(context.baseSha)} ${short(context.headSha)} -- <file>\` and \`git log\` also work.`,
    '- Read the repo AGENTS.md and GLOSSARY.md, and the code around each hunk, including callers of anything the PR changed.',
    '- You cannot edit files or run the app or tests.',
    '- Line numbers are in the head version of the file.',
    '- Return the candidates as structured output. Return an empty list if you find nothing.',
  ].join('\n')
}

export function verifierPrompt(
  candidate: Candidate,
  context: ReviewContext,
  riskMap: RiskMap,
  runTestCommand: string,
): string {
  const baseline = riskMap.knownViolations.map(baselineLine)
  return [
    'You verify one candidate problem a finder reported in a SpendTrend pull request. Your job is to refute it. Assume it is wrong until evidence shows otherwise, and settle it with evidence, never with an argument alone.',
    '',
    '## The candidate',
    `- Where: ${candidate.file}:${candidate.line}${candidate.endLine !== candidate.line ? `-${candidate.endLine}` : ''} (tier ${candidate.tier})`,
    `- Claim: ${candidate.summary}`,
    `- Failure scenario: ${candidate.failureScenario}`,
    ...(candidate.invariant ? [`- Invariant: ${candidate.invariant}`] : []),
    '',
    ...prContext(context),
    '',
    '## Evidence, strongest first',
    `1. A test. Write it in a new file whose name ends in \`.pr-review-${candidate.id}.test.ts\`, next to the code, in the package's usual style (frontend: vitest + @testing-library/vue; backend: vitest). Test the exact input of the failure scenario and assert the correct behaviour from the work item and invariants, not what the code does. Run it with:`,
    `   \`${runTestCommand} <test file> "<full test name>"\``,
    '   - It fails on the head: `confirmed`, kind `failing-test`.',
    '   - It passes: `refuted`, kind `passing-test`.',
    '   The review re-runs the named test itself, so name exactly one test.',
    '2. A concrete trace (kind `trace`): the input, each step as file and line in the head with what happens there, and the output. Confirms with the wrong output, or refutes with the right one. A tier 1 candidate can only be refuted by a passing test.',
    'Only inputs that can occur with the head as it is count: a real user action, data the app already stores or accepts, config in the repo. A failure that needs a change nobody has made yet (a token, file, caller or refactor that does not exist) is not a finding: refute it with a trace of what the head actually does, or answer `unsure`. The same goes for a test that is thin but checks nothing wrong.',
    '3. A known violation (kind `known-violation`, `baselineId`): the candidate is existing code already listed below and the PR adds no line of it. If the PR adds or widens such code, it is not known: report it.',
    'If you have none of these, answer `unsure` and say what you could not check.',
    '',
    '## Known violations (baseline)',
    ...(baseline.length > 0 ? baseline : ['None.']),
    '',
    '## Rules',
    '- Never edit an existing file. Only create test files named as above. The review removes them afterwards and attaches failing ones to the report as a patch.',
    '- Read AGENTS.md for the test style. Do not start the app.',
    '- `userImpact`: what breaks for the user, in one sentence, if confirmed.',
    '- Return your answer as structured output.',
  ].join('\n')
}

function prContext(context: ReviewContext): string[] {
  return [
    '## The PR',
    `Title: ${context.title}`,
    ...(context.body.trim() ? ['Body:', context.body.trim()] : []),
    `Head ${context.headSha}, base ${context.baseSha}.`,
    '',
    '## Linked work item',
    ...(context.workItem
      ? [
          `${context.workItem.id}, from ${context.workItem.file}. Read the notes it links under Context in the same vault when they bear on the change.`,
          '',
          context.workItem.text.trim(),
        ]
      : ['None found. Judge the change by its title, body and the code.']),
  ]
}

function tier1Invariants(plan: FinderPlan, riskMap: RiskMap): string[] {
  const areas = new Set(plan.hunks.flatMap((h) => tier1AreasOf(h, riskMap)))
  const lines = riskMap.areas
    .filter((area) => area.tier === 1 && areas.has(area.id))
    .flatMap((area) => [`${area.name}:`, ...area.invariants.map((rule) => `- ${rule}`)])
  return lines.length > 0 ? ['## Tier 1 invariants', ...lines, ''] : []
}

function knownViolations(plan: FinderPlan): string[] {
  if (plan.knownViolations.length === 0) return []
  return [
    '## Known violations (baseline)',
    'Existing code already breaks these. Do not report them again, unless the PR adds code that breaks the same invariant or makes the violation wider: report that.',
    ...plan.knownViolations.map(baselineLine),
    '',
  ]
}

function baselineLine(v: KnownViolation): string {
  return `- \`${v.id}\` (${v.paths.join(', ')}): ${v.invariant} ${v.detail}`
}

function hunkLine(hunk: TieredHunk): string {
  const where =
    hunk.newStart === hunk.newEnd ? `${hunk.newStart}` : `${hunk.newStart}-${hunk.newEnd}`
  const why = [
    ...(hunk.pathTier === hunk.tier ? hunk.areas : []),
    ...hunk.triggers.map((t) => `trigger ${t}`),
  ]
  return `- tier ${hunk.tier} ${hunk.file}:${where}${hunk.status !== 'modified' ? ` (${hunk.status})` : ''}${why.length ? ` [${why.join(', ')}]` : ''}`
}

function short(sha: string): string {
  return sha.slice(0, 12)
}
