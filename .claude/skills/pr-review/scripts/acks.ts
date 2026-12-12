import { createHash } from 'node:crypto'

/** A comment on the PR, as `gh api` returns it. */
export interface PrComment {
  author: string
  body: string
  createdAt: string
}

/** One posted report: when it went up and the key behind each numbered "For you to look at" item. */
export interface Posting {
  postedAt: string
  items: { n: number; key: string }[]
}

const ACK_LINE = /^\s*ack\s+(\d+(?:\s*[,\s]\s*\d+)*)\s*$/gim

/**
 * The items the owner has acknowledged with `ack N` replies (PRD R6). N refers to the report that was
 * up when they replied: the latest posting before the comment. Only the owner's comments count.
 */
export function ackedKeys(comments: PrComment[], postings: Posting[], owner: string): Set<string> {
  const ordered = [...postings].sort((a, b) => secondOf(a.postedAt) - secondOf(b.postedAt))
  const keys = new Set<string>()
  for (const comment of comments) {
    if (comment.author !== owner) continue
    const posting = ordered
      .filter((p) => secondOf(p.postedAt) <= secondOf(comment.createdAt))
      .at(-1)
    if (!posting) continue
    for (const n of ackNumbers(comment.body)) {
      const item = posting.items.find((i) => i.n === n)
      if (item) keys.add(item.key)
    }
  }
  return keys
}

/** A stable key for an item: it changes when the lines it is about change, so an ack lapses then. */
export function itemKey(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16)
}

/** GitHub's timestamps have whole seconds; postings record milliseconds. */
function secondOf(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000)
}

function ackNumbers(body: string): number[] {
  return [...body.matchAll(ACK_LINE)].flatMap((match) =>
    match[1]
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(Number),
  )
}
