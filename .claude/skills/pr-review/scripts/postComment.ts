import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PrComment } from './acks'
import { run } from './git'

/** Every report ends with this marker, so a re-run edits the same comment instead of adding one. */
const MARKER = '<!-- pr-review '
/** GitHub rejects comments over 65,536 characters. */
const MAX_COMMENT = 60_000

/**
 * Post the report as the PR's single review comment, updating it if one exists. Uses the owner's gh
 * login. Returns when it went up, which `ack N` replies are matched against.
 */
export function postReport(cwd: string, pr: number, reportFile: string): string {
  let body = readFileSync(reportFile, 'utf8')
  if (body.length > MAX_COMMENT) {
    const tail = body.slice(body.lastIndexOf(MARKER))
    body = `${body.slice(0, MAX_COMMENT)}\n\n_Report truncated for GitHub. The full report is at \`${reportFile}\` on the owner's machine._\n\n${tail}`
  }
  const tmp = mkdtempSync(path.join(tmpdir(), 'pr-review-comment-'))
  const bodyFile = path.join(tmp, 'body.md')
  writeFileSync(bodyFile, body)
  try {
    sendComment(cwd, pr, bodyFile)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return new Date().toISOString()
}

/** The PR's comments, for `ack N` replies, and the gh login they must come from. */
export function readComments(cwd: string, pr: number): { owner: string; comments: PrComment[] } {
  const owner = run('gh', ['api', 'user', '--jq', '.login'], cwd).trim()
  const comments = run(
    'gh',
    [
      'api',
      `repos/{owner}/{repo}/issues/${pr}/comments`,
      '--paginate',
      '--jq',
      '.[] | {author: .user.login, body: .body, createdAt: .created_at}',
    ],
    cwd,
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as PrComment)
    .filter((comment) => !comment.body.includes(MARKER))
  return { owner, comments }
}

function sendComment(cwd: string, pr: number, bodyFile: string): void {
  const existing = run(
    'gh',
    [
      'api',
      `repos/{owner}/{repo}/issues/${pr}/comments`,
      '--paginate',
      '--jq',
      `.[] | select(.body | contains("${MARKER}")) | .id`,
    ],
    cwd,
  )
    .split('\n')
    .filter(Boolean)
    .at(-1)
  if (existing) {
    run(
      'gh',
      [
        'api',
        '--method',
        'PATCH',
        `repos/{owner}/{repo}/issues/comments/${existing}`,
        '-F',
        `body=@${bodyFile}`,
      ],
      cwd,
    )
  } else {
    // `gh api`, not `gh pr comment`: cloud sessions' GitHub proxy refuses GraphQL
    run(
      'gh',
      [
        'api',
        '--method',
        'POST',
        `repos/{owner}/{repo}/issues/${pr}/comments`,
        '-F',
        `body=@${bodyFile}`,
      ],
      cwd,
    )
  }
}
