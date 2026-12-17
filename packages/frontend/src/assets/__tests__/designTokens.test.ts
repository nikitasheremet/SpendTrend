import { readDesignTokens } from '../designTokens'

const FIXTURE = `
@theme {
  /* Surfaces */
  --background-color-page: light-dark(#f6f7f5, #121413);
  --color-accent: light-dark(#4b6a52, #9dbba2);
  --text-color-muted: light-dark(#4d544f, #b3bab4);

  --text-title: 1.5rem;
  --text-title--line-height: 2rem;
  --text-title--font-weight: 600;
  --text-caption: 0.75rem;
  --text-caption--line-height: 1rem;
  --text-caption--font-weight: 500;

  --radius-sm: 0.25rem;
  --radius-lg: 0.5rem;

  --shadow-raised:
    0 1px 2px light-dark(#1014110f, #00000066);
  --spacing-nav: 60px;
}
`

describe('readDesignTokens', () => {
  it('reads each colour token with its light and dark value and its utility name', () => {
    expect(readDesignTokens(FIXTURE).colours).toEqual([
      { name: '--background-color-page', utility: 'bg-page', light: '#f6f7f5', dark: '#121413' },
      { name: '--color-accent', utility: 'accent', light: '#4b6a52', dark: '#9dbba2' },
      { name: '--text-color-muted', utility: 'text-muted', light: '#4d544f', dark: '#b3bab4' },
    ])
  })

  it('reads the type scale in order, with line height and weight', () => {
    expect(readDesignTokens(FIXTURE).typeScale).toEqual([
      { name: 'title', size: '1.5rem', lineHeight: '2rem', fontWeight: '600' },
      { name: 'caption', size: '0.75rem', lineHeight: '1rem', fontWeight: '500' },
    ])
  })

  it('reads radius and shadow steps by name', () => {
    const tokens = readDesignTokens(FIXTURE)
    expect(tokens.radii).toEqual([
      { name: 'sm', value: '0.25rem' },
      { name: 'lg', value: '0.5rem' },
    ])
    expect(tokens.shadows.map((s) => s.name)).toEqual(['raised'])
  })

  it('reads hyphenated type steps without their sub-properties', () => {
    const css = `@theme {
      --text-body-lg: 1.125rem;
      --text-body-lg--line-height: 1.75rem;
      --text-body-lg--font-weight: 400;
    }`
    expect(readDesignTokens(css).typeScale).toEqual([
      { name: 'body-lg', size: '1.125rem', lineHeight: '1.75rem', fontWeight: '400' },
    ])
  })

  it('reads only the @theme block, not overrides elsewhere in the file', () => {
    const css = `@theme { --radius-md: 0.375rem; }
      @media (prefers-contrast: more) { :root { --radius-md: 0; } }`
    expect(readDesignTokens(css).radii).toEqual([{ name: 'md', value: '0.375rem' }])
  })

  it('reads the real token file', () => {
    const tokens = readDesignTokens()
    expect(tokens.colours.map((c) => c.utility)).toContain('bg-surface')
    expect(tokens.typeScale.map((t) => t.name)).toEqual([
      'display',
      'title',
      'heading',
      'body',
      'small',
      'caption',
    ])
  })
})
