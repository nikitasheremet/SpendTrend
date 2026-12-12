/**
 * The model stage (PRD R5, phase P1): finders report candidates, a fresh verifier per candidate tries
 * to refute it, and the script judges the evidence (evidence.ts). Runs in the scratch worktree after
 * the deterministic stage, and leaves the tree as it found it.
 */
import { spawn } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { itemKey } from './acks'
import { judgeEvidence, type VerifierClaim } from './evidence'
import type { Candidate, FinderPlan } from './finders'
import { git, run } from './git'
import {
  CANDIDATES_SCHEMA,
  finderPrompt,
  verifierPrompt,
  VERIFICATION_SCHEMA,
  type ReviewContext,
} from './prompts'
import { tierForPath, type RiskMap, type Tier } from './riskMap'
import type { TestStatus } from './runTest'
import type { TieredHunk } from './tiering'

export interface ClaudeCall {
  role: 'finder' | 'verifier'
  /** the finder plan id, or the candidate id */
  id: string
  prompt: string
  schema: object
  allowedTools: string[]
  addDirs: string[]
  cwd: string
  timeoutMs: number
}

export type ClaudeOutcome =
  | { ok: true; output: unknown; costUsd?: number; tokens?: number; turns?: number }
  | { ok: false; error: string; costUsd?: number; tokens?: number }

export interface ModelStageDeps {
  claude: (call: ClaudeCall) => Promise<ClaudeOutcome>
  /** re-run one named test in the scratch worktree */
  runTest: (file: string, testName: string, timeoutMs: number) => TestStatus
  now: () => number
}

export interface ModelStageInput {
  plans: FinderPlan[]
  hunks: TieredHunk[]
  riskMap: RiskMap
  /** the scratch worktree at the head SHA */
  root: string
  /** the review's output folder, readable by the model passes */
  runDir: string
  context: ReviewContext
  deadline: number
}

export interface FinderRun {
  id: string
  /** the tier 1 area of a deep finder */
  area?: string
  status: 'ok' | 'failed' | 'not-run'
  reason?: string
  candidates: number
  costUsd?: number
  /** input, output and cache tokens */
  tokens?: number
}

export interface Verification {
  candidate: Candidate
  status: 'confirmed' | 'refuted' | 'unverified'
  /** why the claim did not hold, or what stopped verification */
  note?: string
  claim?: VerifierClaim
  /** the verifier's test files as a patch the author can apply, for confirmed findings */
  patch?: string
  costUsd?: number
  /** input, output and cache tokens */
  tokens?: number
}

export interface ModelStageResult {
  finders: FinderRun[]
  verifications: Verification[]
  /** true when the time ceiling stopped a finder or a verification */
  stopped: boolean
  /** tracked files a verifier changed, restored afterwards */
  treeRestored: string[]
}

interface VerifierRun {
  claim?: VerifierClaim
  note?: string
  costUsd?: number
  tokens?: number
}

const TIME_CEILING_REASON = 'time ceiling'
/** A verifier is not started with less time left than this. */
export const MIN_VERIFY_MS = 3 * 60_000
const VERIFIER_CONCURRENCY = 4
const RUN_TEST_SCRIPT = path.join(import.meta.dirname, 'runTest.ts')
const READ_TOOLS = [
  'Read',
  'Grep',
  'Glob',
  'Bash(git diff:*)',
  'Bash(git show:*)',
  'Bash(git log:*)',
  'Bash(git blame:*)',
]

export async function runModelStage(
  input: ModelStageInput,
  deps: ModelStageDeps,
): Promise<ModelStageResult> {
  const addDirs = [
    input.runDir,
    ...(input.context.workItem ? [vaultOf(input.context.workItem.file)] : []),
  ]
  const finderResults = await Promise.all(
    input.plans.map((plan) => runFinder(plan, input, deps, addDirs)),
  )
  const candidates = numberCandidates(finderResults.flatMap((r) => r.candidates))
  const runTestCommand = `npx tsx ${RUN_TEST_SCRIPT}`
  let stopped = finderResults.some((r) => r.run.reason === TIME_CEILING_REASON)

  const claims = await mapLimited(
    candidates,
    VERIFIER_CONCURRENCY,
    async (candidate): Promise<VerifierRun> => {
      const remaining = input.deadline - deps.now()
      if (remaining < MIN_VERIFY_MS) {
        stopped = true
        return { note: `not verified: ${TIME_CEILING_REASON}` }
      }
      const outcome = await deps.claude({
        role: 'verifier',
        id: candidate.id,
        prompt: verifierPrompt(candidate, input.context, input.riskMap, runTestCommand),
        schema: VERIFICATION_SCHEMA,
        allowedTools: [
          ...READ_TOOLS,
          `Bash(${runTestCommand}:*)`,
          `Write(**/*.pr-review-${candidate.id}.test.ts)`,
          `Edit(**/*.pr-review-${candidate.id}.test.ts)`,
        ],
        addDirs,
        cwd: input.root,
        timeoutMs: remaining,
      })
      if (!outcome.ok)
        return {
          note: `verifier failed: ${outcome.error}`,
          costUsd: outcome.costUsd,
          tokens: outcome.tokens,
        }
      const claim = asClaim(outcome.output)
      if (!claim)
        return {
          note: 'verifier returned no usable answer',
          costUsd: outcome.costUsd,
          tokens: outcome.tokens,
        }
      return { claim, costUsd: outcome.costUsd, tokens: outcome.tokens }
    },
  )

  const verifications = candidates.map((candidate, i): Verification => {
    const { claim, note, costUsd, tokens } = claims[i]
    if (!claim) return { candidate, status: 'unverified', note, costUsd, tokens }
    const { evidence } = claim
    const remaining = input.deadline - deps.now()
    if (evidence.testFile && evidence.testName && remaining <= 0) stopped = true
    const testStatus =
      evidence.testFile && evidence.testName && remaining > 0
        ? deps.runTest(evidence.testFile, evidence.testName, remaining)
        : undefined
    const judgement = judgeEvidence(candidate, claim, {
      riskMap: input.riskMap,
      testStatus,
      lineCount: (file) => lineCount(input.root, file),
      addedLines: (file) => input.hunks.filter((h) => h.file === file).flatMap((h) => h.addedLines),
    })
    return { candidate, ...judgement, claim, costUsd, tokens }
  })

  const treeRestored = cleanTree(input.root, verifications)
  return {
    finders: finderResults.map((r) => r.run),
    verifications,
    stopped,
    treeRestored,
  }
}

async function runFinder(
  plan: FinderPlan,
  input: ModelStageInput,
  deps: ModelStageDeps,
  addDirs: string[],
): Promise<{ run: FinderRun; candidates: Omit<Candidate, 'id'>[] }> {
  const remaining = input.deadline - deps.now()
  if (remaining <= 0)
    return {
      run: {
        id: plan.id,
        area: plan.area?.id,
        status: 'not-run',
        reason: TIME_CEILING_REASON,
        candidates: 0,
      },
      candidates: [],
    }
  const outcome = await deps.claude({
    role: 'finder',
    id: plan.id,
    prompt: finderPrompt(plan, input.context, input.riskMap),
    schema: CANDIDATES_SCHEMA,
    allowedTools: READ_TOOLS,
    addDirs,
    cwd: input.root,
    timeoutMs: remaining,
  })
  if (!outcome.ok) {
    return {
      run: {
        id: plan.id,
        area: plan.area?.id,
        status: 'failed',
        reason: outcome.error,
        candidates: 0,
        costUsd: outcome.costUsd,
        tokens: outcome.tokens,
      },
      candidates: [],
    }
  }
  const candidates = parseCandidates(outcome.output, plan.id, input)
  return {
    run: {
      id: plan.id,
      area: plan.area?.id,
      status: 'ok',
      candidates: candidates.length,
      costUsd: outcome.costUsd,
      tokens: outcome.tokens,
    },
    candidates,
  }
}

/**
 * Keep candidates that name a file and line. The tier is the highest of the hunks at those lines,
 * else of the file's hunks, else of its path; a finder may raise it, never lower it.
 */
function parseCandidates(
  output: unknown,
  finder: string,
  input: ModelStageInput,
): Omit<Candidate, 'id'>[] {
  const list = (output as { candidates?: unknown } | null)?.candidates
  if (!Array.isArray(list)) return []
  return list.flatMap((raw): Omit<Candidate, 'id'>[] => {
    const item = raw as Record<string, unknown>
    if (typeof item.file !== 'string' || !Number.isInteger(item.line) || (item.line as number) < 1)
      return []
    if (typeof item.summary !== 'string') return []
    const file = item.file.replace(/^\.\//, '')
    const line = item.line as number
    const endLine =
      Number.isInteger(item.endLine) && (item.endLine as number) >= line
        ? (item.endLine as number)
        : line
    const base = tierAt(file, line, endLine, input)
    const proposed = [1, 2, 3].includes(item.tier as number) ? (item.tier as Tier) : base
    return [
      {
        finder,
        file,
        line,
        endLine,
        tier: Math.min(base, proposed) as Tier,
        summary: item.summary,
        failureScenario: typeof item.failureScenario === 'string' ? item.failureScenario : '',
        contentKey: contentKey(input.root, file, line, endLine),
        ...(typeof item.invariant === 'string' && item.invariant
          ? { invariant: item.invariant }
          : {}),
      },
    ]
  })
}

function tierAt(file: string, line: number, endLine: number, input: ModelStageInput): Tier {
  const fileHunks = input.hunks.filter((h) => h.file === file)
  const overlapping = fileHunks.filter((h) => h.newStart <= endLine && line <= h.newEnd)
  const tiers = [
    ...(overlapping.length > 0 ? overlapping : fileHunks).map((h) => h.tier),
    tierForPath(file, input.riskMap).tier,
  ]
  return Math.min(...tiers) as Tier
}

/** Number candidates c1, c2, … and drop exact repeats (same file, lines and claim) from a later finder. */
function numberCandidates(list: Omit<Candidate, 'id'>[]): Candidate[] {
  const seen = new Set<string>()
  const out: Candidate[] = []
  for (const candidate of list) {
    const key = `${candidate.file}:${candidate.line}-${candidate.endLine}:${candidate.summary.trim()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: `c${out.length + 1}`, ...candidate })
  }
  return out
}

function asClaim(output: unknown): VerifierClaim | undefined {
  const claim = output as Partial<VerifierClaim> | null
  if (!claim || !['confirmed', 'refuted', 'unsure'].includes(claim.outcome as string))
    return undefined
  return {
    outcome: claim.outcome!,
    evidence:
      claim.evidence && typeof claim.evidence === 'object' ? claim.evidence : { kind: 'none' },
    explanation: typeof claim.explanation === 'string' ? claim.explanation : '',
    ...(typeof claim.userImpact === 'string' ? { userImpact: claim.userImpact } : {}),
  }
}

/**
 * Attach each confirmed finding's test files as a patch, then remove every file the verifiers wrote
 * and restore any tracked file one changed, so the scratch tree ends as it started.
 */
function cleanTree(root: string, verifications: Verification[]): string[] {
  const untracked = nulList(git(['ls-files', '--others', '--exclude-standard', '-z'], root))
  const modified = nulList(git(['diff', 'HEAD', '--name-only', '-z'], root))
  for (const verification of verifications) {
    if (verification.status !== 'confirmed') continue
    const own = untracked.filter((file) =>
      file.includes(`.pr-review-${verification.candidate.id}.`),
    )
    if (own.length > 0) verification.patch = own.map((file) => newFilePatch(root, file)).join('')
  }
  for (const file of untracked) rmSync(path.join(root, file), { force: true })
  if (modified.length > 0) git(['checkout', 'HEAD', '--', ...modified], root)
  return modified
}

function nulList(output: string): string[] {
  return output.split('\0').filter(Boolean)
}

function newFilePatch(root: string, file: string): string {
  try {
    return run('git', ['diff', '--no-index', '--no-color', '/dev/null', file], root)
  } catch (error) {
    // `git diff --no-index` exits 1 when the files differ, which they always do here
    return String((error as { stdout?: string }).stdout ?? '')
  }
}

function contentKey(root: string, file: string, line: number, endLine: number): string {
  try {
    const lines = readFileSync(path.join(root, file), 'utf8')
      .split('\n')
      .slice(line - 1, endLine)
    return itemKey(...lines.map((l) => l.trim()))
  } catch {
    return itemKey(String(line), String(endLine))
  }
}

function lineCount(root: string, file: string): number | undefined {
  try {
    const text = readFileSync(path.join(root, file), 'utf8')
    return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length
  } catch {
    return undefined
  }
}

/** The vault folder holding a work item note: everything above `work/`. */
function vaultOf(workItemFile: string): string {
  const index = workItemFile.lastIndexOf(`${path.sep}work${path.sep}`)
  return index >= 0 ? workItemFile.slice(0, index) : path.dirname(workItemFile)
}

async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * The real model call: a headless `claude -p` with a JSON schema for its answer, only the tools the
 * pass needs, and the reviewer's env so the trigger hook never fires inside it.
 * PR_REVIEW_CLAUDE_BIN swaps the binary for a dry run.
 */
export function claudeCli(call: ClaudeCall): Promise<ClaudeOutcome> {
  return new Promise((resolve) => {
    const args = [
      '-p',
      call.prompt,
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(call.schema),
      '--permission-mode',
      'dontAsk',
      ...(call.addDirs.length > 0 ? ['--add-dir', ...call.addDirs] : []),
      '--allowedTools',
      ...call.allowedTools,
    ]
    const child = spawn(process.env.PR_REVIEW_CLAUDE_BIN ?? 'claude', args, {
      cwd: call.cwd,
      env: { ...process.env, PR_REVIEW_RUNNING: '1', PR_REVIEW_ROLE: `${call.role}:${call.id}` },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)))
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // already gone
      }
    }, call.timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, error: String(error) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) return resolve({ ok: false, error: TIME_CEILING_REASON })
      resolve(parseClaudeJson(stdout, code, stderr))
    })
  })
}

export function parseClaudeJson(stdout: string, code: number | null, stderr = ''): ClaudeOutcome {
  let json: {
    is_error?: boolean
    result?: string
    structured_output?: unknown
    total_cost_usd?: number
    usage?: Record<string, unknown>
    num_turns?: number
  }
  try {
    json = JSON.parse(stdout)
  } catch {
    return { ok: false, error: `exit code ${code}: ${(stderr || stdout).trim().slice(-300)}` }
  }
  const costUsd = json.total_cost_usd
  const tokens = Object.entries(json.usage ?? {})
    .filter(([name, value]) => name.endsWith('_tokens') && typeof value === 'number')
    .reduce((sum, [, value]) => sum + (value as number), 0)
  if (json.is_error)
    return { ok: false, error: (json.result ?? 'error').slice(0, 300), costUsd, tokens }
  let output = json.structured_output
  if (output === undefined) {
    try {
      output = JSON.parse(json.result ?? '')
    } catch {
      return { ok: false, error: 'no structured output', costUsd, tokens }
    }
  }
  return { ok: true, output, costUsd, tokens, turns: json.num_turns }
}
