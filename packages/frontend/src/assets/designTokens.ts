import tokensCss from './tokens.css?raw'

export interface ColourToken {
  name: string
  /** The utility it gives, e.g. `bg-page`. `--color-*` tokens give `bg-`, `text-` and `border-`, so this is the bare name. */
  utility: string
  light: string
  dark: string
}

export interface TypeStep {
  name: string
  size: string
  lineHeight: string
  fontWeight: string
}

export interface NamedValue {
  name: string
  value: string
}

export interface DesignTokens {
  colours: ColourToken[]
  typeScale: TypeStep[]
  radii: NamedValue[]
  shadows: NamedValue[]
}

const COLOUR_NAMESPACES: [prefix: string, utilityPrefix: string][] = [
  ['--background-color-', 'bg-'],
  ['--text-color-', 'text-'],
  ['--border-color-', 'border-'],
  ['--color-', ''],
]

/** Reads the design tokens out of `tokens.css`, so the catalogue shows new tokens without code changes. */
export function readDesignTokens(css: string = tokensCss): DesignTokens {
  const declarations = readDeclarations(css)
  return {
    colours: readColours(declarations),
    typeScale: readTypeScale(declarations),
    radii: readNamed(declarations, '--radius-'),
    shadows: readNamed(declarations, '--shadow-'),
  }
}

function readDeclarations(css: string): Map<string, string> {
  const themeBlock = readThemeBlock(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  const declarations = new Map<string, string>()
  for (const [, name, value] of themeBlock.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    declarations.set(name, value.trim().replace(/\s+/g, ' '))
  }
  return declarations
}

/** The body of the first `@theme` block. Overrides elsewhere (media queries, themes) aren't tokens. */
function readThemeBlock(css: string): string {
  const open = css.indexOf('{', css.indexOf('@theme'))
  if (css.indexOf('@theme') < 0 || open < 0) return ''
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i)
  }
  return css.slice(open + 1)
}

function readColours(declarations: Map<string, string>): ColourToken[] {
  const colours: ColourToken[] = []
  for (const [name, value] of declarations) {
    const namespace = COLOUR_NAMESPACES.find(([prefix]) => name.startsWith(prefix))
    const values = value.match(/^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/)
    if (!namespace || !values) continue
    const [prefix, utilityPrefix] = namespace
    colours.push({
      name,
      utility: utilityPrefix + name.slice(prefix.length),
      light: values[1],
      dark: values[2],
    })
  }
  return colours
}

function readTypeScale(declarations: Map<string, string>): TypeStep[] {
  return (
    [...declarations]
      // Steps may be hyphenated (body-lg). Sub-properties (--line-height) contain `--`, so they don't match.
      .filter(([name]) => /^--text-(?!color-)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
      .map(([name, size]) => ({
        name: name.slice('--text-'.length),
        size,
        lineHeight: declarations.get(`${name}--line-height`) ?? '',
        fontWeight: declarations.get(`${name}--font-weight`) ?? '',
      }))
  )
}

function readNamed(declarations: Map<string, string>, prefix: string): NamedValue[] {
  return [...declarations]
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, value]) => ({ name: name.slice(prefix.length), value }))
}
