import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Caller } from './callers'
import type { CheckResult } from './checks'
import type { ChangedLineCoverage } from './coverage'
import { areaById, type RiskMap, type Tier } from './riskMap'
import type { Size } from './size'
import type { TieredHunk } from './tiering'

export type Verdict = 'clear' | 'clear-with-checks' | 'issues' | 'too-large'

export interface ReviewResult {
  target: {
    pr?: number
    branch: string
    headSha: string
    baseSha: string
    baseRef: string
    title: string
  }
  workItem: { id: string; found: boolean } | null
  size: Size
  hunks: TieredHunk[]
  callers: Caller[]
  coverage: ChangedLineCoverage[]
  checks: CheckResult[]
  /** `git status --porcelain` lines after the checks; any line is a finding */
  treeChanges: string[]
  /** tracked files no risk map glob matches */
  mapGaps: string[]
  stopped: { reason: 'time ceiling'; notChecked: string[] } | null
  /** e.g. checks could not run on CI's Node version */
  warnings: string[]
  /** the Node major the checks ran on */
  checksNode?: string
  durationMs: number
  riskMap: RiskMap
}

/** Phase P0 has no model stage and no clear gate, so it never says clear and never has findings. */
export const PHASE = 'P0'
const SHOWN_TIER_2_3 = 5
const TEMPLATE_PATH = path.join(import.meta.dirname, '..', 'report-template.md')

export function verdictFor(result: ReviewResult): Verdict {
  return result.size.overLimit ? 'too-large' : 'clear-with-checks'
}

export function renderReport(result: ReviewResult): string {
  const sections: Record<string, string> = {
    header: header(result),
    tier1: tier1Touched(result),
    findings: 'None. Phase P0 has no finders or verifier, so nothing is confirmed or refuted.',
    lookAt: lookAt(result),
    coverage: coverageTable(result),
    checks: mechanicalChecks(result),
    gates: gates(result),
    footer: footer(result),
    meta: `head=${result.target.headSha} base=${result.target.baseSha}${result.target.pr ? ` pr=${result.target.pr}` : ''}`,
  }
  return readFileSync(TEMPLATE_PATH, 'utf8').replace(
    /\{\{(\w+)\}\}/g,
    (_, key: string) => sections[key] ?? '',
  )
}

function header(result: ReviewResult): string {
  const { target, workItem, size } = result
  const parts = [
    `Verdict: ${verdictFor(result)}`,
    workItem
      ? `${workItem.id} ${workItem.found ? 'linked' : 'not found in the vault'}`
      : 'no linked work item',
    `head ${shortSha(target.headSha)} on ${target.baseRef} ${shortSha(target.baseSha)}`,
    `${formatNumber(size.counted)} lines${size.overLimit ? ` (over the ${size.limit} limit: split this PR)` : ''}`,
  ]
  if (result.stopped) parts.push(`stopped: ${result.stopped.reason}`)
  return parts.join(' · ')
}

function tier1Touched(result: ReviewResult): string {
  const byArea = new Map<string, Set<string>>()
  for (const hunk of result.hunks.filter((h) => h.tier === 1)) {
    const areaIds =
      hunk.areas.length > 0 && hunk.pathTier === 1
        ? hunk.areas
        : hunk.triggers.map((t) => `trigger:${t}`)
    for (const id of areaIds) byArea.set(id, (byArea.get(id) ?? new Set()).add(hunk.file))
  }
  if (byArea.size === 0) return 'None.'
  return [...byArea.entries()]
    .map(([id, files]) => {
      const name = id.startsWith('trigger:')
        ? `Content trigger ${id.slice(8)}`
        : (areaById(result.riskMap, id)?.name ?? id)
      const list = [...files]
        .map((file) => `${path.posix.basename(file)} (${evidence(result, file)})`)
        .join(', ')
      return `${name}: ${list}`
    })
    .join(' · ')
}

interface LookAtItem {
  tier: Tier | 0
  text: string
  /** rough blast radius for ranking: changed lines in the item */
  weight: number
  /** 0 = no evidence, 1 = partly executed, 2 = executed */
  evidenceRank: number
}

function lookAt(result: ReviewResult): string {
  const items = [...problemItems(result), ...hunkItems(result), ...callerItems(result)].sort(
    (a, b) => a.tier - b.tier || b.weight - a.weight || a.evidenceRank - b.evidenceRank,
  )
  if (items.length === 0) return 'Nothing.'
  const always = items.filter((item) => item.tier <= 1)
  const rest = items.filter((item) => item.tier > 1)
  const shown = [...always, ...rest.slice(0, SHOWN_TIER_2_3)]
  const folded = rest.slice(SHOWN_TIER_2_3)
  const lines = shown.map((item, i) => `${i + 1}. ${item.text}`)
  if (folded.length > 0) {
    lines.push(
      '',
      `<details><summary>${folded.length} more tier 2/3 items</summary>`,
      '',
      ...folded.map((item, i) => `${shown.length + i + 1}. ${item.text}`),
      '',
      '</details>',
    )
  }
  return lines.join('\n')
}

/** Failed checks, a dirty tree, map gaps and warnings come first: they undermine everything else. */
function problemItems(result: ReviewResult): LookAtItem[] {
  const texts = result.checks
    .filter((c) => c.status !== 'passed')
    .map(
      (check) =>
        `[check] ${check.label} ${check.status}${check.reason ? `: ${check.reason}` : ''}.`,
    )
  if (result.treeChanges.length > 0) {
    texts.push(
      `[check] The checks changed the tree: ${result.treeChanges.map((l) => `\`${l.trim()}\``).join(', ')}.`,
    )
  }
  if (result.mapGaps.length > 0) {
    const listed = result.mapGaps
      .slice(0, 10)
      .map((f) => `\`${f}\``)
      .join(', ')
    texts.push(
      `[risk map] ${result.mapGaps.length} tracked files match no glob and default to tier 2. Add them to risk-map.json: ${listed}${result.mapGaps.length > 10 ? ', …' : ''}.`,
    )
  }
  texts.push(...result.warnings.map((warning) => `[check] ${capitalise(warning)}.`))
  return texts.map((text) => ({ tier: 0, weight: 0, evidenceRank: 0, text }))
}

/** One item per file and tier: every tier 1 file, and tier 2/3 files whose changed lines no test ran. */
function hunkItems(result: ReviewResult): LookAtItem[] {
  const groups = new Map<string, TieredHunk[]>()
  for (const hunk of result.hunks) {
    const key = `${hunk.tier}\0${hunk.file}`
    groups.set(key, [...(groups.get(key) ?? []), hunk])
  }
  const items: LookAtItem[] = []
  for (const hunks of groups.values()) {
    const { tier, file } = hunks[0]
    const coverage = result.coverage.find((c) => c.file === file)
    if (tier !== 1 && !needsALook(tier, coverage)) continue
    const ranges = hunks
      .map((h) => (h.newStart === h.newEnd ? `${h.newStart}` : `${h.newStart}-${h.newEnd}`))
      .join(',')
    const why: string[] = []
    if (tier === 1) {
      const areaNames =
        hunks[0].pathTier === 1
          ? hunks[0].areas.map((id) => areaById(result.riskMap, id)?.name ?? id)
          : []
      const triggers = [...new Set(hunks.flatMap((h) => h.triggers))]
      if (areaNames.length > 0) why.push(areaNames.join(', '))
      if (triggers.length > 0) why.push(`content triggers: ${triggers.join(', ')}`)
      why.push(`${evidence(result, file)}, no mutation evidence (P0 has none)`)
      if (hunks.some((h) => h.removedCount > 0))
        why.push('deletes lines with no test shown to need them')
    } else {
      why.push(
        coverage?.notApplicable === 'not code'
          ? 'not code, so no test covers it'
          : `${evidence(result, file)} by unit tests`,
      )
    }
    const invariants = tier === 1 ? invariantsFor(result, hunks[0]) : []
    items.push({
      tier,
      weight: hunks.reduce((sum, h) => sum + h.added.length + h.removedCount, 0),
      evidenceRank: evidenceRank(coverage),
      text: `[tier ${tier}] ${file}:${ranges}. ${capitalise(why.join('; '))}.${invariants.length > 0 ? ` Check: ${invariants.join(' ')}` : ''}`,
    })
  }
  return items
}

/** Tier 2/3 code no passing test fully ran, and tier 2 files tests can't cover at all. Tier 3 prose and tests may be read only. */
function needsALook(tier: Tier, coverage: ChangedLineCoverage | undefined): boolean {
  if (coverage?.notApplicable) return tier === 2 && coverage.notApplicable === 'not code'
  return !coverage || coverage.executable === 0 || coverage.covered < coverage.executable
}

function callerItems(result: ReviewResult): LookAtItem[] {
  return result.callers.map((caller) => ({
    tier: caller.tier,
    weight: caller.lines.length,
    evidenceRank: 0,
    text: `[tier ${caller.tier}] ${caller.file}:${compressLines(caller.lines)}. Unchanged caller of ${caller.symbols.map((s) => `\`${s}\``).join(', ')} from ${caller.of}; check it still works with the change.`,
  }))
}

function invariantsFor(result: ReviewResult, hunk: TieredHunk): string[] {
  if (hunk.pathTier !== 1) return []
  return hunk.areas.flatMap((id) => areaById(result.riskMap, id)?.invariants ?? [])
}

function coverageTable(result: ReviewResult): string {
  const rows = result.hunks.map((hunk) => {
    const record = hunkRecord(result, hunk)
    return `| ${hunk.file}:${hunk.newStart}-${hunk.newEnd} | ${hunk.tier} | ${record.check} | ${record.how} |`
  })
  for (const caller of result.callers) {
    rows.push(
      `| caller ${caller.file}:${compressLines(caller.lines)} | ${caller.tier} | none | not checked in P0 |`,
    )
  }
  if (rows.length === 0) return 'No changed hunks.'
  return ['| Hunk or caller | Tier | Check | How |', '|---|---|---|---|', ...rows].join('\n')
}

/** P0's coverage record: `executed` when a passing test ran every changed executable line of the hunk. */
function hunkRecord(result: ReviewResult, hunk: TieredHunk): { check: string; how: string } {
  const coverage = result.coverage.find((c) => c.file === hunk.file)
  if (hunk.addedLines.length === 0)
    return { check: 'none', how: hunk.removedCount > 0 ? 'deleted lines only' : 'no changed lines' }
  if (coverage?.notApplicable) return { check: 'none', how: coverage.notApplicable }
  if (!coverage) return { check: 'none', how: 'no coverage run' }
  // coverage is only read from unit runs that passed, so a covered line was run by a passing test
  const covered = hunk.addedLines.filter((line) => coverage.coveredLines.includes(line))
  const uncovered = hunk.addedLines.filter((line) => coverage.uncoveredLines.includes(line))
  if (uncovered.length > 0)
    return { check: 'none', how: `lines ${compressLines(uncovered)} not run by any passing test` }
  if (covered.length > 0) return { check: 'executed', how: 'v8 coverage of passing unit tests' }
  return { check: 'none', how: 'no executable changed lines' }
}

function mechanicalChecks(result: ReviewResult): string {
  const parts = result.checks.map((check) => {
    if (check.status === 'passed') return `${check.label} ✓`
    if (check.status === 'failed') return `${check.label} ✗`
    return `${check.label} ${check.status === 'not-run' ? 'not run' : check.status} (${check.reason})`
  })
  if (parts.length === 0) parts.push('no package checks apply')
  else if (result.checksNode) parts.push(`on Node ${result.checksNode}`)
  parts.push(result.treeChanges.length > 0 ? 'tree changed ✗' : 'tree unchanged ✓')
  parts.push(
    result.mapGaps.length > 0
      ? `risk map incomplete ✗ (${result.mapGaps.length} files)`
      : 'risk map complete ✓',
  )
  const failed = result.checks.filter((c) => c.outputTail)
  const details = failed.map(
    (check) =>
      `<details><summary>${check.label} output (last lines)</summary>\n\n\`\`\`\n${check.outputTail}\n\`\`\`\n\n</details>`,
  )
  return [parts.join(' · '), ...details].join('\n\n')
}

function gates(result: ReviewResult): string {
  const tier1 = result.hunks.filter((h) => h.tier === 1)
  const unrecorded =
    result.hunks.filter((h) => hunkRecord(result, h).check === 'none').length +
    result.callers.length +
    result.hunks.filter((h) => h.removedCount > 0).length
  const list: [boolean, string][] = [
    [
      result.checks.every((c) => c.status === 'passed') && result.treeChanges.length === 0,
      'mechanical checks ran on the head SHA, passed first time and left the tree unchanged',
    ],
    [result.workItem?.found === true, 'linked work item found and loaded'],
    [
      unrecorded === 0,
      `every hunk, one-hop caller and deleted line has a coverage record${unrecorded ? ` (${unrecorded} without)` : ''}`,
    ],
    [
      tier1.length === 0,
      `every tier 1 hunk has mutation evidence${tier1.length ? ` (${tier1.length} tier 1 hunks, none mutated in P0)` : ''}`,
    ],
    [
      !tier1.some((h) => h.removedCount > 0),
      'no tier 1 deletion lacks a test that fails without it',
    ],
    [true, 'no candidate dropped without refutation evidence (no model stage in P0)'],
    [!result.size.overLimit && !result.stopped, 'within the size limit and the time ceiling'],
    [false, 'phase P0 never allows clear'],
  ]
  const passed = list.filter(([ok]) => ok).length
  return [
    `${passed} of ${list.length} passed.`,
    '',
    ...list.map(([ok, text], i) => `${i + 1}. ${ok ? '✓' : '✗'} ${text}`),
  ].join('\n')
}

function footer(result: ReviewResult): string {
  const minutes = (result.durationMs / 60_000).toFixed(1)
  const lines = [
    `_pr-review ${PHASE}: deterministic stage only, no model verdict. Took ${minutes} min._`,
  ]
  if (result.stopped)
    lines.push(`Not checked: ${result.stopped.notChecked.join(', ') || 'nothing listed'}.`)
  return lines.join('\n')
}

function evidence(result: ReviewResult, file: string): string {
  const coverage = result.coverage.find((c) => c.file === file)
  if (!coverage || coverage.notApplicable) return 'no coverage'
  if (coverage.executable === 0) return 'no executable changed lines'
  if (coverage.covered === coverage.executable) return 'executed'
  if (coverage.covered === 0) return 'not executed'
  return `executed ${coverage.covered}/${coverage.executable} lines`
}

function evidenceRank(coverage: ChangedLineCoverage | undefined): number {
  if (!coverage || coverage.notApplicable || coverage.covered === 0) return 0
  return coverage.covered === coverage.executable ? 2 : 1
}

/** [3, 4, 5, 9] → "3-5,9" */
export function compressLines(lines: number[]): string {
  const sorted = [...new Set(lines)].sort((a, b) => a - b)
  const ranges: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    while (sorted[i + 1] === sorted[i] + 1) i++
    ranges.push(start === sorted[i] ? `${start}` : `${start}-${sorted[i]}`)
  }
  return ranges.join(',')
}

function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
