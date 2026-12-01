import { render, screen, within } from '@testing-library/vue'
import userEvent from '@testing-library/user-event'
import DesignCatalogueView from '../DesignCatalogueView.vue'
import { readDesignTokens } from '@/assets/designTokens'

const tokens = readDesignTokens()

describe('DesignCatalogueView', () => {
  it('shows a swatch for every colour token', () => {
    render(DesignCatalogueView)
    const colours = screen.getByRole('region', { name: 'Colours' })
    for (const colour of tokens.colours) {
      expect(within(colours).getByText(colour.name)).toBeInTheDocument()
    }
  })

  it('shows every step of the type scale', () => {
    render(DesignCatalogueView)
    const typeScale = screen.getByRole('region', { name: 'Type scale' })
    for (const step of tokens.typeScale) {
      expect(within(typeScale).getByText(`text-${step.name}`)).toBeInTheDocument()
    }
  })

  it('shows every radius and shadow step', () => {
    render(DesignCatalogueView)
    const shapes = screen.getByRole('region', { name: 'Radius and elevation' })
    for (const radius of tokens.radii) {
      expect(within(shapes).getByText(`rounded-${radius.name}`)).toBeInTheDocument()
    }
    for (const shadow of tokens.shadows) {
      expect(within(shapes).getByText(`shadow-${shadow.name}`)).toBeInTheDocument()
    }
  })

  it('previews in light by default and switches only the preview to dark', async () => {
    const user = userEvent.setup()
    render(DesignCatalogueView)
    const preview = screen.getByRole('region', { name: 'Catalogue preview' })
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    expect(preview).toHaveAttribute('data-theme', 'light')

    await user.click(screen.getByRole('radio', { name: 'Dark' }))

    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(preview).toHaveAttribute('data-theme', 'dark')
    expect(document.documentElement).not.toHaveAttribute('data-theme')
  })

  it('has a section for each design-system component', () => {
    render(DesignCatalogueView)
    const button = screen.getByRole('region', { name: 'Button' })
    for (const label of ['Primary', 'Secondary', 'Text', 'Empty']) {
      expect(within(button).getByRole('button', { name: label })).toBeInTheDocument()
    }
  })
})
