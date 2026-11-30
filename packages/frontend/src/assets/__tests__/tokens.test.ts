import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Read from disk: Vitest stubs CSS imports, ?raw included.
const css = readFileSync(resolve(__dirname, '../tokens.css'), 'utf8')

// The PRD (Requirements 2) lists the semantic colours. Each is a CSS variable whose
// Tailwind namespace decides its utilities: --background-color-surface → bg-surface,
// --text-color-muted → text-muted, --color-positive → bg/text/border-positive.
const SEMANTIC_COLOUR_TOKENS = [
  '--background-color-page',
  '--background-color-surface',
  '--background-color-raised',
  '--background-color-overlay',
  '--border-color-default',
  '--border-color-strong',
  '--text-color-default',
  '--text-color-muted',
  '--text-color-subtle',
  '--text-color-on-accent',
  '--color-accent',
  '--color-accent-hover',
  '--color-accent-subtle',
  '--color-focus',
  '--color-positive',
  '--color-positive-subtle',
  '--color-negative',
  '--color-negative-subtle',
  '--color-warning',
  '--color-warning-subtle',
  '--color-info',
  '--color-info-subtle',
]

const TEXT_AA = 4.5
const NON_TEXT_AA = 3

const BACKGROUNDS = [
  '--background-color-page',
  '--background-color-surface',
  '--background-color-raised',
]
const STATUSES = ['positive', 'negative', 'warning', 'info']

// [foreground, background, minimum ratio]
const PAIRS: [string, string, number][] = [
  ...BACKGROUNDS.flatMap((bg) => [
    ['--text-color-default', bg, TEXT_AA] as [string, string, number],
    ['--text-color-muted', bg, TEXT_AA] as [string, string, number],
    ['--text-color-subtle', bg, TEXT_AA] as [string, string, number],
    ['--color-accent', bg, TEXT_AA] as [string, string, number],
    ['--color-focus', bg, NON_TEXT_AA] as [string, string, number],
    ['--border-color-strong', bg, NON_TEXT_AA] as [string, string, number],
    ...STATUSES.map((s) => [`--color-${s}`, bg, TEXT_AA] as [string, string, number]),
  ]),
  ['--text-color-on-accent', '--color-accent', TEXT_AA],
  ['--text-color-on-accent', '--color-accent-hover', TEXT_AA],
  ['--text-color-default', '--color-accent-subtle', TEXT_AA],
  ['--color-accent', '--color-accent-subtle', TEXT_AA],
  ...STATUSES.flatMap((s) => [
    [`--color-${s}`, `--color-${s}-subtle`, TEXT_AA] as [string, string, number],
    ['--text-color-default', `--color-${s}-subtle`, TEXT_AA] as [string, string, number],
  ]),
]

const themes = readThemes()

describe('design tokens', () => {
  it.each(SEMANTIC_COLOUR_TOKENS)('%s has a light and a dark value', (token) => {
    expect(themes.light[token]).toBeDefined()
    expect(themes.dark[token]).toBeDefined()
  })

  describe.each(['light', 'dark'] as const)('%s theme', (theme) => {
    it.each(PAIRS)('%s on %s meets %s:1', (fg, bg, min) => {
      expect(contrast(themes[theme][fg], themes[theme][bg])).toBeGreaterThanOrEqual(min)
    })
  })

  it('positive stays distinct from the sage accent', () => {
    for (const theme of ['light', 'dark'] as const) {
      expect(
        hueDistance(themes[theme]['--color-positive'], themes[theme]['--color-accent']),
      ).toBeGreaterThan(20)
    }
  })
})

function readThemes() {
  const light: Record<string, string> = {}
  const dark: Record<string, string> = {}
  for (const [, name, lightValue, darkValue] of css.matchAll(
    /(--[\w-]+):\s*light-dark\(\s*(#[0-9a-f]{6,8})\s*,\s*(#[0-9a-f]{6,8})\s*\)/gi,
  )) {
    light[name] = lightValue
    dark[name] = darkValue
  }
  return { light, dark }
}

function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function hueDistance(a: string, b: string) {
  const d = Math.abs(hue(a) - hue(b))
  return Math.min(d, 360 - d)
}

function hue(hex: string) {
  const [r, g, b] = rgb(hex).map((c) => c / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}

function rgb(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}
