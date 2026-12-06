import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'

export const MAX_AUTOMATIC_RUNS = 3

export interface PrState {
  pr: number
  automaticRuns: number
  heads: string[]
}

/**
 * Claim the review of one head SHA of a PR. The lock file is created with O_EXCL, so two triggers
 * racing on the same head can't both win. Automatic runs stop after MAX_AUTOMATIC_RUNS per PR.
 */
export function claimReview(
  stateDir: string,
  pr: number,
  headSha: string,
  options: { automatic: boolean },
): { claimed: true; run: number } | { claimed: false; reason: string } {
  mkdirSync(path.join(stateDir, 'locks'), { recursive: true })
  const state = readState(stateDir, pr)
  if (options.automatic && state.automaticRuns >= MAX_AUTOMATIC_RUNS) {
    return {
      claimed: false,
      reason: `${MAX_AUTOMATIC_RUNS} automatic reviews already ran for PR ${pr}; run /pr-review ${pr} by hand`,
    }
  }
  try {
    closeSync(openSync(path.join(stateDir, 'locks', `${pr}-${headSha}.lock`), 'wx'))
  } catch {
    return { claimed: false, reason: `head ${headSha} already reviewed` }
  }
  const next: PrState = {
    pr,
    automaticRuns: state.automaticRuns + (options.automatic ? 1 : 0),
    heads: [...state.heads, headSha],
  }
  writeFileSync(statePath(stateDir, pr), JSON.stringify(next, null, 2))
  return { claimed: true, run: next.heads.length }
}

/**
 * Hold a lock while a review of one head runs, manual or automatic, so two runs never share the
 * same scratch worktree and output folder. A lock left by a process that died is taken over.
 * Returns a release function, or null when another live run holds it.
 */
export function acquireRunLock(stateDir: string, id: string, headSha: string): (() => void) | null {
  mkdirSync(path.join(stateDir, 'locks'), { recursive: true })
  const lock = path.join(stateDir, 'locks', `${id}-${headSha}.running`)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, 'wx')
      writeSync(fd, String(process.pid))
      closeSync(fd)
      return () => rmSync(lock, { force: true })
    } catch {
      if (isAlive(Number(readFileSync(lock, 'utf8')))) return null
      rmSync(lock, { force: true })
    }
  }
  return null
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function readState(stateDir: string, pr: number): PrState {
  try {
    return JSON.parse(readFileSync(statePath(stateDir, pr), 'utf8')) as PrState
  } catch {
    return { pr, automaticRuns: 0, heads: [] }
  }
}

function statePath(stateDir: string, pr: number): string {
  return path.join(stateDir, `pr-${pr}.json`)
}
