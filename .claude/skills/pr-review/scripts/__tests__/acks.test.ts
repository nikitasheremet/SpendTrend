import { describe, expect, it } from 'vitest'
import { ackedKeys, type Posting } from '../acks'

const first: Posting = {
  postedAt: '2026-12-10T10:00:00Z',
  items: [
    { n: 1, key: 'a' },
    { n: 2, key: 'b' },
    { n: 3, key: 'c' },
  ],
}
const second: Posting = {
  postedAt: '2026-12-11T10:00:00Z',
  items: [
    { n: 1, key: 'c' },
    { n: 2, key: 'd' },
  ],
}

function comment(body: string, createdAt: string, author = 'owner') {
  return { author, body, createdAt }
}

describe('ackedKeys', () => {
  it('maps `ack N` to the item N of the report the owner was reading when they replied', () => {
    const keys = ackedKeys(
      [comment('ack 2', '2026-12-10T12:00:00Z'), comment('ack 2', '2026-12-11T12:00:00Z')],
      [second, first],
      'owner',
    )
    expect([...keys].sort()).toEqual(['b', 'd'])
  })

  it('takes several numbers and several lines, in any case', () => {
    const keys = ackedKeys(
      [comment('Thanks.\nACK 1, 3\nack 2', '2026-12-10T12:00:00Z')],
      [first],
      'owner',
    )
    expect([...keys].sort()).toEqual(['a', 'b', 'c'])
  })

  it('ignores anyone but the owner, prose that mentions ack, numbers not in the report, and acks before any report', () => {
    const keys = ackedKeys(
      [
        comment('ack 1', '2026-12-10T12:00:00Z', 'someone'),
        comment('I will not ack 1 yet', '2026-12-10T12:00:00Z'),
        comment('ack 9', '2026-12-10T12:00:00Z'),
        comment('ack 1', '2026-12-09T12:00:00Z'),
      ],
      [first],
      'owner',
    )
    expect([...keys]).toEqual([])
  })
})
