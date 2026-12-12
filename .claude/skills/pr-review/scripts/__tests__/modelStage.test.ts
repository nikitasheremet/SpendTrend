import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { planFinders } from '../finders'
import {
  runModelStage,
  type ClaudeCall,
  type ClaudeOutcome,
  type ModelStageDeps,
} from '../modelStage'
import { loadRiskMap } from '../riskMap'
import type { TieredHunk } from '../tiering'

const riskMap = loadRiskMap()
const FILE = 'packages/frontend/src/helpers/dataSummaryCalculations/total.ts'
let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'model-stage-'))
  mkdirSync(path.join(root, path.dirname(FILE)), { recursive: true })
  writeFileSync(
    path.join(root, FILE),
    Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n'),
  )
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'head')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const moneyHunk: TieredHunk = {
  file: FILE,
  status: 'modified',
  newStart: 8,
  newEnd: 12,
  oldStart: 8,
  addedLines: [10],
  added: ['line 10'],
  removed: [],
  removedCount: 0,
  tier: 1,
  pathTier: 1,
  areas: ['money'],
  triggers: [],
}

function candidateOutput(line: number, extra: object = {}) {
  return {
    candidates: [
      {
        file: FILE,
        line,
        summary: `bug at ${line}`,
        failureScenario: 'amount 100, paid back 40 shows 100',
        ...extra,
      },
    ],
  }
}

function stage(
  claude: (call: ClaudeCall) => ClaudeOutcome | Promise<ClaudeOutcome>,
  overrides: Partial<ModelStageDeps> = {},
  deadline = Number.MAX_SAFE_INTEGER,
) {
  const calls: ClaudeCall[] = []
  const deps: ModelStageDeps = {
    claude: async (call) => {
      calls.push(call)
      return claude(call)
    },
    runTest: () => 'missing',
    now: () => 0,
    ...overrides,
  }
  const run = runModelStage(
    {
      plans: planFinders([moneyHunk], riskMap),
      hunks: [moneyHunk],
      riskMap,
      root,
      runDir: root,
      context: {
        title: 'Net amounts',
        body: '',
        baseSha: 'b'.repeat(40),
        headSha: 'a'.repeat(40),
        diffFile: path.join(root, 'diff.patch'),
        workItem: null,
      },
      deadline,
    },
    deps,
  )
  return { run, calls }
}

describe('runModelStage', () => {
  it('runs every finder, then a fresh verifier per candidate, and confirms a failing test the script re-ran', async () => {
    const testFile = `${path.dirname(FILE)}/total.pr-review-c1.test.ts`
    const { run, calls } = stage(
      (call) => {
        if (call.role === 'finder')
          return {
            ok: true,
            output: call.id === 'combined' ? candidateOutput(10) : { candidates: [] },
          }
        writeFileSync(path.join(root, testFile), "it('nets', () => expect(1).toBe(2))\n")
        return {
          ok: true,
          output: {
            outcome: 'confirmed',
            evidence: { kind: 'failing-test', testFile, testName: 'nets' },
            explanation: 'fails',
            userImpact: 'totals too high',
          },
        }
      },
      { runTest: (file, name) => (file === testFile && name === 'nets' ? 'failed' : 'missing') },
    )
    const result = await run

    expect(calls.map((c) => `${c.role}:${c.id}`)).toEqual([
      'finder:combined',
      'finder:deep-money',
      'verifier:c1',
    ])
    expect(calls[2].prompt).toContain('bug at 10')
    expect(result.verifications).toHaveLength(1)
    expect(result.verifications[0]).toMatchObject({ status: 'confirmed' })
    expect(result.verifications[0].candidate).toMatchObject({ id: 'c1', tier: 1, line: 10 })
    expect(result.verifications[0].patch).toContain("+it('nets'")
    expect(existsSync(path.join(root, testFile))).toBe(false)
    expect(result.finders.map((f) => f.status)).toEqual(['ok', 'ok'])
  })

  it('keeps going when a finder fails, and reports it', async () => {
    const { run } = stage((call) =>
      call.role === 'finder'
        ? call.id === 'combined'
          ? { ok: false, error: 'exit code 1' }
          : { ok: true, output: candidateOutput(9) }
        : { ok: true, output: { outcome: 'unsure', evidence: { kind: 'none' }, explanation: '?' } },
    )
    const result = await run
    expect(result.finders).toMatchObject([
      { id: 'combined', status: 'failed', reason: 'exit code 1' },
      { id: 'deep-money', status: 'ok', candidates: 1 },
    ])
    expect(result.verifications[0].status).toBe('unverified')
  })

  it('takes the hunk tier for a candidate, lets the finder raise it but never lower it', async () => {
    const outside = { file: FILE, line: 18, summary: 'x', failureScenario: 'y' }
    const { run } = stage((call) =>
      call.role === 'finder'
        ? call.id === 'combined'
          ? {
              ok: true,
              output: {
                candidates: [
                  { ...outside, tier: 3 },
                  { ...outside, line: 9, tier: 3 },
                ],
              },
            }
          : { ok: true, output: { candidates: [] } }
        : { ok: true, output: { outcome: 'unsure', evidence: { kind: 'none' }, explanation: '?' } },
    )
    const tiers = (await run).verifications.map((v) => [v.candidate.line, v.candidate.tier])
    // line 18 is outside the hunk: the file's path tier (1) still applies
    expect(tiers).toEqual([
      [18, 1],
      [9, 1],
    ])
  })

  it('drops candidates that name no file or line, and duplicates from two finders', async () => {
    const { run } = stage((call) =>
      call.role === 'finder'
        ? {
            ok: true,
            output: {
              candidates: [...candidateOutput(10).candidates, { file: FILE, summary: 'no line' }],
            },
          }
        : { ok: true, output: { outcome: 'unsure', evidence: { kind: 'none' }, explanation: '?' } },
    )
    expect((await run).verifications.map((v) => v.candidate.finder)).toEqual(['combined'])
  })

  it('verifies different claims two finders made about the same lines', async () => {
    const { run } = stage((call) =>
      call.role === 'finder'
        ? { ok: true, output: candidateOutput(10, { summary: `claim from ${call.id}` }) }
        : { ok: true, output: { outcome: 'unsure', evidence: { kind: 'none' }, explanation: '?' } },
    )
    expect((await run).verifications.map((v) => v.candidate.finder)).toEqual([
      'combined',
      'deep-money',
    ])
  })

  it('leaves candidates unverified when the time ceiling is near, and says the review stopped', async () => {
    let now = 0
    const { run, calls } = stage(
      (call) => {
        now = 29 * 60_000
        return call.role === 'finder'
          ? { ok: true, output: candidateOutput(10) }
          : { ok: false, error: 'x' }
      },
      { now: () => now },
      30 * 60_000,
    )
    const result = await run
    expect(calls.every((c) => c.role === 'finder')).toBe(true)
    expect(result.stopped).toBe(true)
    expect(result.verifications[0]).toMatchObject({ status: 'unverified' })
    expect(result.verifications[0].note).toMatch(/time ceiling/)
  })

  it('restores tracked files a verifier changed and reports them', async () => {
    const { run } = stage((call) => {
      if (call.role === 'finder') return { ok: true, output: candidateOutput(10) }
      writeFileSync(path.join(root, FILE), 'mutated')
      return {
        ok: true,
        output: { outcome: 'unsure', evidence: { kind: 'none' }, explanation: '?' },
      }
    })
    const result = await run
    expect(result.treeRestored).toEqual([FILE])
    expect(readFileSync(path.join(root, FILE), 'utf8')).toContain('line 20')
  })
})
