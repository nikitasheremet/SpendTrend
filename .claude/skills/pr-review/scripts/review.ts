/**
 * The PR review (PRD R4, R5), phase P1.
 *
 *   npx tsx .claude/skills/pr-review/scripts/review.ts <PR number | branch> [--post] [--no-model] [--keep-worktree]
 *
 * Checks out the head SHA in a scratch worktree, tiers every hunk, finds one-hop callers, runs the
 * checks the change needs and collects changed-line coverage (the deterministic stage). Then finders
 * and a verifier per candidate run as headless Claude processes, and the script judges their evidence
 * (the model stage; --no-model skips it). Writes the report to .claude/reviews/<id>-<head SHA>.md in
 * the main checkout. --post also posts it as the PR comment. Exits 0 whenever a report was written.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { ackedKeys, type Posting } from './acks'
import { findOneHopCallers } from './callers'
import { isPostgresUp, nodePrefix, runChecks, selectChecks, type CheckResult } from './checks'
import { changedLineCoverage, type ChangedLines, type FileCoverage } from './coverage'
import { git, mainCheckout, reportPath, reviewsDir, run } from './git'
import { readPullRequest, type PullRequest } from './github'
import { reviewStartedAt, TIME_CEILING, TIME_LIMIT_MS } from './limits'
import { planFinders } from './finders'
import { claudeCli, runModelStage, type ModelStageResult } from './modelStage'
import { postReport, readComments } from './postComment'
import { lookAtItems, renderReport, verdictFor, type ReviewResult } from './report'
import { acquireRunLock } from './reviewState'
import { isTestFile, loadRiskMap, RISK_MAP_PATH, unmatchedPaths } from './riskMap'
import { runTestFile } from './runTest'
import { countSize, type FileLineCounts } from './size'
import { tierHunks } from './tiering'

main().catch((error) => {
  console.error(`pr-review failed: ${error instanceof Error ? error.stack : error}`)
  process.exit(1)
})

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const targetArg = args.find((arg) => !arg.startsWith('--'))
  if (!targetArg)
    throw new Error('usage: review.ts <PR number | branch> [--post] [--no-model] [--keep-worktree]')
  const started = reviewStartedAt()
  const deadline = started + TIME_LIMIT_MS
  const cwd = process.cwd()
  const outDir = reviewsDir(cwd)
  mkdirSync(outDir, { recursive: true })

  const target = resolveTarget(targetArg, cwd)
  const id = target.pr ? String(target.pr) : target.branch.replace(/[^\w.-]+/g, '-')
  const release = acquireRunLock(outDir, id, target.headSha)
  if (!release) {
    console.log(
      `A review of ${id} at ${target.headSha.slice(0, 7)} is already running. Its report will be at ${reportPath(cwd, id, target.headSha)}.`,
    )
    return
  }
  const runDir = path.join(outDir, 'runs', `${id}-${target.headSha}`)
  const scratch = path.join(outDir, 'worktrees', `${id}-${target.headSha.slice(0, 12)}`)
  try {
    rmSync(runDir, { recursive: true, force: true })
    mkdirSync(runDir, { recursive: true })
    addScratchWorktree(cwd, scratch, target.headSha)
    const acks = target.pr ? readAcks(cwd, outDir, target.pr) : { keys: [], warning: undefined }
    const result = await reviewInScratch(target, scratch, runDir, {
      started,
      deadline,
      model: !args.includes('--no-model'),
    })
    result.ackedKeys = acks.keys
    if (acks.warning) result.warnings.push(acks.warning)
    const report = renderReport(result)
    const file = reportPath(cwd, id, target.headSha)
    writeFileSync(file, report)
    recordMetrics(outDir, id, result)
    if (args.includes('--post') && target.pr) {
      const posting: Posting = {
        postedAt: postReport(cwd, target.pr, file),
        items: lookAtItems(result).map(({ n, key }) => ({ n, key })),
      }
      // one file per posting, so an ack is matched to the numbering that was up when it was written
      writeFileSync(
        file.replace(/\.md$/, `-${Date.parse(posting.postedAt)}.items.json`),
        JSON.stringify(posting, null, 2),
      )
    }
    console.log(`Report: ${file}\n`)
    console.log(report)
  } finally {
    if (!args.includes('--keep-worktree')) removeScratchWorktree(cwd, scratch)
    release()
  }
}

async function reviewInScratch(
  target: Target,
  scratch: string,
  runDir: string,
  time: { started: number; deadline: number; model: boolean },
): Promise<ReviewResult> {
  const diff = git(
    [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--find-renames',
      '-U3',
      target.baseSha,
      target.headSha,
    ],
    scratch,
  )
  const numstat = git(
    ['diff', '--numstat', '--find-renames', target.baseSha, target.headSha],
    scratch,
  )
  // the head's own risk map, since a PR may change it along with the code it describes
  const riskMapFile = path.join(scratch, '.claude', 'skills', 'pr-review', 'risk-map.json')
  const riskMap = loadRiskMap(existsSync(riskMapFile) ? riskMapFile : RISK_MAP_PATH)
  const hunks = tierHunks(diff, riskMap)
  const trackedFiles = git(['ls-files'], scratch).split('\n').filter(Boolean)
  const callers = findOneHopCallers(hunks, {
    files: trackedFiles,
    read: (file) => readOrUndefined(path.join(scratch, file)),
  })
  const checks = selectChecks([...new Set(hunks.map((h) => h.file))], {
    postgresUp: await isPostgresUp(),
    coverage: {
      frontend: hasCoverageProvider(scratch, 'packages/frontend'),
      backend: hasCoverageProvider(scratch, 'packages/backend'),
    },
  })
  const node = nodePrefix(
    readOrUndefined(path.join(scratch, '.github', 'workflows', 'pr_checks.yml')) ?? '',
    process.version,
    hasMise(),
  )
  const checkResults = await runAllChecks(checks, {
    root: scratch,
    outputDir: runDir,
    deadline: time.deadline,
    prefix: node.prefix,
  })

  const passedCoverage = checks.filter(
    (c) => c.coverage && checkResults.find((r) => r.id === c.id)?.status === 'passed',
  )
  const coverage = changedLineCoverage(
    readCoverage(
      runDir,
      passedCoverage.map((c) => c.coverage!),
    ),
    scratch,
    addedLinesByFile(hunks),
    { isTest: (file) => isTestFile(file, riskMap) },
  )
  const stoppedChecks = checkResults.filter((c) => c.reason === TIME_CEILING)
  // the tree is checked before the model stage, whose verifiers write tests and clean up after
  const treeChanges = git(['status', '--porcelain'], scratch).split('\n').filter(Boolean)
  const workItem = findWorkItem(target, scratch)
  const size = countSize(parseNumstat(numstat), riskMap)
  const diffFile = path.join(runDir, 'diff.patch')
  writeFileSync(diffFile, diff)
  let model: ModelStageResult | null = null
  let modelSkipped: string | undefined
  if (!time.model) modelSkipped = 'run with --no-model'
  else if (!hasClaudeCli()) modelSkipped = 'no `claude` CLI in this environment'
  else if (hunks.length === 0) modelSkipped = 'no changed hunks'
  else if (Date.now() >= time.deadline) modelSkipped = TIME_CEILING
  else {
    model = await runModelStage(
      {
        plans: planFinders(hunks, riskMap, { tooLarge: size.overLimit }),
        hunks,
        riskMap,
        root: scratch,
        runDir,
        context: {
          title: target.title,
          body: target.body,
          baseSha: target.baseSha,
          headSha: target.headSha,
          diffFile,
          workItem: workItem?.file
            ? { id: workItem.id, file: workItem.file, text: readFileSync(workItem.file, 'utf8') }
            : null,
        },
        deadline: time.deadline,
      },
      {
        claude: claudeCli,
        runTest: (file, name, timeoutMs) =>
          runTestFile(scratch, file, name, Math.min(timeoutMs, 10 * 60_000)).status,
        now: Date.now,
      },
    )
    // the report quotes verifier answers briefly; keep them whole next to the run's other output
    writeFileSync(
      path.join(runDir, 'verifications.json'),
      JSON.stringify(model.verifications, null, 2),
    )
  }
  return {
    target,
    workItem: workItem && { id: workItem.id, found: workItem.found, noVault: workItem.noVault },
    size,
    hunks,
    callers,
    coverage,
    checks: checkResults,
    treeChanges,
    mapGaps: unmatchedPaths(trackedFiles, riskMap),
    stopped:
      stoppedChecks.length > 0
        ? { reason: 'time ceiling', notChecked: stoppedChecks.map((c) => c.label) }
        : null,
    warnings: [
      ...(node.warning ? [node.warning] : []),
      ...checks.flatMap((c) => (c.note ? [c.note] : [])),
    ],
    checksNode: node.ciNode,
    durationMs: Date.now() - time.started,
    riskMap,
    model,
    modelSkipped,
    ackedKeys: [],
  }
}

/** Keys of items the owner acked on this PR. A gh failure costs the acks, not the review. */
function readAcks(cwd: string, outDir: string, pr: number): { keys: string[]; warning?: string } {
  try {
    const postings = readdirSync(outDir)
      .filter((name) => name.startsWith(`${pr}-`) && name.endsWith('.items.json'))
      .map((name) => JSON.parse(readFileSync(path.join(outDir, name), 'utf8')) as Posting)
    if (postings.length === 0) return { keys: [] }
    const { owner, comments } = readComments(cwd, pr)
    return { keys: [...ackedKeys(comments, postings, owner)] }
  } catch (error) {
    return { keys: [], warning: `could not read \`ack\` replies: ${String(error).slice(0, 200)}` }
  }
}

/** `npm ci` first; if it fails or hits the ceiling, the checks are reported as not run, with the reason. */
async function runAllChecks(
  checks: ReturnType<typeof selectChecks>,
  options: Parameters<typeof runChecks>[1],
): Promise<CheckResult[]> {
  if (checks.length === 0) return []
  const [install] = await runChecks(
    [
      {
        id: 'install',
        label: 'npm ci',
        cwd: '.',
        command: ['npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund'],
      },
    ],
    options,
  )
  if (install.status === 'passed') return runChecks(checks, options)
  const reason = install.reason === TIME_CEILING ? TIME_CEILING : 'npm ci failed'
  return [
    install,
    ...checks.map(
      (c): CheckResult => ({ id: c.id, label: c.label, status: 'not-run', reason, durationMs: 0 }),
    ),
  ]
}

function recordMetrics(outDir: string, id: string, result: ReviewResult): void {
  appendFileSync(
    path.join(outDir, 'metrics.jsonl'),
    JSON.stringify({
      at: new Date().toISOString(),
      stage: 'deterministic',
      target: id,
      head: result.target.headSha,
      verdict: verdictFor(result),
      durationMs: result.durationMs,
      checks: Object.fromEntries(
        result.checks.map((c) => [c.id, { status: c.status, ms: c.durationMs }]),
      ),
      stopped: result.stopped !== null || result.model?.stopped === true,
      model: result.model && {
        finders: result.model.finders.map((f) => ({
          id: f.id,
          status: f.status,
          candidates: f.candidates,
          costUsd: f.costUsd,
          tokens: f.tokens,
        })),
        verifications: result.model.verifications.map((v) => ({
          id: v.candidate.id,
          tier: v.candidate.tier,
          status: v.status,
          costUsd: v.costUsd,
          tokens: v.tokens,
        })),
      },
    }) + '\n',
  )
}

interface Target {
  pr?: number
  branch: string
  headSha: string
  baseSha: string
  baseRef: string
  title: string
  body: string
}

function resolveTarget(arg: string, cwd: string): Target {
  if (/^\d+$/.test(arg)) {
    const pr = readPullRequest(cwd, Number(arg))
    fetchPullHead(cwd, pr)
    const baseSha = git(['merge-base', `origin/${pr.baseRef}`, pr.headSha], cwd).trim()
    return {
      pr: pr.number,
      branch: pr.headRef,
      headSha: pr.headSha,
      baseSha,
      baseRef: pr.baseRef,
      title: pr.title,
      body: pr.body,
    }
  }
  git(['fetch', '--quiet', 'origin', 'dev'], cwd)
  const headSha = git(['rev-parse', '--verify', `${arg}^{commit}`], cwd).trim()
  const baseSha = git(['merge-base', 'origin/dev', headSha], cwd).trim()
  const title = git(['log', '-1', '--format=%s', headSha], cwd).trim()
  return { branch: arg, headSha, baseSha, baseRef: 'dev', title, body: '' }
}

/** `pull/N/head` covers PRs from forks; fall back to the branch if the remote won't serve pull refs. */
function fetchPullHead(cwd: string, pr: PullRequest): void {
  try {
    git(['fetch', '--quiet', 'origin', `pull/${pr.number}/head`, pr.baseRef], cwd)
  } catch {
    git(['fetch', '--quiet', 'origin', pr.headRef, pr.baseRef], cwd)
  }
}

function addScratchWorktree(cwd: string, scratch: string, headSha: string): void {
  removeScratchWorktree(cwd, scratch)
  mkdirSync(path.dirname(scratch), { recursive: true })
  git(['worktree', 'add', '--quiet', '--detach', scratch, headSha], cwd)
}

function removeScratchWorktree(cwd: string, scratch: string): void {
  if (!existsSync(scratch)) return
  try {
    git(['worktree', 'remove', '--force', scratch], cwd)
  } catch {
    rmSync(scratch, { recursive: true, force: true })
    git(['worktree', 'prune'], cwd)
  }
}

/** Only coverage from runs that passed: a line a failing run executed proves nothing. */
function readCoverage(runDir: string, dirs: string[]): Record<string, FileCoverage>[] {
  return dirs
    .map((name) => path.join(runDir, name, 'coverage-final.json'))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, FileCoverage>)
}

function addedLinesByFile(hunks: ChangedLines[]): ChangedLines[] {
  const byFile = new Map<string, number[]>()
  for (const hunk of hunks)
    byFile.set(hunk.file, [...(byFile.get(hunk.file) ?? []), ...hunk.addedLines])
  return [...byFile.entries()].map(([file, addedLines]) => ({ file, addedLines }))
}

function parseNumstat(numstat: string): FileLineCounts[] {
  return numstat
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...rest] = line.split('\t')
      // renames print as `old => new` or `dir/{old => new}/file`; count the new path
      const file = rest
        .join('\t')
        .replace(/\{[^}]* => ([^}]*)\}/, '$1')
        .replace(/^.* => /, '')
        .replace(/\/\//g, '/')
      return {
        file,
        added: added === '-' ? 0 : Number(added),
        removed: removed === '-' ? 0 : Number(removed),
      }
    })
}

/**
 * The linked work item: branch `w/NNNN`, else a `W-NNNN` in the title or body; found if the vault has it.
 * `noVault` when no vault was found to look in, e.g. a cloud session without the vault repo attached.
 */
function findWorkItem(
  target: Target,
  cwd: string,
): { id: string; found: boolean; noVault?: boolean; file?: string } | null {
  const fromBranch = /^w\/(\d{4})\b/.exec(target.branch)
  const fromText = /\bW-(\d{4})\b/.exec(`${target.title}\n${target.body}`)
  const number = fromBranch?.[1] ?? fromText?.[1]
  if (!number) return null
  const id = `W-${number}`
  const vault = findVault(cwd)
  if (!vault) return { id, found: false, noVault: true }
  const file = workItemFile(path.join(vault, 'work'), id)
  return { id, found: file !== undefined, file }
}

/**
 * The vault (private repo nikitasheremet/spendtrend-vault): `PR_REVIEW_VAULT`, else the owner's
 * local copy, else a clone next to the main checkout, as in a cloud session with both repos.
 */
function findVault(cwd: string): string | undefined {
  if (process.env.PR_REVIEW_VAULT) return process.env.PR_REVIEW_VAULT
  const besideRepo = path.dirname(mainCheckout(cwd))
  const candidates = [
    path.join(homedir(), 'Documents', 'vaults', 'spend_trend'),
    path.join(besideRepo, 'spendtrend-vault'),
    path.join(besideRepo, 'spend_trend'),
  ]
  return candidates.find((dir) => existsSync(path.join(dir, 'work')))
}

function workItemFile(dir: string, id: string): string | undefined {
  if (!existsSync(dir)) return undefined
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name.startsWith(`${id} `) && entry.name.endsWith('.md')) return full
    if (entry.isDirectory()) {
      const found = workItemFile(full, id)
      if (found) return found
    }
  }
  return undefined
}

/** The finders and verifier shell out to `claude -p`; without it only the deterministic stage runs. */
function hasClaudeCli(): boolean {
  try {
    run(process.env.PR_REVIEW_CLAUDE_BIN ?? 'claude', ['--version'], process.cwd())
    return true
  } catch {
    return false
  }
}

function hasCoverageProvider(root: string, pkg: string): boolean {
  const manifest = readOrUndefined(path.join(root, pkg, 'package.json'))
  return manifest !== undefined && manifest.includes('"@vitest/coverage-v8"')
}

function readOrUndefined(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

function hasMise(): boolean {
  try {
    run('mise', ['--version'], process.cwd())
    return true
  } catch {
    return false
  }
}
