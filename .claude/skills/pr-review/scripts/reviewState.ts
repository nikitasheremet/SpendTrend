import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs'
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
    return { claimed: false, reason: `${MAX_AUTOMATIC_RUNS} automatic reviews already ran for PR ${pr}; run /pr-review ${pr} by hand` }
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
