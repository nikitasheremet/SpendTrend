/**
 * Map completeness (PRD R3): fails when a tracked file matches no risk map glob.
 *
 *   npx tsx .claude/skills/pr-review/scripts/checkMap.ts
 */
import { git } from './git'
import { loadRiskMap, unmatchedPaths } from './riskMap'

const files = git(['ls-files'], process.cwd()).split('\n').filter(Boolean)
const unmatched = unmatchedPaths(files, loadRiskMap())
if (unmatched.length > 0) {
  console.error(
    `${unmatched.length} tracked files match no glob in risk-map.json (they default to tier 2):`,
  )
  for (const file of unmatched) console.error(`  ${file}`)
  process.exit(1)
}
console.log(`Risk map covers all ${files.length} tracked files.`)
