/**
 * The Buy tab's search (BuySearchPanel): the city and up to three locality chips, the
 * suggestion list by keyboard, Search writing the address, the filters and sort, the
 * results and paging, Back, and the Get Owner Details dialog in each of its states.
 * The House Owner and the Builder see the same screen.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { installFakeServer } from '../../test/fakeServer.js'
import { history, location, renderApp, signedInAs } from '../../test/renderApp.jsx'
import { OWNER, ownerDashboardServer } from '../owner/ownerTestData.js'
import { BUILDER, builderDashboardServer } from '../builder/builderTestData.js'

const FIND = { timeout: 15000 }

const card = (n, extra = {}) => ({
  id: `0190a8b2-4c1e-7aa0-9f00-0000000001f${n}`,
  property_reference: `BY-03EDEUJH${n}`,
  title: `Flat ${n}`,
  property_type: 'APARTMENT',
  listing_type: 'SALE',
  status: 'LISTED',
  locality: 'Madhapur',
  city: 'Hyderabad',
  state: 'Telangana',
  pincode: '500081',
  country: 'India',
  price: 6000000,
  is_negotiable: false,
  built_up_area: 1200,
  carpet_area: 0,
  bedrooms: 2,
  bathrooms: 2,
  cover_image_url: null,
  images: [],
  ...extra,
})

const SUGGESTIONS = [
  { locality: 'Madhapur', city: 'Hyderabad', pincode: '500081', label: 'Madhapur, Hyderabad, Telangana 500081' },
  { locality: 'Madhavaram', city: 'Hyderabad', pincode: '500072', label: 'Madhavaram, Hyderabad, Telangana 500072' },
]

/** A server answering the search with `listings`, and the localities with SUGGESTIONS
    (or none for text that matches nothing). */
function server(overrides = {}, { listings = [card(1)], total, base = ownerDashboardServer } = {}) {
  return installFakeServer(base({
    'GET /property-listings/search': { data: { listings, total: total ?? listings.length, page: 1, page_size: 24, cities: ['Bengaluru', 'Hyderabad'] } },
    'GET /property-listings/localities': (request) => {
      const text = String(request.params?.get?.('q') || '').toLowerCase()
      const found = SUGGESTIONS.concat([
        { locality: 'Kondapur', city: 'Hyderabad', pincode: '500084', label: 'Kondapur, Hyderabad 500084' },
        { locality: 'Gachibowli', city: 'Hyderabad', pincode: '500032', label: 'Gachibowli, Hyderabad 500032' },
      ]).filter((item) => item.locality.toLowerCase().includes(text))
      return { data: { suggestions: found, india_post: 'ok' } }
    },
    ...overrides,
  }))
}

const lastSearch = (fake) => {
  const calls = fake.calls('GET /property-listings/search')
  return calls[calls.length - 1]?.params
}

const box = () => screen.findByRole('combobox', { name: 'Search up to 3 localities, societies or landmarks' }, FIND)

async function addPlace(user, text, name) {
  const input = await box()
  await user.type(input, text)
  const option = await screen.findByRole('option', { name: new RegExp(name) }, FIND)
  await user.click(option)
}

describe('Buy search', () => {
  it('suggests places while typing and adds one by keyboard', async () => {
    const user = userEvent.setup()
    const fake = server()
    renderApp('/owner/buy-sell', { auth: signedInAs(OWNER) })
    expect(await screen.findByText('Find a property to buy', {}, FIND)).toBeInTheDocument()

    const input = await box()
    await user.type(input, 'm')
    // One letter asks nothing.
    expect(fake.calls('GET /property-listings/localities')).toHaveLength(0)
    await user.type(input, 'adh')
    const list = await screen.findByRole('listbox', { name: 'Matching places' }, FIND)
    // "Searching…" first, then the places.
    expect(await within(list).findAllByRole('option', {}, FIND)).toHaveLength(2)
    expect(input).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{ArrowDown}{ArrowDown}')
    const options = within(list).getAllByRole('option')
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id)
    await user.keyboard('{ArrowUp}{Enter}')

    const chips = screen.getByRole('list', { name: 'Chosen localities' })
    expect(within(chips).getByText('Madhapur')).toBeInTheDocument()
    expect(input).toHaveValue('')
    // The place's city was brought along, since none was chosen.
    expect(screen.getByTestId('buy-city')).toHaveValue('Hyderabad')

    // Escape closes the list without choosing.
    await user.type(input, 'kon')
    await screen.findByRole('option', { name: /Kondapur/ }, FIND)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(within(chips).queryByText('Kondapur')).not.toBeInTheDocument()
  })

  it('allows at most three localities, each removable', async () => {
    const user = userEvent.setup()
    server()
    renderApp('/owner/buy-sell', { auth: signedInAs(OWNER) })
    await addPlace(user, 'madh', 'Madhapur')
    await addPlace(user, 'kond', 'Kondapur')
    await addPlace(user, 'gach', 'Gachibowli')

    const input = await box()
    expect(input).toBeDisabled()
    expect(input).toHaveAttribute('placeholder', 'You have chosen 3 places. Remove one to add another.')
    const chips = screen.getByRole('list', { name: 'Chosen localities' })
    expect(within(chips).getAllByRole('listitem')).toHaveLength(3)

    await user.click(screen.getByRole('button', { name: 'Remove Kondapur' }))
    expect(within(chips).getAllByRole('listitem')).toHaveLength(2)
    expect(input).toBeEnabled()
    // Backspace on the empty box removes the last chip.
    await user.click(input)
    await user.keyboard('{Backspace}')
    expect(within(chips).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Madhapur'])
  })

  it('searches the chosen city and localities, and Back returns to the previous search', async () => {
    const user = userEvent.setup()
    const fake = server()
    renderApp('/owner/buy-sell', { auth: signedInAs(OWNER) })
    await addPlace(user, 'madh', 'Madhapur')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    const cards = await screen.findByTestId('property-feed-cards', {}, FIND)
    expect(location.current.pathname).toBe('/owner/buy-sell')
    const words = new URLSearchParams(location.current.search)
    // The chip keeps the place's pincode, in the address and in the search.
    expect([words.get('searched'), words.get('city'), words.getAll('loc')]).toEqual(['1', 'Hyderabad', ['Madhapur|500081']])
    await waitFor(() => expect(lastSearch(fake).getAll('localities')).toEqual(['Madhapur|500081']))
    expect(lastSearch(fake).get('city')).toBe('Hyderabad')
    expect(screen.getByRole('heading', { name: '1 property found' })).toBeInTheDocument()

    // The card: price, price per sq ft (6,000,000 / 1,200 = 5,000), area, BHK, baths, type, ID.
    const [first] = within(cards).getAllByRole('article')
    expect(first).toHaveTextContent('Flat 1')
    expect(first).toHaveTextContent('Madhapur, Hyderabad 500081')
    expect(first).toHaveTextContent(/5,000\s*\/ sq ft/)
    expect(first).toHaveTextContent('1,200 sq ft')
    expect(first).toHaveTextContent('2 BHK')
    expect(first).toHaveTextContent('2 Bath')
    expect(first).toHaveTextContent('Apartment')
    expect(first).toHaveTextContent('BY-03EDEUJH1')
    expect(within(first).getByRole('button', { name: 'Get Owner Details' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '2 BHK' }))
    await waitFor(() => expect(new URLSearchParams(location.current.search).getAll('bhk')).toEqual(['2']))
    act(() => history.back())
    await waitFor(() => expect(new URLSearchParams(location.current.search).getAll('bhk')).toEqual([]))
    expect(new URLSearchParams(location.current.search).getAll('loc')).toEqual(['Madhapur|500081'])
  })

  it('applies the filters and the sort, and Reset clears the filters only', async () => {
    const user = userEvent.setup()
    const fake = server()
    renderApp('/owner/buy-sell?searched=1&city=Hyderabad&loc=Madhapur', { auth: signedInAs(OWNER) })
    await screen.findByTestId('property-feed-cards', {}, FIND)
    const filters = screen.getByTestId('buy-filters')

    await user.click(within(filters).getByRole('button', { name: '3 BHK' }))
    await user.click(within(filters).getByRole('button', { name: '4+ BHK' }))
    await waitFor(() => expect(lastSearch(fake).getAll('bhk')).toEqual(['3', '4+']))
    expect(within(filters).getByRole('button', { name: '3 BHK' })).toHaveAttribute('aria-pressed', 'true')

    await user.type(within(filters).getByLabelText('Minimum'), '3000000')
    await user.type(within(filters).getByLabelText('Maximum'), '9000000{Enter}')
    await waitFor(() => expect([lastSearch(fake).get('min_price'), lastSearch(fake).get('max_price')]).toEqual(['3000000', '9000000']))

    await user.selectOptions(within(filters).getByRole('combobox', { name: 'Property type' }), 'VILLA')
    await user.selectOptions(within(filters).getByRole('combobox', { name: 'Furnishing' }), 'SEMI_FURNISHED')
    await user.selectOptions(within(filters).getByRole('combobox', { name: 'Facing' }), 'EAST')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'price_asc')
    await waitFor(() => {
      const params = lastSearch(fake)
      expect([params.get('property_type'), params.get('furnishing'), params.get('facing'), params.get('sort')])
        .toEqual(['VILLA', 'SEMI_FURNISHED', 'EAST', 'price_asc'])
    })

    // A reversed range is explained and not sent.
    const searchesBefore = fake.calls('GET /property-listings/search').length
    const minimum = within(filters).getByLabelText('Minimum')
    await user.clear(minimum)
    await user.type(minimum, '99999999{Enter}')
    expect(within(filters).getByRole('alert')).toHaveTextContent('The minimum is above the maximum.')
    expect(fake.calls('GET /property-listings/search')).toHaveLength(searchesBefore)

    await user.click(within(filters).getByRole('button', { name: 'Reset' }))
    await waitFor(() => {
      const params = lastSearch(fake)
      expect(params.getAll('bhk')).toEqual([])
      expect(params.get('property_type')).toBeNull()
      expect(params.getAll('localities')).toEqual(['Madhapur'])
      expect(params.get('sort')).toBe('price_asc')
    })
  })

  it('shows an empty state when nothing matches, and pages through many results', async () => {
    const user = userEvent.setup()
    const fake = server({}, { listings: [], total: 0 })
    renderApp('/owner/buy-sell?searched=1&city=Hyderabad', { auth: signedInAs(OWNER) })
    expect(await screen.findByText('No properties match this search', {}, FIND)).toBeInTheDocument()

    fake.route('GET /property-listings/search', (request) => ({
      data: { listings: [card(1)], total: 30, page: Number(request.params.get('page') || 1), page_size: 24, cities: [] },
    }))
    await user.click(screen.getByRole('button', { name: '1 BHK' }))
    expect(await screen.findByText('Page 1 of 2', {}, FIND)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Previous/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: /Next/ }))
    await waitFor(() => expect(lastSearch(fake).get('page')).toBe('2'))
    expect(await screen.findByText('Page 2 of 2', {}, FIND)).toBeInTheDocument()
  })

  it('lists the major cities and listing cities once each, the account city first', async () => {
    installFakeServer(ownerDashboardServer({
      'GET /property-listings/search': { data: { listings: [], total: 0, cities: ['Bangalore', 'Tirupati', 'Hyderabad', 'Vizag'] } },
      'GET /property-listings/localities': { data: { india_post: 'ok', suggestions: [{ locality: 'MVP Colony', city: 'Vizag', pincode: '530017', label: 'MVP Colony, Vizag 530017' }] } },
    }))
    // OWNER's saved location is Bengaluru.
    renderApp('/owner/buy-sell', { auth: signedInAs(OWNER) })
    const select = await screen.findByTestId('buy-city', {}, FIND)
    await waitFor(() => expect(within(select).getAllByRole('option').map((option) => option.value)).toContain('Tirupati'))
    const names = within(select).getAllByRole('option').map((option) => option.textContent)
    expect(names.slice(0, 2)).toEqual(['All cities', 'Bengaluru'])
    for (const city of ['Hyderabad', 'Mumbai', 'Warangal', 'Karimnagar', 'Visakhapatnam', 'Tirupati']) {
      expect(names.filter((name) => name === city)).toHaveLength(1)
    }
    // The other spellings are not listed again.
    expect(names).not.toContain('Bangalore')
    expect(names).not.toContain('Vizag')
    const rest = names.slice(2)
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })))

    // A place from a listing whose city reads "Vizag" selects Visakhapatnam.
    const user = userEvent.setup()
    await user.type(await box(), 'mvp')
    await user.click(await screen.findByRole('option', { name: /MVP Colony/ }, FIND))
    expect(select).toHaveValue('Visakhapatnam')
  })

  it('reads an old spelling in the address as the one city', async () => {
    server()
    renderApp('/owner/buy-sell?searched=1&city=Bangalore', { auth: signedInAs(OWNER) })
    expect(await screen.findByTestId('buy-city', {}, FIND)).toHaveValue('Bengaluru')
  })

  it('offers India Post places, and says so gently when India Post cannot be reached', async () => {
    const user = userEvent.setup()
    let indiaPost = 'ok'
    const fake = server({
      'GET /property-listings/localities': () => ({
        data: {
          india_post: indiaPost,
          suggestions: [
            { locality: 'Madhapur', city: 'Hyderabad', state: 'Telangana', pincode: '500081', label: 'Madhapur, Hyderabad, Telangana 500081', source: 'listing' },
            ...(indiaPost === 'ok'
              ? [{ locality: 'Madhura Nagar', city: 'Hyderabad', state: 'Telangana', pincode: '500038', label: 'Madhura Nagar, Hyderabad, Telangana 500038', source: 'india_post' }]
              : []),
          ],
        },
      }),
    })
    renderApp('/owner/buy-sell', { auth: signedInAs(OWNER) })
    const input = await box()
    await user.type(input, 'madh')
    const list = await screen.findByRole('listbox', { name: 'Matching places' }, FIND)
    expect((await within(list).findAllByRole('option', {}, FIND)).map((option) => option.textContent))
      .toEqual(['MadhapurMadhapur, Hyderabad, Telangana 500081', 'Madhura NagarMadhura Nagar, Hyderabad, Telangana 500038'])
    expect(screen.queryByTestId('india-post-note')).not.toBeInTheDocument()

    // An India Post place becomes a chip with its pincode, and Search sends both.
    await user.click(within(list).getByRole('option', { name: /Madhura Nagar/ }))
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(lastSearch(fake).getAll('localities')).toEqual(['Madhura Nagar|500038']))
    expect(new URLSearchParams(location.current.search).getAll('loc')).toEqual(['Madhura Nagar|500038'])

    // India Post down: the listed places still come, with a short note; nothing breaks.
    indiaPost = 'unavailable'
    await user.type(await box(), 'madh')
    expect(await screen.findByTestId('india-post-note', {}, FIND))
      .toHaveTextContent('Showing places from listed properties only. More places could not be loaded just now.')
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1)
  })

  it('shows each card with its own place, its city under one name, and its pincode', async () => {
    server({}, { listings: [card(1, { title: 'Manuu flat', locality: 'Manuu', city: 'Hyderabad City', pincode: '500032' }), card(2, { locality: null, pincode: null })] })
    renderApp('/owner/buy-sell?searched=1&city=Hyderabad&loc=Gachibowli%7C500032', { auth: signedInAs(OWNER) })
    const cards = await screen.findByTestId('property-feed-cards', {}, FIND)
    const [manuu, bare] = within(cards).getAllByRole('article')
    expect(manuu).toHaveTextContent('Manuu, Hyderabad 500032')
    expect(manuu).not.toHaveTextContent('Hyderabad City')
    expect(bare).toHaveTextContent('Hyderabad')
    expect(bare).not.toHaveTextContent('null')
  })

  it('reads a chip with a pincode from the address', async () => {
    const fake = server()
    renderApp('/owner/buy-sell?searched=1&city=Hyderabad&loc=Kothaguda%7C500084&loc=Madhapur', { auth: signedInAs(OWNER) })
    await screen.findByTestId('property-feed-cards', {}, FIND)
    await waitFor(() => expect(lastSearch(fake).getAll('localities')).toEqual(['Kothaguda|500084', 'Madhapur']))
    const chips = screen.getByRole('list', { name: 'Chosen localities' })
    expect(within(chips).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Kothaguda', 'Madhapur'])
    expect(within(chips).getByTitle('Kothaguda 500084')).toBeInTheDocument()
  })

  it('is the same screen for a Builder', async () => {
    server({}, { base: builderDashboardServer })
    renderApp('/contractor/buy-sell?tab=buy&searched=1', { auth: signedInAs(BUILDER) })
    const cards = await screen.findByTestId('property-feed-cards', {}, FIND)
    expect(within(cards).getByRole('button', { name: 'Get Owner Details' })).toBeInTheDocument()
  })
})

describe('Get Owner Details', () => {
  const open = async (user, reply) => {
    const fake = server({ [`POST /property-listings/${card(1).id}/owner-contact`]: reply })
    renderApp('/owner/buy-sell?searched=1', { auth: signedInAs(OWNER) })
    const cards = await screen.findByTestId('property-feed-cards', {}, FIND)
    await user.click(within(cards).getByRole('button', { name: 'Get Owner Details' }))
    const dialog = await screen.findByRole('dialog', { name: 'Get Owner Details' }, FIND)
    return { fake, dialog }
  }

  it('asks for the account number, then shows the owner with a call link', async () => {
    const user = userEvent.setup()
    const { fake, dialog } = await open(user, {
      data: { listing_id: card(1).id, property_reference: 'BY-03EDEUJH1', owner_name: 'Ravi', owner_phone: '9876500001' },
    })
    const field = within(dialog).getByLabelText('Your mobile number')
    // Filled in from the account, and focused.
    expect(field).toHaveValue(OWNER.phone)
    expect(field).toHaveFocus()
    expect(within(dialog).queryByTestId('owner-phone')).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Confirm and show' }))
    const call = await within(dialog).findByTestId('owner-phone', {}, FIND)
    expect(call).toHaveAttribute('href', 'tel:+919876500001')
    expect(call).toHaveTextContent('Call +91 9876500001')
    expect(within(dialog).getByText('Ravi')).toBeInTheDocument()
    const [sent] = fake.calls(`POST /property-listings/${card(1).id}/owner-contact`)
    expect(JSON.parse(sent.data)).toEqual({ phone: OWNER.phone })
    // Neither number reaches the address.
    expect(location.current.search).not.toMatch(/987/)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Get Owner Details' })).not.toBeInTheDocument()
  })

  it('checks the number before sending it', async () => {
    const user = userEvent.setup()
    const { fake, dialog } = await open(user, { data: {} })
    const field = within(dialog).getByLabelText('Your mobile number')
    await user.clear(field)
    await user.type(field, '12345')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm and show' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a valid 10-digit Indian mobile number.')
    expect(fake.calls(`POST /property-listings/${card(1).id}/owner-contact`)).toHaveLength(0)
  })

  it.each([
    [400, 'Enter the mobile number on your account', 'This is not the mobile number on your account. Enter that number.'],
    [400, 'Add your mobile number in Profile Settings first', 'Your account has no mobile number. Add one in Profile Settings first.'],
    [429, 'You have asked for many owner details. Please try again later.', 'You have asked for many owner details. Please try again later.'],
    [404, 'Property listing not found', 'This property is no longer available.'],
    [500, 'Internal Server Error', "Could not get the owner's details. Please try again."],
  ])('explains a %i refusal (%s)', async (status, detail, message) => {
    const user = userEvent.setup()
    const { dialog } = await open(user, { status, data: { detail } })
    await user.click(within(dialog).getByRole('button', { name: 'Confirm and show' }))
    expect(await within(dialog).findByRole('alert', {}, FIND)).toHaveTextContent(message)
    expect(within(dialog).queryByTestId('owner-phone')).not.toBeInTheDocument()
  })
})
