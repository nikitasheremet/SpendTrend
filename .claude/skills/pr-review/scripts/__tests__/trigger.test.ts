import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquireRunLock, claimReview, readState } from '../reviewState'
import { triggerFor } from '../trigger'

function input(command: string, stdout = '') {
  return {
    tool_name: 'Bash',
    tool_input: { command },
    tool_response: { stdout, stderr: '' },
    cwd: '/repo',
  }
}

describe('triggerFor', () => {
  it('starts a review after gh pr create, with the PR number from its output', () => {
    expect(
      triggerFor(
        input('gh pr create --base dev --title x', 'https://github.com/o/r/pull/381\n'),
        {},
      ),
    ).toEqual({
      event: 'created',
      pr: 381,
    })
  })

  it('still triggers when the number is not in the output', () => {
    expect(triggerFor(input('cd x && gh pr create --fill', ''), {})).toEqual({ event: 'created' })
  })

  it('treats a git push as a possible re-run', () => {
    expect(triggerFor(input('git push -u origin w/0101'), {})).toEqual({ event: 'pushed' })
  })

  it('ignores other commands, failed commands and the reviewer itself', () => {
    expect(triggerFor(input('gh pr view 3'), {})).toBeNull()
    expect(triggerFor(input('echo "gh pr create"'), {})).toBeNull()
    expect(
      triggerFor(
        { ...input('gh pr create'), tool_response: { stdout: '', stderr: 'x', interrupted: true } },
        {},
      ),
    ).toBeNull()
    expect(triggerFor(input('gh pr create'), { PR_REVIEW_RUNNING: '1' })).toBeNull()
    expect(triggerFor({ ...input('gh pr create'), tool_name: 'Read' }, {})).toBeNull()
  })
})

describe('claimReview', () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), 'pr-review-'))

  it('claims each head SHA once', () => {
    const stateDir = dir()
    expect(claimReview(stateDir, 12, 'aaa', { automatic: true })).toEqual({ claimed: true, run: 1 })
    expect(claimReview(stateDir, 12, 'aaa', { automatic: true })).toEqual({
      claimed: false,
      reason: 'head aaa already reviewed',
    })
    expect(claimReview(stateDir, 12, 'bbb', { automatic: true })).toEqual({ claimed: true, run: 2 })
  })

  it('stops automatic runs after 3 per PR, but a manual run still works', () => {
    const stateDir = dir()
    for (const sha of ['a', 'b', 'c']) claimReview(stateDir, 7, sha, { automatic: true })
    expect(claimReview(stateDir, 7, 'd', { automatic: true })).toEqual({
      claimed: false,
      reason: '3 automatic reviews already ran for PR 7; run /pr-review 7 by hand',
    })
    expect(claimReview(stateDir, 7, 'd', { automatic: false })).toEqual({ claimed: true, run: 4 })
    expect(readState(stateDir, 7)).toMatchObject({ automaticRuns: 3, heads: ['a', 'b', 'c', 'd'] })
  })
})

describe('acquireRunLock', () => {
  it('lets one run of a head hold the lock at a time, and takes over a lock left by a dead process', () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), 'pr-review-'))
    const release = acquireRunLock(stateDir, '12', 'aaa')
    expect(release).toBeTypeOf('function')
    expect(acquireRunLock(stateDir, '12', 'aaa')).toBeNull()
    release!()
    expect(acquireRunLock(stateDir, '12', 'aaa')).toBeTypeOf('function')

    writeFileSync(path.join(stateDir, 'locks', '12-bbb.running'), '999999999')
    expect(acquireRunLock(stateDir, '12', 'bbb')).toBeTypeOf('function')
  })
})
