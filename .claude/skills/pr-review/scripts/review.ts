/**
 * The deterministic stage of the PR review (PRD R4), phase P0.
 *
 *   npx tsx .claude/skills/pr-review/scripts/review.ts <PR number | branch> [--post] [--keep-worktree]
 *
 * Checks out the head SHA in a scratch worktree, tiers every hunk, finds one-hop callers, runs the
 * checks the change needs, collects changed-line coverage, and writes the report to
 * .claude/reviews/<id>-<head SHA>.md in the main checkout. --post also posts it as the PR comment.
 * Exits 0 whenever a report was written, whatever the verdict.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { findOneHopCallers } from './callers'
import { isPostgresUp, runChecks, selectChecks, type CheckResult } from './checks'
import { changedLineCoverage, type FileCoverage } from './coverage'
import { git, reportPath, reviewsDir, run } from './git'
import { postReport } from './postComment'
import { renderReport, verdictFor, type ReviewResult } from './report'
import { loadRiskMap, RISK_MAP_PATH, unmatchedPaths } from './riskMap'
import { countSize } from './size'
import { tierHunks } from './tiering'

export const TIME_LIMIT_MS = Number(process.env.PR_REVIEW_TIME_LIMIT_MIN ?? 30) * 60_000

main().catch((error) => {
  console.error(`pr-review failed: ${error instanceof Error ? error.stack : error}`)
  process.exit(1)
})

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const targetArg = args.find((arg) => !arg.startsWith('--'))
  if (!targetArg) throw new Error('usage: review.ts <PR number | branch> [--post] [--keep-worktree]')
  const started = Date.now()
  const deadline = started + TIME_LIMIT_MS
  const cwd = process.cwd()
  const outDir = reviewsDir(cwd)
  mkdirSync(outDir, { recursive: true })

  const target = resolveTarget(targetArg, cwd)
  const id = target.pr ? String(target.pr) : target.branch.replace(/[^\w.-]+/g, '-')
  const runDir = path.join(outDir, 'runs', `${id}-${target.headSha}`)
  rmSync(runDir, { recursive: true, force: true })
  mkdirSync(runDir, { recursive: true })

  const diff = git(['diff', '--no-color', '--no-ext-diff', '--find-renames', '-U3', target.baseSha, target.headSha], cwd)
  const numstat = git(['diff', '--numstat', '--find-renames', target.baseSha, target.headSha], cwd)
  const scratch = path.join(outDir, 'worktrees', `${id}-${target.headSha.slice(0, 12)}`)
  addScratchWorktree(cwd, scratch, target.headSha)

  try {
    // the head's own risk map, since a PR may change it along with the code it describes
    const riskMapFile = path.join(scratch, '.claude', 'skills', 'pr-review', 'risk-map.json')
    const riskMap = loadRiskMap(existsSync(riskMapFile) ? riskMapFile : RISK_MAP_PATH)
    const hunks = tierHunks(diff, riskMap)
    const trackedFiles = git(['ls-files'], scratch).split('\n').filter(Boolean)
    const callers = findOneHopCallers(hunks, {
      files: trackedFiles,
      read: (file) => {
        try {
          return readFileSync(path.join(scratch, file), 'utf8')
        } catch {
          return undefined
        }
      },
    })
    const changedFiles = [...new Set(hunks.map((h) => h.file))]
    const checks = selectChecks(changedFiles, { postgresUp: await isPostgresUp() })

    let checkResults: CheckResult[]
    if (checks.length > 0) {
      const install = await runChecks(
        [{ id: 'install', label: 'npm ci', cwd: '.', command: ['npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund'] }],
        { root: scratch, outputDir: runDir, deadline },
      )
      checkResults =
        install[0].status === 'passed'
          ? await runChecks(checks, { root: scratch, outputDir: runDir, deadline })
          : [install[0], ...checks.map((c): CheckResult => ({ id: c.id, label: c.label, status: 'not-run', reason: 'npm ci failed', durationMs: 0 }))]
    } else checkResults = []

    const coverage = changedLineCoverage(readCoverage(runDir), scratch, addedLinesByFile(hunks))
    const treeChanges = git(['status', '--porcelain'], scratch).split('\n').filter(Boolean)
    const stoppedChecks = checkResults.filter((c) => c.reason === 'stopped: time ceiling')
    const result: ReviewResult = {
      target,
      workItem: findWorkItem(target),
      size: countSize(parseNumstat(numstat), riskMap),
      hunks,
      callers,
      coverage,
      checks: checkResults,
      treeChanges,
      mapGaps: unmatchedPaths(trackedFiles, riskMap),
      stopped: stoppedChecks.length > 0 ? { reason: 'time ceiling', notChecked: stoppedChecks.map((c) => c.label) } : null,
      durationMs: Date.now() - started,
      riskMap,
    }

    const report = renderReport(result)
    const file = reportPath(cwd, id, target.headSha)
    writeFileSync(file, report)
    appendFileSync(
      path.join(outDir, 'metrics.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        stage: 'deterministic',
        target: id,
        head: target.headSha,
        verdict: verdictFor(result),
        durationMs: result.durationMs,
        checks: Object.fromEntries(checkResults.map((c) => [c.id, { status: c.status, ms: c.durationMs }])),
        stopped: result.stopped !== null,
      }) + '\n',
    )
    if (args.includes('--post') && target.pr) postReport(cwd, target.pr, file)
    console.log(`Report: ${file}\n`)
    console.log(report)
  } finally {
    if (!args.includes('--keep-worktree')) removeScratchWorktree(cwd, scratch)
  }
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
    const pr = JSON.parse(
      run('gh', ['pr', 'view', arg, '--json', 'number,title,body,headRefName,headRefOid,baseRefName'], cwd),
    ) as { number: number; title: string; body: string; headRefName: string; headRefOid: string; baseRefName: string }
    git(['fetch', '--quiet', 'origin', `pull/${pr.number}/head`, pr.baseRefName], cwd)
    const baseSha = git(['merge-base', `origin/${pr.baseRefName}`, pr.headRefOid], cwd).trim()
    return { pr: pr.number, branch: pr.headRefName, headSha: pr.headRefOid, baseSha, baseRef: pr.baseRefName, title: pr.title, body: pr.body }
  }
  git(['fetch', '--quiet', 'origin', 'dev'], cwd)
  const headSha = git(['rev-parse', '--verify', `${arg}^{commit}`], cwd).trim()
  const baseSha = git(['merge-base', 'origin/dev', headSha], cwd).trim()
  const title = git(['log', '-1', '--format=%s', headSha], cwd).trim()
  return { branch: arg, headSha, baseSha, baseRef: 'dev', title, body: '' }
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

function readCoverage(runDir: string): Record<string, FileCoverage>[] {
  return readdirSync(runDir)
    .filter((name) => name.startsWith('coverage-'))
    .map((name) => path.join(runDir, name, 'coverage-final.json'))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, FileCoverage>)
}

function addedLinesByFile(hunks: { file: string; addedLines: number[] }[]): { file: string; addedLines: number[] }[] {
  const byFile = new Map<string, number[]>()
  for (const hunk of hunks) byFile.set(hunk.file, [...(byFile.get(hunk.file) ?? []), ...hunk.addedLines])
  return [...byFile.entries()].map(([file, addedLines]) => ({ file, addedLines }))
}

function parseNumstat(numstat: string): { file: string; added: number; removed: number }[] {
  return numstat
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...rest] = line.split('\t')
      // renames print as `old => new` or `dir/{old => new}/file`; count the new path
      const file = rest.join('\t').replace(/\{[^}]* => ([^}]*)\}/, '$1').replace(/^.* => /, '').replace(/\/\//g, '/')
      return { file, added: added === '-' ? 0 : Number(added), removed: removed === '-' ? 0 : Number(removed) }
    })
}

/** The linked work item: branch `w/NNNN`, else a `W-NNNN` in the title or body; found if the vault has it. */
function findWorkItem(target: Target): { id: string; found: boolean } | null {
  const fromBranch = /^w\/(\d{4})\b/.exec(target.branch)
  const fromText = /\bW-(\d{4})\b/.exec(`${target.title}\n${target.body}`)
  const number = fromBranch?.[1] ?? fromText?.[1]
  if (!number) return null
  const id = `W-${number}`
  const vault = process.env.PR_REVIEW_VAULT ?? path.join(homedir(), 'Documents', 'vaults', 'spend_trend')
  return { id, found: hasWorkItem(path.join(vault, 'work'), id) }
}

function hasWorkItem(dir: string, id: string): boolean {
  if (!existsSync(dir)) return false
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.startsWith(`${id} `) && entry.name.endsWith('.md')) return true
    if (entry.isDirectory() && hasWorkItem(path.join(dir, entry.name), id)) return true
  }
  return false
}
