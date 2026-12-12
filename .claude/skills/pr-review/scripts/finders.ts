import { areaById, type KnownViolation, type RiskArea, type RiskMap, type Tier } from './riskMap'
import type { TieredHunk } from './tiering'

/** One finder pass (PRD R5.1): the combined pass over the whole PR, or a deep pass over one tier 1 area. */
export interface FinderPlan {
  id: string
  kind: 'combined' | 'deep'
  /** the tier 1 area a deep finder checks */
  area?: RiskArea
  hunks: TieredHunk[]
  /** baseline entries the finder should not re-report unless the PR widens them */
  knownViolations: KnownViolation[]
}

/** A possible problem from a finder. Nobody has confirmed it yet. */
export interface Candidate {
  /** c1, c2, … in the order finders reported them */
  id: string
  finder: string
  file: string
  line: number
  endLine: number
  /** the hunk tier at those lines, raised (never lowered) by the finder */
  tier: Tier
  summary: string
  /** concrete input or state, and the wrong result it leads to */
  failureScenario: string
  invariant?: string
  /** a hash of the head lines it points at, so an `ack` lapses when they change */
  contentKey?: string
}

/**
 * The finders a PR gets: one combined pass, plus one deep pass per tier 1 area touched, in risk map
 * order. A hunk a content trigger moved to tier 1 goes to the trigger's areas. Over the size limit,
 * only tier 1 is reviewed (PRD R7), so the combined pass is skipped.
 */
export function planFinders(
  hunks: TieredHunk[],
  riskMap: RiskMap,
  options: { tooLarge?: boolean } = {},
): FinderPlan[] {
  const plans: FinderPlan[] = []
  if (!options.tooLarge && hunks.length > 0) {
    plans.push({
      id: 'combined',
      kind: 'combined',
      hunks,
      knownViolations: riskMap.knownViolations,
    })
  }
  for (const area of riskMap.areas.filter((a) => a.tier === 1)) {
    const areaHunks = hunks.filter((h) => tier1AreasOf(h, riskMap).includes(area.id))
    if (areaHunks.length === 0) continue
    plans.push({
      id: `deep-${area.id}`,
      kind: 'deep',
      area,
      hunks: areaHunks,
      knownViolations: riskMap.knownViolations.filter((v) => v.area === area.id),
    })
  }
  return plans
}

/** The tier 1 areas whose deep finder reviews a hunk: its path areas, and its content triggers' areas. */
export function tier1AreasOf(hunk: TieredHunk, riskMap: RiskMap): string[] {
  if (hunk.tier !== 1) return []
  const fromPath = hunk.pathTier === 1 ? hunk.areas : []
  const fromTriggers = hunk.triggers.flatMap(
    (id) => riskMap.contentTriggers.find((t) => t.id === id)?.areas ?? [],
  )
  return [...new Set([...fromPath, ...fromTriggers])].filter(
    (id) => areaById(riskMap, id)?.tier === 1,
  )
}
