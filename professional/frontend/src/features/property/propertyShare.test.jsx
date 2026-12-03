/**
 * A listing's shared address, /property/:reference: the preview signed out, sign-in that
 * comes back to the same address, the full listing signed in, not-found for anything the
 * server does not answer; and the seller's Copy Property Link / Share Property.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { anAccount, installFakeServer } from '../../test/fakeServer.js'
import { location, renderApp, signedInAs, signedOut } from '../../test/renderApp.jsx'
import { afterSignInPath, propertyReturnPath } from '../../shared/auth/accountPaths.js'
import { OWNER, ownerDashboardServer } from '../owner/ownerTestData.js'

const FIND = { timeout: 15000 }
const BUILDER = anAccount({ id: '0190a8b2-4c1e-7aa0-9f00-0000000000b9', role: 'BUILDER', email: 'ravi@example.in' })
const SUPPLIER = anAccount({ id: '0190a8b2-4c1e-7aa0-9f00-0000000000d9', role: 'SUPPLIER', email: 'stores@example.in' })
const ENGINEER = anAccount({ id: '0190a8b2-4c1e-7aa0-9f00-0000000000e9', role: 'ENGINEER', email: 'eng@example.in' })
const PASSWORD_LOGIN = { 'GET /auth/phone/config': { data: { enabled: false, login: false, dial_code: '+91', digits: 10 } } }

async function signInWithPassword(user, email, password) {
  await user.type(await screen.findByPlaceholderText('you@example.com', {}, FIND), email)
  await user.type(screen.getByPlaceholderText('Enter your password'), password)
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}
const REFERENCE = 'SE-03EDEUJH1'
const SHARE_URL = `https://crewnbuild.example/property/${REFERENCE}`

// What the server's public preview carries: no id, address, pincode or seller.
const PREVIEW = {
  property_reference: REFERENCE,
  share_url: SHARE_URL,
  title: 'Lake view villa',
  description: 'Corner plot, east facing.',
  property_type: 'APARTMENT',
  listing_type: 'SALE',
  status: 'LISTED',
  city: 'Bengaluru',
  state: 'Karnataka',
  country: 'India',
  price: 9500000,
  is_negotiable: true,
  bedrooms: 3,
  bathrooms: 2,
  photos: [`/property-listings/public/${REFERENCE}/photos/0`],
}

const FULL = {
  ...PREVIEW,
  id: '0190a8b2-4c1e-7aa0-9f00-0000000000f1',
  reference_code: '03EDEUJH1',
  property_reference: 'BY-03EDEUJH1',
  seller_id: '0190a8b2-4c1e-7aa0-9f00-0000000000e1',
  images: [],
  seller_name: 'Ravi',
  seller_role: 'OWNER',
  // As the server answers a buyer before an accepted enquiry: no address, pincode,
  // phone or e-mail at all.
  can_view_contact: false,
}
// After the seller accepted this buyer's enquiry.
const ACCEPTED = { ...FULL, can_view_contact: true, address: '4 Lake Road', pincode: '560038', seller_phone: '9876500001', seller_email: 'ravi@example.in' }

afterEach(() => vi.restoreAllMocks())

describe('the shared property address', () => {
  it('shows the preview signed out, and View Full Property Details signs in and comes back here', async () => {
    const user = userEvent.setup()
    const server = installFakeServer({ [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW } })
    renderApp(`/property/${REFERENCE}`, { auth: signedOut })

    expect(await screen.findByRole('heading', { name: 'Lake view villa' }, FIND)).toBeInTheDocument()
    expect(screen.getByText('Bengaluru, Karnataka')).toBeInTheDocument()
    expect(screen.queryByText(/4 Lake Road/)).not.toBeInTheDocument()
    // Only the public call: nothing that needs a session.
    expect(server.calls(`GET /property-listings/reference/${REFERENCE}`)).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: /View Full Property Details/ }))
    await waitFor(() => expect(location.current.pathname).toBe('/login'))
    expect(location.current.state).toEqual({ returnTo: `/property/${REFERENCE}` })
  })

  it('opens the full listing signed in, under the detail rules', async () => {
    installFakeServer(ownerDashboardServer({
      [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW },
      [`GET /property-listings/reference/${REFERENCE}`]: { data: FULL },
    }))
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(OWNER) })
    const panel = await screen.findByRole('dialog', {}, FIND)
    // City and state only; the exact place and the contact wait for an accepted enquiry.
    expect(within(panel).getByText('Bengaluru, Karnataka')).toBeInTheDocument()
    expect(within(panel).queryByText(/4 Lake Road|560038|9876500001/)).not.toBeInTheDocument()
    expect(within(panel).getByText(/Contact details are shared once/)).toBeInTheDocument()
  })

  it('shows the exact address and contact once the server sends them (an accepted enquiry)', async () => {
    installFakeServer(ownerDashboardServer({
      [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW },
      [`GET /property-listings/reference/${REFERENCE}`]: { data: ACCEPTED },
    }))
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(OWNER) })
    const panel = await screen.findByRole('dialog', {}, FIND)
    expect(within(panel).getByText('4 Lake Road, Bengaluru, Karnataka, 560038')).toBeInTheDocument()
    expect(within(panel).getByText(/9876500001/)).toBeInTheDocument()
  })

  it('is the not-found page for a reference the server does not answer for', async () => {
    installFakeServer({ 'GET /property-listings/public/SE-000000000': { status: 404, data: { detail: 'Property listing not found' } } })
    renderApp('/property/SE-000000000', { auth: signedOut })
    expect(await screen.findByText('Error 404', {}, FIND)).toBeInTheDocument()
    expect(location.current.pathname).toBe('/property/SE-000000000')
  })

  it('returns only to a same-site path after sign-in, and to a property only for House Owners and Builders', () => {
    expect(afterSignInPath(OWNER, `/property/${REFERENCE}`)).toBe(`/property/${REFERENCE}`)
    expect(afterSignInPath(BUILDER, `/property/${REFERENCE}`)).toBe(`/property/${REFERENCE}`)
    for (const outside of ['//evil.example/x', 'https://evil.example', 'javascript:alert(1)']) {
      expect(afterSignInPath(OWNER, outside)).toBe('/owner')
    }
    expect(afterSignInPath(SUPPLIER, `/property/${REFERENCE}`)).toBe('/supplier')
    expect(propertyReturnPath(SUPPLIER, `/property/${REFERENCE}`)).toBe('')
    expect(propertyReturnPath(ENGINEER, `/property/${REFERENCE}`)).toBe('')
    expect(propertyReturnPath(OWNER, '/owner/projects')).toBe('')
    // A non-property way back is unchanged for every role.
    expect(afterSignInPath(SUPPLIER, '/supplier/orders')).toBe('/supplier/orders')
  })
})

describe('signing in or up from a shared property', () => {
  const withReturn = (path) => ({ pathname: path, state: { returnTo: `/property/${REFERENCE}` } })
  const server = (account, extra = {}) => installFakeServer(ownerDashboardServer({
    ...PASSWORD_LOGIN,
    'POST /auth/login': { data: { user: account, csrf_token: 'c' } },
    [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW },
    [`GET /property-listings/reference/${REFERENCE}`]: { data: FULL },
    ...extra,
  }))

  it.each([['House Owner', OWNER], ['Builder', BUILDER]])('a %s signs in and lands back on the property, in full', async (_name, account) => {
    const user = userEvent.setup()
    server(account)
    renderApp(withReturn('/login'), { auth: signedOut })
    await signInWithPassword(user, account.email, 'Secret#Pass123')
    await waitFor(() => expect(location.current.pathname).toBe(`/property/${REFERENCE}`))
    const panel = await screen.findByRole('dialog', {}, FIND)
    expect(within(panel).getByText('Bengaluru, Karnataka')).toBeInTheDocument()
  })

  it('a House Owner without a pincode goes through the pincode step, and Later opens the property', async () => {
    const user = userEvent.setup()
    server(anAccount({ pincode: '' }))
    renderApp(withReturn('/login'), { auth: signedOut })
    await signInWithPassword(user, 'asha@example.in', 'Secret#Pass123')
    await waitFor(() => expect(location.current.pathname).toBe('/pincode'))
    await user.click((await screen.findAllByRole('button', { name: 'Later' }, FIND))[0])
    await waitFor(() => expect(location.current.pathname).toBe(`/property/${REFERENCE}`))
  })

  it('Later without a shared property opens the dashboard, as before', async () => {
    const user = userEvent.setup()
    installFakeServer(ownerDashboardServer())
    renderApp('/pincode', { auth: signedInAs(anAccount({ pincode: '' })) })
    await user.click((await screen.findAllByRole('button', { name: 'Later' }, FIND))[0])
    await waitFor(() => expect(location.current.pathname).toBe('/owner'))
  })

  it('a Supplier signing in from a property link lands on the supplier dashboard, as before', async () => {
    const user = userEvent.setup()
    server(SUPPLIER)
    renderApp(withReturn('/login'), { auth: signedOut })
    await signInWithPassword(user, SUPPLIER.email, 'Secret#Pass123')
    await waitFor(() => expect(location.current.pathname).toMatch(/^\/supplier/))
  })

  it('Get Started opens sign-up, and the new House Owner comes back through the pincode step', async () => {
    const user = userEvent.setup()
    installFakeServer({
      'GET /auth/phone/config': { data: { enabled: true, login: true, dial_code: '+91', digits: 10 } },
      'POST /auth/phone/send-code': { data: { sent: true, expires_in_minutes: 5, resend_after_seconds: 30 } },
      'POST /auth/phone/verify-code': { data: { verification_token: 'phone-token' } },
      'POST /auth/signup': { data: { user: anAccount({ pincode: null }), csrf_token: 'csrf-new' } },
      [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW },
      [`GET /property-listings/reference/${REFERENCE}`]: { data: FULL },
    })
    renderApp(`/property/${REFERENCE}`, { auth: signedOut })
    await user.click(await screen.findByRole('button', { name: 'Get started' }, FIND))
    await waitFor(() => expect(location.current.pathname).toBe('/signup'))
    await user.type(await screen.findByPlaceholderText('Your name', {}, FIND), 'Asha Rao')
    await user.type(screen.getByPlaceholderText('10 digit mobile number'), '9876543210')
    await user.click(screen.getByRole('button', { name: /Send OTP on WhatsApp/ }))
    const digits = await screen.findAllByLabelText(/ \d$/)
    '482913'.split('').forEach((digit, index) => fireEvent.change(digits[index], { target: { value: digit } }))
    await user.click(screen.getByRole('button', { name: 'Verify OTP' }))
    await screen.findByText('Mobile number verified')
    await user.click(screen.getByRole('checkbox', { name: /^I agree to the Terms & Conditions/ }))
    await user.click(screen.getByRole('button', { name: /Create Account/ }))
    await waitFor(() => expect(location.current.pathname).toBe('/pincode'))
    expect(location.current.state).toEqual({ returnTo: `/property/${REFERENCE}` })
    await user.click((await screen.findAllByRole('button', { name: 'Later' }, FIND))[0])
    await waitFor(() => expect(location.current.pathname).toBe(`/property/${REFERENCE}`))
  })

  it('a signed-in Supplier sees the preview with no sign-in button (Buy & Sell is not theirs)', async () => {
    installFakeServer({
      [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW },
      [`GET /property-listings/reference/${REFERENCE}`]: { status: 403, data: { detail: 'Forbidden' } },
    })
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(SUPPLIER) })
    expect(await screen.findByText(/available to House Owner and Builder accounts/, {}, FIND)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /View Full Property Details/ })).not.toBeInTheDocument()
  })
})

describe("the seller's share actions", () => {
  it('copies the listing\'s one address from the open listing', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const mine = { ...FULL, property_reference: REFERENCE, seller_id: OWNER.id, status: 'DRAFT', can_view_contact: true }
    installFakeServer(ownerDashboardServer({
      'GET /property-listings': { data: { property_types: [], cities: [], listings: [] } },
      'GET /property-listings/mine': { data: [mine] },
      [`GET /property-listings/${mine.id}`]: { data: mine },
    }))
    renderApp('/owner/buy-sell?tab=sell', { auth: signedInAs(OWNER) })
    const cards = await screen.findByTestId('property-my-cards', {}, FIND)
    await user.click(within(cards).getByRole('button', { name: /View & Manage/ }))
    const share = await screen.findByTestId('property-share', {}, FIND)
    // A draft: the link is given, with a word that others see it once published.
    expect(within(share).getByText(/once the property is published/)).toBeInTheDocument()
    await user.click(within(share).getByRole('button', { name: /Copy Property Link/ }))
    expect(writeText).toHaveBeenCalledWith(SHARE_URL)
    expect(await within(share).findByText('Property link copied', { selector: 'button' })).toBeInTheDocument()
  })

  it('uses the device share sheet where there is one', async () => {
    const user = userEvent.setup()
    const share = vi.fn().mockResolvedValue()
    Object.defineProperty(navigator, 'share', { value: share, configurable: true })
    const mine = { ...FULL, property_reference: REFERENCE, seller_id: OWNER.id, can_view_contact: true }
    installFakeServer(ownerDashboardServer({
      'GET /property-listings': { data: { property_types: [], cities: [], listings: [] } },
      'GET /property-listings/mine': { data: [mine] },
      [`GET /property-listings/${mine.id}`]: { data: mine },
    }))
    try {
      renderApp('/owner/buy-sell?tab=sell', { auth: signedInAs(OWNER) })
      const cards = await screen.findByTestId('property-my-cards', {}, FIND)
      await user.click(within(cards).getByRole('button', { name: /View & Manage/ }))
      await user.click(await screen.findByRole('button', { name: /Share Property/ }, FIND))
      expect(share).toHaveBeenCalledWith({ title: 'Lake view villa', url: SHARE_URL })
    } finally {
      delete navigator.share
    }
  })
})

describe('an enquiry from the shared property page', () => {
  const REQUEST = `POST /property-listings/${FULL.id}/request`
  const page = (routes = {}) => installFakeServer(ownerDashboardServer({
    [`GET /property-listings/public/${REFERENCE}`]: { data: PREVIEW },
    [`GET /property-listings/reference/${REFERENCE}`]: { data: FULL },
    ...routes,
  }))

  it.each([['House Owner', OWNER], ['Builder', BUILDER]])('a %s sends it through the existing endpoint, only when asked', async (_name, account) => {
    const user = userEvent.setup()
    const server = page({ [REQUEST]: { data: { id: 'e1', status: 'pending', property_listing_id: FULL.id, receiver_id: FULL.seller_id } } })
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(account) })
    const panel = await screen.findByRole('dialog', {}, FIND)
    // Opening the link sends nothing.
    expect(server.calls(REQUEST)).toHaveLength(0)
    await user.type(within(panel).getByPlaceholderText('Your offer (optional)'), '9000000')
    await user.click(within(panel).getByRole('button', { name: /Send request/ }))
    expect(await within(panel).findByText('Request sent to the seller.')).toBeInTheDocument()
    expect(server.calls(REQUEST)).toHaveLength(1)
    expect(JSON.parse(server.calls(REQUEST)[0].data)).toEqual({ offer_amount: 9000000 })
    // The panel is read again afterwards, as in Buy & Sell.
    expect(server.calls(`GET /property-listings/reference/${REFERENCE}`).length).toBeGreaterThanOrEqual(2)
  })

  it('sends one request however fast it is pressed, and shows the server refusing a second', async () => {
    const user = userEvent.setup()
    let release
    const server = page({
      [REQUEST]: (_request, requests) => (requests.filter((r) => r.method === 'POST').length === 1
        ? new Promise((resolve) => { release = () => resolve({ data: { id: 'e1', status: 'pending' } }) })
        : { status: 409, data: { detail: 'Request already sent' } }),
    })
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(OWNER) })
    const panel = await screen.findByRole('dialog', {}, FIND)
    const send = within(panel).getByRole('button', { name: /Send request/ })
    await user.click(send)
    await waitFor(() => expect(send).toBeDisabled())
    await user.click(send)
    expect(server.calls(REQUEST)).toHaveLength(1)
    release()
    expect(await within(panel).findByText('Request sent to the seller.')).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: /Send request/ }))
    expect(await within(panel).findByText('Request already sent')).toBeInTheDocument()
    expect(server.calls(REQUEST)).toHaveLength(2)
  })

  it('asks for the profile first when it is incomplete, and sends nothing yet', async () => {
    const user = userEvent.setup()
    const server = page()
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs({ ...OWNER, profile_complete: false }) })
    const panel = await screen.findByRole('dialog', {}, FIND)
    await user.click(within(panel).getByRole('button', { name: /Send request/ }))
    await waitFor(() => expect(location.current.pathname).toBe('/complete-profile'))
    expect(location.current.state).toEqual({ returnTo: `/property/${REFERENCE}` })
    expect(server.calls(REQUEST)).toHaveLength(0)
  })

  it('is not offered to the seller on their own listing', async () => {
    page({ [`GET /property-listings/reference/${REFERENCE}`]: { data: { ...FULL, seller_id: OWNER.id, can_view_contact: true } } })
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(OWNER) })
    const panel = await screen.findByRole('dialog', {}, FIND)
    expect(within(panel).queryByRole('button', { name: /Send request/ })).not.toBeInTheDocument()
  })

  it.each([['Supplier', SUPPLIER], ['Site Engineer', ENGINEER]])('is not offered to a %s (the server refuses the full listing)', async (_name, account) => {
    const server = page({ [`GET /property-listings/reference/${REFERENCE}`]: { status: 403, data: { detail: 'ROLE_NOT_ALLOWED' } } })
    renderApp(`/property/${REFERENCE}`, { auth: signedInAs(account) })
    expect(await screen.findByText(/available to House Owner and Builder accounts/, {}, FIND)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Send request/ })).not.toBeInTheDocument()
    expect(server.calls(REQUEST)).toHaveLength(0)
  })

  it('is not offered signed out', async () => {
    page()
    renderApp(`/property/${REFERENCE}`, { auth: signedOut })
    await screen.findByRole('heading', { name: 'Lake view villa' }, FIND)
    expect(screen.queryByRole('button', { name: /Send request/ })).not.toBeInTheDocument()
  })
})

describe('Buy cards and the pincode', () => {
  const card = (extra = {}) => ({
    id: FULL.id, property_reference: 'BY-03EDEUJH1', title: 'Lake view villa', property_type: 'APARTMENT',
    listing_type: 'SALE', status: 'LISTED', locality: 'Indiranagar', city: 'Bengaluru', state: 'Karnataka',
    country: 'India', price: 9500000, bedrooms: 3, bathrooms: 2, images: [], ...extra,
  })

  it.each([
    ['without an accepted enquiry: the place and city only', card(), 'Indiranagar, Bengaluru'],
    ['once accepted: the pincode too', card({ pincode: '560038' }), 'Indiranagar, Bengaluru 560038'],
  ])('%s', async (_name, listing, place) => {
    installFakeServer(ownerDashboardServer({
      'GET /property-listings/search': { data: { total: 1, page: 1, page_size: 24, cities: ['Bengaluru'], listings: [listing] } },
    }))
    renderApp('/owner/buy-sell?searched=1&city=Bengaluru', { auth: signedInAs(OWNER) })
    const cards = await screen.findByTestId('property-feed-cards', {}, FIND)
    expect(within(cards).getByText(place)).toBeInTheDocument()
  })
})
