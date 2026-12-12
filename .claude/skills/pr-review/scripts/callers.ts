import path from 'node:path'
import ts from 'typescript'
import type { Tier } from './riskMap'
import type { TieredHunk } from './tiering'

export interface Repo {
  files: string[]
  /** contents at the head SHA, or undefined when the file doesn't exist there */
  read(file: string): string | undefined
}

export interface Caller {
  /** the unchanged file that uses a changed export */
  file: string
  /** where it uses it (the import line if the name is never used again) */
  lines: number[]
  symbols: string[]
  /** the changed file it depends on */
  of: string
  tier: Tier
}

const ALL = '*'
const CODE = /\.(ts|vue)$/
const TEST = /(__tests__|__mocks__)\/|\.(test|spec)\.ts$|\/e2e\//

const ALIASES: [string, string][] = [
  ['@/', 'packages/frontend/src/'],
  ['@contracts/', 'contracts/'],
  ['@gateway/', 'packages/frontend/src/gateway/'],
  ['@types/', 'packages/frontend/src/types/'],
]

/**
 * Unchanged, non-test code that imports a changed exported symbol, one hop away.
 * Each caller takes the highest tier of the hunks that changed what it uses.
 */
export function findOneHopCallers(hunks: TieredHunk[], repo: Repo): Caller[] {
  const changedFiles = new Set(hunks.map((hunk) => hunk.file))
  const changedSymbols = changedSymbolsByModule(hunks, repo)
  addBarrels(changedSymbols, repo)

  const callers: Caller[] = []
  for (const file of repo.files) {
    if (changedFiles.has(file) || !CODE.test(file) || TEST.test(file)) continue
    const source = repo.read(file)
    if (!source) continue
    for (const imported of importsOf(file, source)) {
      const changed = changedSymbols.get(imported.module)
      if (!changed) continue
      const used = imported.names.filter(
        (name) =>
          changed.symbols.has(ALL) || changed.symbols.has(name.imported) || name.imported === ALL,
      )
      if (used.length === 0) continue
      callers.push({
        file,
        lines: usageLines(
          source,
          used.map((name) => name.local),
          imported.line,
        ),
        symbols: used.map((name) => (name.imported === ALL ? name.local : name.imported)),
        of: changed.origin,
        tier: changed.tier,
      })
    }
  }
  return callers
}

interface ChangedModule {
  symbols: Set<string>
  tier: Tier
  /** the changed file, also for a barrel that re-exports it */
  origin: string
}

/** key: module path without extension */
function changedSymbolsByModule(hunks: TieredHunk[], repo: Repo): Map<string, ChangedModule> {
  const result = new Map<string, ChangedModule>()
  for (const hunk of hunks) {
    if (!CODE.test(hunk.file) || TEST.test(hunk.file)) continue
    const key = moduleKey(hunk.file)
    const entry = result.get(key) ?? {
      symbols: new Set<string>(),
      tier: hunk.tier,
      origin: hunk.file,
    }
    entry.tier = Math.min(entry.tier, hunk.tier) as Tier
    for (const symbol of symbolsTouchedBy(hunk, repo)) entry.symbols.add(symbol)
    result.set(key, entry)
  }
  return result
}

function symbolsTouchedBy(hunk: TieredHunk, repo: Repo): string[] {
  const source = repo.read(hunk.file)
  if (hunk.status === 'deleted' || source === undefined || hunk.file.endsWith('.vue')) return [ALL]
  const exports = exportedDeclarations(hunk.file, source)
  const touched = exports.filter((decl) => decl.start <= hunk.newEnd && decl.end >= hunk.newStart)
  // a change outside every export (imports, a private helper) can change any of them
  return touched.length > 0 ? touched.map((decl) => decl.name) : [ALL]
}

function exportedDeclarations(
  file: string,
  source: string,
): { name: string; start: number; end: number }[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const lineOf = (pos: number) => sourceFile.getLineAndCharacterOfPosition(pos).line + 1
  const result: { name: string; start: number; end: number }[] = []
  for (const statement of sourceFile.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
    const exported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    const isDefault = modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    const range = { start: lineOf(statement.getStart()), end: lineOf(statement.getEnd()) }
    if (ts.isExportAssignment(statement)) result.push({ name: 'default', ...range })
    if (!exported) continue
    if (isDefault) result.push({ name: 'default', ...range })
    else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) result.push({ name: decl.name.text, ...range })
      }
    } else if (
      'name' in statement &&
      statement.name &&
      ts.isIdentifier(statement.name as ts.Node)
    ) {
      result.push({ name: (statement.name as ts.Identifier).text, ...range })
    }
  }
  return result
}

/** A barrel (`export * from './x'` or `export { a } from './x'`) exposes what changed in x. */
function addBarrels(changed: Map<string, ChangedModule>, repo: Repo): void {
  for (const file of repo.files) {
    if (!file.endsWith('.ts') || TEST.test(file)) continue
    const source = repo.read(file)
    if (!source || !source.includes('export')) continue
    for (const match of source.matchAll(
      /export\s+(?:type\s+)?(\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g,
    )) {
      const target = changed.get(resolveModule(file, match[2]) ?? '')
      if (!target) continue
      const key = moduleKey(file)
      const existing = changed.get(key)
      if (existing) existing.symbols.forEach((s) => target.symbols.add(s))
      changed.set(key, { ...target, symbols: new Set(target.symbols) })
    }
  }
}

interface ImportedName {
  imported: string
  local: string
}

function importsOf(
  file: string,
  source: string,
): { module: string; names: ImportedName[]; line: number }[] {
  const result: { module: string; names: ImportedName[]; line: number }[] = []
  for (const match of source.matchAll(
    /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g,
  )) {
    const module = resolveModule(file, match[2])
    if (!module) continue
    const line = source.slice(0, match.index).split('\n').length
    result.push({ module, names: parseClause(match[1]), line })
  }
  for (const match of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const module = resolveModule(file, match[1])
    if (!module) continue
    const line = source.slice(0, match.index).split('\n').length
    result.push({ module, names: [{ imported: 'default', local: 'default' }], line })
  }
  return result
}

function parseClause(clause: string): ImportedName[] {
  const names: ImportedName[] = []
  const braces = /\{([^}]*)\}/.exec(clause)
  if (braces) {
    for (const part of braces[1].split(',')) {
      const [imported, local] = part
        .replace(/^\s*type\s+/, '')
        .trim()
        .split(/\s+as\s+/)
      if (imported) names.push({ imported, local: local ?? imported })
    }
  }
  const rest = clause
    .replace(/\{[^}]*\}/, '')
    .trim()
    .replace(/,$/, '')
    .trim()
  const namespace = /\*\s+as\s+(\w+)/.exec(rest)
  if (namespace) names.push({ imported: ALL, local: namespace[1] })
  else if (/^\w+/.test(rest)) names.push({ imported: 'default', local: /^\w+/.exec(rest)![0] })
  return names
}

function resolveModule(importer: string, specifier: string): string | undefined {
  let resolved: string | undefined
  if (specifier.startsWith('.')) resolved = path.posix.join(path.posix.dirname(importer), specifier)
  for (const [alias, target] of ALIASES) {
    if (specifier.startsWith(alias)) resolved = target + specifier.slice(alias.length)
  }
  return resolved === undefined ? undefined : moduleKey(resolved)
}

/** a module path without its extension, with `/index` folded into the folder */
function moduleKey(file: string): string {
  return file.replace(/\.(ts|vue|js)$/, '').replace(/\/index$/, '')
}

function usageLines(source: string, locals: string[], importLine: number): number[] {
  const pattern = new RegExp(`\\b(${locals.map(escapeRegExp).join('|')})\\b`)
  const lines = source
    .split('\n')
    .map((text, i) => ({ text, line: i + 1 }))
    .filter(
      ({ text, line }) => line !== importLine && pattern.test(text) && !/^\s*import\s/.test(text),
    )
    .map(({ line }) => line)
  return lines.length > 0 ? lines : [importLine]
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
