/**
 * Buy & Sell listings (the market feed and the seller's own) render the shared
 * CardGrid of ListCards: one anatomy and one size for every card.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedInAs } from '../../test/renderApp.jsx'
import { expectUniformCards } from '../../test/cards.js'
import { OWNER, ownerDashboardServer } from '../owner/ownerTestData.js'
import { BUILDER, builderDashboardServer } from '../builder/builderTestData.js'

const FIND = { timeout: 15000 }

const listing = (n, extra = {}) => ({
  id: `0190a8b2-4c1e-7aa0-9f00-0000000000f${n}`,
  // The short Property ID as the backend returns it to a buyer.
  reference_code: `03EDEUJH${n}`,
  property_reference: `BY-03EDEUJH${n}`,
  title: `Listing ${n}`,
  property_type: 'APARTMENT',
  listing_type: 'SALE',
  status: 'LISTED',
  price: 9500000 + n,
  city: 'Bengaluru',
  pincode: '560038',
  bedrooms: 2,
  area_sqft: 1100,
  image_urls: [],
  is_mine: false,
  created_at: '2026-11-03T10:00:00+05:30',
  ...extra,
})

describe('Buy & Sell cards', () => {
  it('lists the published properties as uniform cards', async () => {
    installFakeServer(ownerDashboardServer({
      'GET /property-listings/search': { data: { total: 2, page: 1, page_size: 24, cities: [], listings: [
        listing(1),
        listing(2, { title: 'A very long listing title that would otherwise push the card wider than the others', is_negotiable: true }),
      ] } },
    }))
    renderApp('/owner/buy-sell?searched=1', { auth: signedInAs(OWNER) })
    const cards = expectUniformCards(await screen.findByTestId('property-feed-cards', {}, FIND))
    expect(cards).toHaveLength(2)
    cards.forEach((card) => expect(within(card).getByRole('button', { name: /Get Owner Details/ })).toBeInTheDocument())
  })

  it("lists the seller's own properties as uniform cards with their status", async () => {
    installFakeServer(ownerDashboardServer({
      'GET /property-listings': { data: { property_types: [], cities: [], listings: [] } },
      'GET /property-listings/mine': { data: [
        listing(1, { is_mine: true, seller_id: OWNER.id }),
        listing(2, { is_mine: true, seller_id: OWNER.id, status: 'DRAFT' }),
      ] },
    }))
    renderApp('/owner/buy-sell?tab=sell', { auth: signedInAs(OWNER) })
    const cards = expectUniformCards(await screen.findByTestId('property-my-cards', {}, FIND))
    expect(cards).toHaveLength(2)
    cards.forEach((card) => expect(within(card).getByRole('button', { name: /View & Manage/ })).toBeInTheDocument())
    expect(within(cards[1]).getByText('Draft')).toBeInTheDocument()
  })

  it("shows each listing's backend Property ID on the Buy cards and in the detail panel, and copies it whole", async () => {
    const user = userEvent.setup()
    // After userEvent.setup(), which installs its own clipboard stub.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const first = listing(1)
    installFakeServer(ownerDashboardServer({
      'GET /property-listings/search': { data: { total: 2, cities: [], listings: [first, listing(2)] } },
      [`GET /property-listings/${first.id}`]: { data: { ...first, images: [] } },
    }))
    renderApp('/owner/buy-sell?searched=1', { auth: signedInAs(OWNER) })
    const cards = expectUniformCards(await screen.findByTestId('property-feed-cards', {}, FIND))
    cards.forEach((card, index) => {
      const id = within(card).getByTestId('property-id')
      expect(id).toHaveTextContent(`Property ID${listing(index + 1).property_reference}`)
      // Cut on a card if it ever had to be, never widening it, whole as the tooltip.
      expect(within(id).getByTitle(listing(index + 1).property_reference)).toHaveClass('truncate')
      // The UUID key is not what is shown.
      expect(card).not.toHaveTextContent(listing(index + 1).id)
    })

    // Copying from a card copies the full ID and does not open the card.
    await user.click(within(cards[0]).getByRole('button', { name: 'Copy property ID' }))
    expect(writeText).toHaveBeenLastCalledWith('BY-03EDEUJH1')
    expect(within(cards[0]).getByRole('button', { name: 'Property ID copied' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // The detail panel shows the same ID, wrapping rather than cut.
    // The card's title is its keyboard target and opens the same detail panel.
    await user.click(within(cards[0]).getByRole('button', { name: 'Listing 1' }))
    const dialog = await screen.findByRole('dialog', {}, FIND)
    const detailId = within(dialog).getByTestId('property-id')
    expect(within(detailId).getByTitle('BY-03EDEUJH1')).toHaveClass('break-all')
    await user.click(within(detailId).getByRole('button', { name: 'Copy property ID' }))
    expect(writeText).toHaveBeenLastCalledWith('BY-03EDEUJH1')
    writeText.mockRestore()
  })

  it("shows the seller's SE- Property ID on their own (My Listings) cards", async () => {
    const mine = (n, extra = {}) => listing(n, { is_mine: true, seller_id: OWNER.id, property_reference: `SE-03EDEUJH${n}`, ...extra })
    installFakeServer(ownerDashboardServer({
      'GET /property-listings': { data: { property_types: [], cities: [], listings: [] } },
      'GET /property-listings/mine': { data: [mine(1), mine(2, { status: 'DRAFT' })] },
    }))
    renderApp('/owner/buy-sell?tab=sell', { auth: signedInAs(OWNER) })
    const cards = expectUniformCards(await screen.findByTestId('property-my-cards', {}, FIND))
    await waitFor(() => cards.forEach((card, index) => {
      expect(within(card).getByTitle(`SE-03EDEUJH${index + 1}`)).toBeInTheDocument()
    }))
  })

  it('shows no Property ID for a listing the API returned without one', async () => {
    installFakeServer(ownerDashboardServer({
      'GET /property-listings/search': { data: { total: 1, cities: [], listings: [listing(1, { reference_code: undefined, property_reference: undefined })] } },
    }))
    renderApp('/owner/buy-sell?searched=1', { auth: signedInAs(OWNER) })
    const cards = await screen.findByTestId('property-feed-cards', {}, FIND)
    expect(within(cards).queryByTestId('property-id')).not.toBeInTheDocument()
  })

  it("gives the House Owner's own cards Add photos beside View & Manage, opening the same panel; market cards have none", async () => {
    const user = userEvent.setup()
    installFakeServer(ownerDashboardServer({
      'GET /property-listings': { data: { property_types: [], cities: [], listings: [listing(3)] } },
      'GET /property-listings/mine': { data: [listing(1, { is_mine: true, seller_id: OWNER.id })] },
    }))
    renderApp('/owner/buy-sell?tab=sell', { auth: signedInAs(OWNER) })
    const [card] = expectUniformCards(await screen.findByTestId('property-my-cards', {}, FIND))
    // The compact layout: the photo sits in the header beside the title.
    expect(card.querySelector('[data-card-part="header"] > [data-card-part="avatar"]')).not.toBeNull()
    expect(within(card).getByText('Bengaluru - 560038')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: /Add photos/ }))
    expect(await screen.findByRole('dialog', {}, FIND)).toBeInTheDocument()
  })

  it("shows the House Owner's market cards with Get Owner Details only (no Add photos)", async () => {
    // The Buy tab is the search screen (BuySearchPanel); its cards are the Buy cards.
    installFakeServer(ownerDashboardServer({
      'GET /property-listings/search': { data: { total: 1, page: 1, page_size: 24, cities: [], listings: [listing(1)] } },
    }))
    renderApp('/owner/buy-sell?searched=1', { auth: signedInAs(OWNER) })
    const [card] = expectUniformCards(await screen.findByTestId('property-feed-cards', {}, FIND))
    expect(within(card).getByRole('button', { name: /Get Owner Details/ })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /Add photos/ })).toBeNull()
  })
})

describe("the Builder's Buy & Sell, the same as the House Owner's", () => {
  it('gives the Builder the same compact Sell cards: photo beside the title, every chip whole, Add photos', async () => {
    const user = userEvent.setup()
    installFakeServer(builderDashboardServer({
      'GET /property-listings/mine': { data: [listing(1, { is_mine: true, seller_id: BUILDER.id, bathrooms: 3, is_negotiable: true })] },
    }))
    renderApp('/contractor/buy-sell?tab=sell', { auth: signedInAs(BUILDER) })
    const [card] = expectUniformCards(await screen.findByTestId('property-my-cards', {}, FIND))
    expect(card.querySelector('[data-card-part="header"] > [data-card-part="avatar"]')).not.toBeNull()
    // The chips wrap rather than being cut, as on the House Owner's cards.
    expect(card.querySelector('[data-card-part="chips"]').className).toMatch(/flex-wrap/)
    expect(within(card).getByText('For sale')).toBeInTheDocument()
    expect(within(card).getByText('3 Bath')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: /Add photos/ }))
    expect(await screen.findByRole('dialog', {}, FIND)).toBeInTheDocument()
  })

  it('gives the Builder the same compact Buy cards and filter panel', async () => {
    installFakeServer(builderDashboardServer({
      'GET /property-listings/search': { data: { total: 1, page: 1, page_size: 24, cities: [], listings: [listing(1)] } },
    }))
    renderApp('/contractor/buy-sell?tab=buy&searched=1', { auth: signedInAs(BUILDER) })
    const grid = await screen.findByTestId('property-feed-cards', {}, FIND)
    const [card] = expectUniformCards(grid)
    expect(within(card).getByRole('button', { name: /Get Owner Details/ })).toBeInTheDocument()
    // The compact sizes wrap the Buy tab exactly as on the House Owner's page.
    expect(grid.closest('[class*="data-card-part=photo"]')).not.toBeNull()
    expect(screen.getByTestId('buy-filters').className).toMatch(/\bp-3\b/)
  })
})
