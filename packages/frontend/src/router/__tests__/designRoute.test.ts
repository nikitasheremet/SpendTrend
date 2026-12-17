import { DESIGN_PATH } from '../paths'

// `npm run dev` runs in 'development'; production builds run in 'production' and the
// dev site's build:dev in 'dev'. Only local dev mode gets the design catalogue.
describe('design catalogue route', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('exists in local dev mode', async () => {
    const router = await loadRouterInMode('development')
    expect(router.resolve(DESIGN_PATH).matched).toHaveLength(1)
  })

  it.each(['production', 'dev'])('does not exist in %s mode', async (mode) => {
    const router = await loadRouterInMode(mode)
    expect(router.resolve(DESIGN_PATH).matched).toHaveLength(0)
  })
})

async function loadRouterInMode(mode: string) {
  vi.stubEnv('MODE', mode)
  vi.resetModules()
  return (await import('..')).default
}
