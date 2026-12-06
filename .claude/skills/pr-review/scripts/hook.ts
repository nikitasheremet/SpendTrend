/**
 * PostToolUse hook on Bash (PRD R10). After `gh pr create`, or a `git push` to a PR that was already
 * reviewed, start runReview.ts in the background and return at once so the authoring session isn't blocked.
 * Any error is swallowed: the hook must never break the authoring session.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { reviewsDir, run } from './git'
import { readState } from './reviewState'
import { triggerFor, type HookInput, type TriggerEvent } from './trigger'

try {
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput
  const event = triggerFor(input, process.env)
  if (event) start(input.cwd, event)
} catch {
  // never fail the authoring session's tool call
}

function start(cwd: string, event: TriggerEvent): void {
  const pr = (event.event === 'created' ? event.pr : undefined) ?? openPrForBranch(cwd)
  if (!pr) return
  const stateDir = reviewsDir(cwd)
  if (event.event === 'pushed' && readState(stateDir, pr).heads.length === 0) return

  mkdirSync(path.join(stateDir, 'logs'), { recursive: true })
  const log = openSync(path.join(stateDir, 'logs', `trigger-${pr}.log`), 'a')
  const tsx = path.join(import.meta.dirname, '..', '..', '..', '..', 'node_modules', '.bin', 'tsx')
  const child = spawn(
    tsx,
    [path.join(import.meta.dirname, 'runReview.ts'), String(pr), '--automatic'],
    {
      cwd,
      detached: true, // own session: survives the hook and the authoring turn ending
      stdio: ['ignore', log, log],
      env: { ...process.env, PR_REVIEW_RUNNING: '1' },
    },
  )
  child.unref()

  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext:
          `An automatic PR review of PR #${pr} started in the background. It saves its report under ${stateDir}/ ` +
          `as ${pr}-<head SHA>.md and posts it as a PR comment. Per AGENTS.md, wait for the report, fix confirmed findings and push.`,
      },
    }),
  )
}

function openPrForBranch(cwd: string): number | undefined {
  try {
    const pr = JSON.parse(run('gh', ['pr', 'view', '--json', 'number,state'], cwd)) as {
      number: number
      state: string
    }
    return pr.state === 'OPEN' ? pr.number : undefined
  } catch {
    return undefined
  }
}
