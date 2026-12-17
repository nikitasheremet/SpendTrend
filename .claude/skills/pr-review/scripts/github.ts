import { run } from './git'

/** What the review needs to know about a PR. */
export interface PullRequest {
  number: number
  title: string
  body: string
  headRef: string
  headSha: string
  baseRef: string
}

/**
 * Read a PR through `gh api` (REST), not `gh pr view`: cloud sessions' GitHub proxy refuses the
 * GraphQL calls that `gh pr` makes, and REST works both there and locally.
 */
export function readPullRequest(cwd: string, pr: number): PullRequest {
  return parsePull(run('gh', ['api', `repos/{owner}/{repo}/pulls/${pr}`], cwd))
}

/** The fields the review uses, from a REST `GET /repos/{owner}/{repo}/pulls/{n}` response. */
export function parsePull(json: string): PullRequest {
  const pull = JSON.parse(json) as {
    number: number
    title: string
    body: string | null
    head: { ref: string; sha: string }
    base: { ref: string }
  }
  return {
    number: pull.number,
    title: pull.title,
    body: pull.body ?? '',
    headRef: pull.head.ref,
    headSha: pull.head.sha,
    baseRef: pull.base.ref,
  }
}
