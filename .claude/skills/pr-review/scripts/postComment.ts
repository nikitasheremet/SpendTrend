import { readFileSync, writeFileSync } from 'node:fs'
import { run } from './git'

/** Every report ends with this marker, so a re-run edits the same comment instead of adding one. */
const MARKER = '<!-- pr-review '
/** GitHub rejects comments over 65,536 characters. */
const MAX_COMMENT = 60_000

/** Post the report as the PR's single review comment, updating it if one exists. Uses the owner's gh login. */
export function postReport(cwd: string, pr: number, reportFile: string): void {
  let body = readFileSync(reportFile, 'utf8')
  if (body.length > MAX_COMMENT) {
    const tail = body.slice(body.lastIndexOf(MARKER))
    body = `${body.slice(0, MAX_COMMENT)}\n\n_Report truncated for GitHub. The full report is at \`${reportFile}\` on the owner's machine._\n\n${tail}`
  }
  const bodyFile = `${reportFile}.comment`
  writeFileSync(bodyFile, body)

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
    run('gh', ['pr', 'comment', String(pr), '--body-file', bodyFile], cwd)
  }
}
