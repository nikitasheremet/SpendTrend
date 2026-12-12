/**
 * Runs one automatic review in a fresh headless Claude process (PRD R10), started by hook.ts.
 *
 *   tsx runReview.ts <PR number> [--automatic]
 *
 * Claims the PR's head SHA (one review per head, at most 3 automatic runs per PR), runs
 * `claude -p "/pr-review <PR>"` with explicit permissions, enforces the time ceiling as a backstop,
 * and records time and tokens in .claude/reviews/metrics.jsonl.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { reportPath, reviewsDir, run } from './git'
import { postReport } from './postComment'
import { TIME_LIMIT_MS } from './limits'
import { claimReview, readState } from './reviewState'

/** review.ts stops its checks at the ceiling, counted from this run's start; this only catches a hang past that. */
const HARD_LIMIT_MS = TIME_LIMIT_MS + 2 * 60_000
const ALLOWED_TOOLS = [
  'Bash(npx tsx .claude/skills/pr-review/scripts/review.ts:*)',
  'Read',
  'Grep',
  'Glob',
  'Skill',
]

main().catch((error) => {
  console.error(
    `[${new Date().toISOString()}] runReview failed: ${error instanceof Error ? error.stack : error}`,
  )
  process.exit(1)
})

async function main(): Promise<void> {
  const pr = Number(process.argv[2])
  const automatic = process.argv.includes('--automatic')
  const cwd = process.cwd()
  const stateDir = reviewsDir(cwd)
  const headSha = await currentHead(cwd, pr, readState(stateDir, pr).heads)
  const claim = claimReview(stateDir, pr, headSha, { automatic })
  if (!claim.claimed) {
    log(`PR ${pr} ${headSha}: not starting, ${claim.reason}`)
    return
  }
  log(`PR ${pr} ${headSha}: starting review run ${claim.run}`)

  const started = Date.now()
  const outcome = await runClaude(cwd, pr, started)
  const report = reportPath(cwd, String(pr), headSha)
  if (outcome.timedOut && !existsSync(report)) {
    writeFileSync(
      report,
      `Verdict: clear-with-checks · head ${headSha.slice(0, 7)} · stopped: time ceiling\n\n` +
        `The review ran past the time ceiling and was stopped before it wrote a report.\n\nNot checked: everything (tiering, checks and coverage). Review this PR by hand, or run /pr-review ${pr}.\n` +
        `<!-- pr-review head=${headSha} pr=${pr} -->\n`,
    )
    postReport(cwd, pr, report)
  }
  appendFileSync(
    path.join(stateDir, 'metrics.jsonl'),
    JSON.stringify({
      at: new Date().toISOString(),
      stage: 'session',
      target: String(pr),
      head: headSha,
      run: claim.run,
      wallMs: Date.now() - started,
      timedOut: outcome.timedOut,
      exitCode: outcome.code,
      durationMs: outcome.json?.duration_ms,
      turns: outcome.json?.num_turns,
      costUsd: outcome.json?.total_cost_usd,
      usage: outcome.json?.usage,
      reportWritten: existsSync(report),
    }) + '\n',
  )
  log(
    `PR ${pr} ${headSha}: done in ${Math.round((Date.now() - started) / 1000)}s${outcome.timedOut ? ' (time ceiling)' : ''}`,
  )
}

/** After a push, GitHub can lag behind; wait briefly for a head this PR hasn't been reviewed at. */
async function currentHead(cwd: string, pr: number, reviewed: string[]): Promise<string> {
  let head = ''
  for (let attempt = 0; attempt < 12; attempt++) {
    head = (
      JSON.parse(run('gh', ['pr', 'view', String(pr), '--json', 'headRefOid'], cwd)) as {
        headRefOid: string
      }
    ).headRefOid
    if (!reviewed.includes(head)) return head
    await new Promise((resolve) => setTimeout(resolve, 5_000))
  }
  return head
}

interface ClaudeJson {
  duration_ms?: number
  num_turns?: number
  total_cost_usd?: number
  usage?: Record<string, number>
}

function runClaude(
  cwd: string,
  pr: number,
  started: number,
): Promise<{ code: number | null; timedOut: boolean; json?: ClaudeJson }> {
  return new Promise((resolve) => {
    const child = spawn(
      'claude',
      [
        '-p',
        `/pr-review ${pr}`,
        '--output-format',
        'json',
        '--permission-mode',
        'dontAsk',
        '--allowedTools',
        ...ALLOWED_TOOLS,
      ],
      {
        cwd,
        env: {
          ...process.env,
          PR_REVIEW_RUNNING: '1',
          PR_REVIEW_STARTED_AT: String(started),
          // review.ts runs for up to the time ceiling inside one Bash call
          BASH_DEFAULT_TIMEOUT_MS: String(HARD_LIMIT_MS),
          BASH_MAX_TIMEOUT_MS: String(HARD_LIMIT_MS),
        },
        stdio: ['ignore', 'pipe', 'inherit'],
        detached: true,
      },
    )
    let stdout = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // already gone
      }
    }, HARD_LIMIT_MS)
    child.on('close', (code) => {
      clearTimeout(timer)
      let json: ClaudeJson | undefined
      try {
        json = JSON.parse(stdout) as ClaudeJson
      } catch {
        json = undefined
      }
      resolve({ code, timedOut, json })
    })
  })
}

function log(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`)
}
