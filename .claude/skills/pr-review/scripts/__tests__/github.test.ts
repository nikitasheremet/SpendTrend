import { describe, expect, it } from 'vitest'
import { parsePull } from '../github'

describe('parsePull', () => {
  it('reads the fields the review uses from a REST pull request', () => {
    const json = JSON.stringify({
      number: 379,
      title: 'chore: vault on GitHub (W-0107)',
      body: 'Work item: W-0107',
      head: { ref: 'w/0107', sha: 'd24a0b2aaaa', repo: {} },
      base: { ref: 'dev', sha: 'b16abf0bbbb' },
      user: { login: 'someone' },
    })
    expect(parsePull(json)).toEqual({
      number: 379,
      title: 'chore: vault on GitHub (W-0107)',
      body: 'Work item: W-0107',
      headRef: 'w/0107',
      headSha: 'd24a0b2aaaa',
      baseRef: 'dev',
    })
  })

  it('treats a PR with no description as an empty body', () => {
    const json = JSON.stringify({
      number: 1,
      title: 't',
      body: null,
      head: { ref: 'w/0001', sha: 'a' },
      base: { ref: 'dev' },
    })
    expect(parsePull(json).body).toBe('')
  })
})
