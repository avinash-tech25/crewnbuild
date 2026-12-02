import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { anAccount, installFakeServer } from '../../test/fakeServer.js'
import { location, renderApp, signedInAs, signedOut } from '../../test/renderApp.jsx'
import {
  BUILDER,
  OWNER_ID,
  PROJECT_ID,
  REQUEST_ID,
  aPortfolio,
  anOwnerLead,
  anOwnerRequest,
  builderDashboardServer,
} from './builderTestData.js'

const FIND = { timeout: 15000 }
const SECTIONS = ['/contractor', '/contractor/projects', '/contractor/portfolio', '/contractor/subscription', '/contractor/requests',
  '/contractor/my-site-engineers', '/contractor/find-clients', '/contractor/buy-sell', '/contractor/product-catalog',
  '/contractor/messages', '/contractor/profile-settings']

function openBuilder(path, routes = {}, account = BUILDER) {
  const server = installFakeServer(builderDashboardServer(routes))
  const view = renderApp(path, { auth: signedInAs(account) })
  return { server, ...view }
}

describe('Builder dashboard: access', () => {
  it.each(SECTIONS)('%s asks a signed-out visitor to sign in first', async (path) => {
    installFakeServer({ 'GET /auth/phone/config': { data: { enabled: false, login: false } } })
    renderApp(path, { auth: signedOut })
    await waitFor(() => expect(location.current.pathname).toBe('/login'))
    expect(location.current.state).toEqual({ returnTo: path })
  })

  it.each([
    ['OWNER', {}, '/owner'],
    ['SUPPLIER', {}, '/supplier'],
    ['ENGINEER', { engineer_profile: { specialization: 'Site Engineer' } }, '/engineer'],
    ['MANAGER', {}, '/admin'],
  ])('is closed to a %s, who goes to their own home', async (role, extra, home) => {
    installFakeServer({})
    renderApp('/contractor/requests', { auth: signedInAs(anAccount({ role, ...extra })) })
    await waitFor(() => expect(location.current.pathname).toBe(home))
  })
})

describe('Builder dashboard: home', () => {
  it('greets the builder and shows the figures', async () => {
    openBuilder('/contractor')
    // Inside waitFor: the home re-renders as each of its calls answers.
    await waitFor(() => {
      expect(screen.getByText('Welcome, Ravi Builders')).toBeInTheDocument()
      expect(screen.getByText('Total Projects')).toBeInTheDocument()
    }, FIND)
    // Each figure's card carries its picture, as the Quick Actions do.
    const picture = (label) => screen.getByText(label).closest('button').querySelector('img')?.getAttribute('src')
    expect(picture('Total Projects')).toBe('/landing/owner-quick/construction.png')
    expect(picture('Accepted Requests')).toBe('/landing/owner-quick/accepted-requests.svg')
    expect(picture('Proposals Sent')).toBe('/landing/owner-quick/builder-plans.png')
    expect(picture('Average Progress')).toBe('/landing/owner-quick/average-progress.svg')
  })
})

describe('Builder dashboard: requests', () => {
  it("answers a House Owner's request with a quotation", async () => {
    const user = userEvent.setup()
    const { server } = openBuilder('/contractor/requests', {
      'GET /project-requests/incoming': { data: [anOwnerRequest()] },
      'POST /project-requests/accept': { data: { message: 'Request accepted' } },
    })
    await user.click(await screen.findByRole('button', { name: /Accept with Quote/ }, FIND))
    await user.type(screen.getByPlaceholderText('Amount'), '4200000')
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() => expect(server.calls('POST /project-requests/accept')).toHaveLength(1))
    expect(JSON.parse(server.calls('POST /project-requests/accept')[0].data)).toEqual({ request_id: REQUEST_ID, quotation_amount: 4200000 })
  })

  it('declines a request it is not interested in', async () => {
    const user = userEvent.setup()
    const { server } = openBuilder('/contractor/requests', {
      'GET /project-requests/incoming': { data: [anOwnerRequest()] },
      'POST /project-requests/reject': { data: { message: 'Request rejected' } },
    })
    window.confirm = () => true // the rejection asks first
    await user.click(await screen.findByRole('button', { name: 'Not interested' }, FIND))
    await waitFor(() => expect(server.calls('POST /project-requests/reject')).toHaveLength(1))
    expect(JSON.parse(server.calls('POST /project-requests/reject')[0].data)).toEqual({ request_id: REQUEST_ID })
  })
})

describe('Builder dashboard: find clients', () => {
  it('shows an open project nearby and sends its owner a request', async () => {
    const user = userEvent.setup()
    const { server } = openBuilder('/contractor/find-clients', {
      'GET /contractors/find-clients': { data: [anOwnerLead()] },
      'POST /project-requests/send': { data: { id: REQUEST_ID, status: 'pending' } },
    })
    expect(await screen.findByText('Rao Family Home', {}, FIND)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send Request' }))
    // The drawer shows the project and an optional quotation; its own button sends.
    await user.type(await screen.findByPlaceholderText('e.g. 2500000'), '4300000')
    const sendButtons = screen.getAllByRole('button', { name: /Send Request/ })
    await user.click(sendButtons[sendButtons.length - 1])
    await waitFor(() => expect(server.calls('POST /project-requests/send')).toHaveLength(1))
    expect(JSON.parse(server.calls('POST /project-requests/send')[0].data)).toMatchObject({
      receiver_id: OWNER_ID,
      project_id: PROJECT_ID,
      request_type: 'CONTRACTOR_TO_OWNER',
      quotation_amount: 4300000,
    })
  })
})

describe('Builder dashboard: portfolio', () => {
  it('opens the portfolio and its project CSV', async () => {
    const user = userEvent.setup()
    const createObjectURL = URL.createObjectURL
    URL.createObjectURL = () => 'blob:summary'
    const { server } = openBuilder('/contractor/portfolio', {
      'GET /builder/portfolio': { data: aPortfolio() },
      [`GET /projects/${PROJECT_ID}/summary.csv`]: { data: new Blob(['date,cost\n']) },
    })
    await user.click(await screen.findByRole('button', { name: 'Download the CSV report for Rao Family Home' }, FIND))
    await waitFor(() => expect(server.calls(`GET /projects/${PROJECT_ID}/summary.csv`)).toHaveLength(1))
    URL.createObjectURL = createObjectURL
  })

})

describe('Builder dashboard: team, projects and profile', () => {
  it('lists an awarded project as upcoming until a site engineer is assigned (as before)', async () => {
    const user = userEvent.setup()
    openBuilder('/contractor/projects', {
      'GET /owners/projects': {
        data: [{
          id: PROJECT_ID, owner_id: OWNER_ID, owner_name: 'Asha Rao', contractor_id: BUILDER.id, title: 'Rao Family Home',
          address: '12 MG Road', pincode: '560001', project_country: 'India', construction_type: 'CONTRACTOR', budget: 4500000,
          status: 'active', completion_percentage: 40, start_date: '2026-11-01', end_date: '2027-06-01', created_at: '2026-11-01T10:00:00+05:30',
          contract_status: 'confirmed', contract_amount: 4200000,
        }],
      },
    })
    expect(await screen.findByText('No assigned projects yet', {}, FIND)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Upcoming projects' }))
    expect(await screen.findByText('Rao Family Home', {}, FIND)).toBeInTheDocument()
  })

  it('shows the site engineer team and invites one', async () => {
    openBuilder('/contractor/my-site-engineers')
    expect(await screen.findByRole('button', { name: 'Invite Site Engineer' }, FIND)).toBeInTheDocument()
  })

  it("shows the builder's own profile settings", async () => {
    openBuilder('/contractor/profile-settings', { 'GET /auth/phone/config': { data: { enabled: false } } })
    expect(await screen.findByText('Profile Settings', {}, FIND)).toBeInTheDocument()
    expect(screen.getByDisplayValue('ravi@example.in')).toBeInTheDocument()
  })
})

describe('Builder profile page (/contractors/:contractorId)', () => {
  const profile = { id: BUILDER.id, name: 'Ravi Builders', role: 'BUILDER', company_name: 'Ravi Constructions', projects: [], reviews: [], rating: 4.5 }

  it.each(['OWNER', 'SUPPLIER'])("opens a builder's public profile for a %s", async (role) => {
    const server = installFakeServer({ [`GET /contractors/${BUILDER.id}/profile`]: { data: profile } })
    renderApp(`/contractors/${BUILDER.id}`, { auth: signedInAs(anAccount({ role })) })
    expect((await screen.findAllByText('Ravi Builders', {}, FIND)).length).toBeGreaterThan(0)
    expect(server.calls(`GET /contractors/${BUILDER.id}/profile`).length).toBeGreaterThan(0)
  })

  it('is closed to a Site Engineer', async () => {
    installFakeServer({})
    renderApp(`/contractors/${BUILDER.id}`, { auth: signedInAs(anAccount({ role: 'ENGINEER', engineer_profile: { specialization: 'Site Engineer' } })) })
    await waitFor(() => expect(location.current.pathname).toBe('/engineer'))
  })
})

// ---- as the old app did (checked against Octabuild frontend 7 and its backend) ----

const STEEL = { id: '0190a8b2-4c1e-7aa0-9f00-0000000c0001', name: 'Steel', image_url: null }
const CEMENT = { id: '0190a8b2-4c1e-7aa0-9f00-0000000c0002', name: 'Cement', image_url: null }
const TMT_BAR = { id: '0190a8b2-4c1e-7aa0-9f00-0000000a0001', name: 'TMT Bar 12mm', category_id: STEEL.id, subcategory_id: null, image_url: null, variants: [] }
const catalogRoutes = (suppliers) => ({
  'GET /catalog/categories': { data: [STEEL, CEMENT] },
  'GET /catalog/products': { data: [TMT_BAR] },
  'GET /suppliers/nearby': { data: suppliers },
})

describe('Builder dashboard: Product Catalog (as the old app)', () => {
  it("shows the master catalog's categories to a new builder with no suppliers, and no product to buy", async () => {
    const user = userEvent.setup()
    const { server } = openBuilder('/contractor/product-catalog', catalogRoutes([]))
    const strip = await screen.findByRole('list', { name: 'Categories' }, FIND)
    expect(within(strip).getByText('Steel')).toBeInTheDocument()
    expect(within(strip).getByText('Cement')).toBeInTheDocument()
    // The offers come from the nearby-supplier feed, as before: not from partnerships.
    expect(server.calls('GET /suppliers/nearby').length).toBeGreaterThan(0)
    await user.click(within(strip).getByText('Steel'))
    expect(await screen.findByText('None of your suppliers sells a product in this category yet.', {}, FIND)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'View TMT Bar 12mm' })).not.toBeInTheDocument()
  })

  it("lists a master product only once a nearby supplier sells it, at that supplier's price", async () => {
    const user = userEvent.setup()
    const supplier = {
      user_id: '0190a8b2-4c1e-7aa0-9f00-0000000000d1',
      store_name: 'Sri Steel Traders',
      products: [{ id: '0190a8b2-4c1e-7aa0-9f00-0000000b0001', master_product_id: TMT_BAR.id, name: TMT_BAR.name, price: 72, discount_percentage: 0, is_published: true }],
    }
    openBuilder('/contractor/product-catalog', catalogRoutes([supplier]))
    const strip = await screen.findByRole('list', { name: 'Categories' }, FIND)
    await user.click(within(strip).getByText('Steel'))
    expect(await screen.findByRole('button', { name: 'View TMT Bar 12mm' }, FIND)).toBeInTheDocument()
  })
})

it('opens the dashboard from the former subscription address', async () => {
  openBuilder('/contractor/subscription')
  expect(await screen.findByText('Welcome, Ravi Builders', {}, FIND)).toBeInTheDocument()
  expect(screen.queryByText('Plan & billing')).not.toBeInTheDocument()
})
