/** The hard wall-clock limit per review (PRD R7), counted from when the review started. */
export const TIME_LIMIT_MS = Number(process.env.PR_REVIEW_TIME_LIMIT_MIN ?? 30) * 60_000

/** The reason given for every check the time ceiling stopped or kept from running. */
export const TIME_CEILING = 'stopped: time ceiling'

/** When the review started: the background runner's start if it passed one, else now. */
export function reviewStartedAt(): number {
  const fromRunner = Number(process.env.PR_REVIEW_STARTED_AT)
  return Number.isFinite(fromRunner) && fromRunner > 0 ? fromRunner : Date.now()
}
