/**
 * Square yards as an input unit: 200 sq yd reaches every estimate and form as
 * exactly the 1,800 sq ft that typing 1800 in sq ft sends, and Sq. Ft stays
 * the default.
 */
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import AppProviders from '../../app/AppProviders.jsx'
import { createAppStore } from '../../app/store.js'
import { initialAuthState } from '../../shared/auth/authSlice.js'
import { installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedInAs, signedOut } from '../../test/renderApp.jsx'
import { ProjectForm } from '../owner/components/OwnerProjectViews.jsx'
import { OWNER } from '../owner/ownerTestData.js'

const FIND = { timeout: 15000 }
const ESTIMATE = {
  estimated_cost: 4500000, rate_per_sqft: 2500, built_up_area: 1800, plot_area: 1800,
  material_estimate: 2700000, labour_estimate: 1800000, estimated_duration_days: 240,
  floor_type: 'G', rate_zone: 'Metro', location_multiplier: 1, construction_subtotal: 4500000,
}
const HYDERABAD = {
  pincode: '500001',
  display: 'Abids, Hyderabad',
  post_offices: [{ name: 'Abids', pincode: '500001', state: 'Telangana', city: 'Hyderabad', district: 'Hyderabad' }],
}

// The free estimate up to the area step, then the area in the given unit.
async function freeEstimatePlotArea(area, unitLabel) {
  const server = installFakeServer({
    'GET /locations/pincode/500001': { data: HYDERABAD },
    'POST /estimates/public-calculate': { data: ESTIMATE },
  })
  const user = userEvent.setup()
  renderApp('/estimate', { auth: signedOut })
  await user.selectOptions(await screen.findByRole('combobox', { name: 'State' }, FIND), 'Telangana')
  await user.selectOptions(screen.getByRole('combobox', { name: 'City' }), 'Hyderabad')
  await user.type(screen.getByPlaceholderText('500001'), '500001')
  const next = screen.getByRole('button', { name: /Next/ })
  await waitFor(() => expect(next).toBeEnabled(), FIND)
  await user.click(next)
  await user.type(await screen.findByPlaceholderText('e.g. 1200', {}, FIND), area)
  if (unitLabel) await user.click(screen.getByRole('button', { name: unitLabel }))
  else expect(screen.getByRole('button', { name: 'Sq. Feet' })).toHaveAttribute('aria-pressed', 'true')
  await user.click(screen.getByRole('button', { name: /Calculate Estimate/ }))
  await waitFor(() => expect(server.calls('POST /estimates/public-calculate')).toHaveLength(1), FIND)
  return { server, plotArea: JSON.parse(server.calls('POST /estimates/public-calculate')[0].data).plot_area }
}

describe('Square yards', () => {
  it('free estimate: 200 sq yd sends the same plot area as 1800 sq ft', async () => {
    const yards = await freeEstimatePlotArea('200', 'Yards')
    expect(yards.plotArea).toBe(1800)
    expect(screen.getAllByText(/1,800 sq\.ft \(200 yards\)/).length).toBeGreaterThan(0)
  })

  it('free estimate: sq ft is the default and sends what was typed', async () => {
    const feet = await freeEstimatePlotArea('1800')
    expect(feet.plotArea).toBe(1800)
  })

  it('create project: land area typed in sq yd is estimated and saved in sq ft', async () => {
    const server = installFakeServer({ 'POST /estimates/calculate': { data: ESTIMATE } })
    const store = createAppStore({ auth: { ...initialAuthState, ...signedInAs(OWNER) } })
    render(
      <AppProviders store={store}>
        <MemoryRouter><ProjectForm onProjectCreated={() => {}} /></MemoryRouter>
      </AppProviders>,
    )
    const user = userEvent.setup()
    const land = await screen.findByPlaceholderText('Plot area sqft', {}, FIND)
    const unit = screen.getByRole('combobox', { name: 'Area unit' })
    expect(unit).toHaveValue('sqft')
    await user.type(land, '200')
    await user.selectOptions(unit, 'sqyd')
    // The typed number stays; the hint shows it in square feet.
    expect(land).toHaveValue(200)
    expect(screen.getByTestId('area-in-sqft')).toHaveTextContent('≈ 1,800 sq.ft')
    await user.click(screen.getByRole('button', { name: /Get Estimate/ }))
    await waitFor(() => expect(server.calls('POST /estimates/calculate')).toHaveLength(1), FIND)
    expect(JSON.parse(server.calls('POST /estimates/calculate')[0].data).plot_area).toBe(1800)

    // Back to sq ft: the same number, now read as square feet.
    await user.selectOptions(unit, 'sqft')
    expect(land).toHaveValue(200)
    expect(screen.queryByTestId('area-in-sqft')).not.toBeInTheDocument()
  })
})
