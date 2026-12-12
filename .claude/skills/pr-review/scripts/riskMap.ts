import { readFileSync } from 'node:fs'
import path from 'node:path'

export type Tier = 1 | 2 | 3

export interface RiskArea {
  id: string
  name: string
  tier: Tier
  paths: string[]
  /** globs carved out of `paths` */
  except?: string[]
  invariants: string[]
}

export interface ContentTrigger {
  id: string
  description: string
  pattern: string
  flags?: string
  /** which changed lines the pattern is matched against */
  side: 'added' | 'removed' | 'both'
  /** only apply to files matching these globs */
  files?: string[]
  /** skip test files */
  excludeTests?: boolean
  /** tier 1 areas whose deep finder reviews a hunk this trigger moved to tier 1 */
  areas?: string[]
}

/** Existing code that already breaks an invariant (ADR-0005). Only new or wider violations are reported. */
export interface KnownViolation {
  id: string
  /** the risk map area whose invariant it breaks */
  area: string
  invariant: string
  /** globs of the files that hold the violation */
  paths: string[]
  detail: string
  /** the work item that will fix it */
  workItem: string | null
}

export interface RiskMap {
  version: number
  defaultTier: Tier
  areas: RiskArea[]
  contentTriggers: ContentTrigger[]
  /** files content triggers never apply to: prose, and the reviewer's own code, which names every trigger */
  triggerExempt: string[]
  testGlobs: string[]
  sizeExcluded: string[]
  sizeLimit: number
  knownViolations: KnownViolation[]
}

export const RISK_MAP_PATH = path.join(import.meta.dirname, '..', 'risk-map.json')

export function loadRiskMap(file = RISK_MAP_PATH): RiskMap {
  return JSON.parse(readFileSync(file, 'utf8')) as RiskMap
}

/**
 * The tier of a file: the highest tier (lowest number) of every area that matches it.
 * Test files count as tier 3 unless they sit in a tier 1 area: weakening a tier 1 test is a tier 1 risk.
 */
export function tierForPath(file: string, riskMap: RiskMap): { tier: Tier; areas: string[] } {
  let matching = riskMap.areas.filter((area) => areaMatches(area, file))
  if (matching.length === 0) return { tier: riskMap.defaultTier, areas: [] }
  if (isTestFile(file, riskMap) && !matching.some((area) => area.tier === 1)) {
    matching = matching.filter((area) => area.tier === 3)
  }
  const tier = Math.min(...matching.map((area) => area.tier)) as Tier
  return { tier, areas: matching.filter((area) => area.tier === tier).map((area) => area.id) }
}

function areaMatches(area: RiskArea, file: string): boolean {
  return matchesAny(file, area.paths) && !matchesAny(file, area.except ?? [])
}

/** Files that no area glob matches. The map is complete when this is empty for `git ls-files`. */
export function unmatchedPaths(files: string[], riskMap: RiskMap): string[] {
  return files.filter((file) => !riskMap.areas.some((area) => areaMatches(area, file)))
}

export function isTestFile(file: string, riskMap: RiskMap): boolean {
  return matchesAny(file, riskMap.testGlobs)
}

export function matchesAny(file: string, globs: string[]): boolean {
  return globs.some((glob) => globToRegExp(glob).test(file))
}

const globCache = new Map<string, RegExp>()

/**
 * `**` spans folders, `*` and `?` stay inside one path segment. Unlike Node's matchesGlob,
 * dotfiles and dot folders match like any other name (`.env.dev`, `.github/`).
 */
export function globToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob)
  if (cached) return cached
  let source = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*' && glob[i + 1] === '*') {
      const followedBySlash = glob[i + 2] === '/'
      source += followedBySlash ? '(?:.*/)?' : '.*'
      i += followedBySlash ? 2 : 1
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  const regExp = new RegExp(`^${source}$`)
  globCache.set(glob, regExp)
  return regExp
}

export function areaById(riskMap: RiskMap, id: string): RiskArea | undefined {
  return riskMap.areas.find((area) => area.id === id)
}
