/**
 * The House Owner's Create Project form with Get Estimate beside it: the pincode fills
 * State, City and the postal branch; the estimate is asked for, accepted and carried in
 * the create request; a State that does not match the pincode is shown in red and
 * blocks Create.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import AppProviders from '../../app/AppProviders.jsx'
import { createAppStore } from '../../app/store.js'
import { initialAuthState } from '../../shared/auth/authSlice.js'
import { installFakeServer } from '../../test/fakeServer.js'
import { signedInAs } from '../../test/renderApp.jsx'
import { ProjectForm } from './components/OwnerProjectViews.jsx'
import { OWNER } from './ownerTestData.js'

const FIND = { timeout: 15000 }
const LOOKUP = {
  pincode: '560001',
  display: 'MG Road, Bengaluru',
  post_offices: [{ name: 'MG Road', pincode: '560001', state: 'Karnataka', city: 'Bengaluru', district: 'Bengaluru' }],
}
const ESTIMATE = {
  estimated_cost: 3000000, rate_per_sqft: 2500, built_up_area: 1200,
  material_estimate: 1800000, labour_estimate: 1200000, estimated_duration_days: 240,
}

function renderForm(routes = {}) {
  const server = installFakeServer({
    'GET /locations/pincode/560001': { data: LOOKUP },
    'POST /estimates/calculate': { data: ESTIMATE },
    'POST /projects/create': { data: { id: '0190a8b2-4c1e-7aa0-9f00-0000000000a7', title: 'Rao Residence' } },
    ...routes,
  })
  const onProjectCreated = vi.fn()
  const store = createAppStore({ auth: { ...initialAuthState, ...signedInAs(OWNER) } })
  render(
    <AppProviders store={store}>
      <MemoryRouter><ProjectForm onProjectCreated={onProjectCreated} /></MemoryRouter>
    </AppProviders>,
  )
  return { server, onProjectCreated }
}

// The pincode, then wait for India Post's answer to fill State and City.
async function enterPincode(user) {
  await user.type(await screen.findByPlaceholderText('Pincode', {}, FIND), '560001')
  await screen.findByDisplayValue('Karnataka', {}, FIND)
  await screen.findByDisplayValue('Bengaluru', {}, FIND)
}

describe('Create Project', () => {
  it('fills the place from the pincode, applies an accepted estimate and creates the project', async () => {
    const user = userEvent.setup()
    const { server, onProjectCreated } = renderForm()
    await enterPincode(user)
    // The only branch is picked for the owner.
    await waitFor(() => expect(screen.getByLabelText('Postal location')).toHaveValue('MG Road'))

    await user.type(screen.getByPlaceholderText('Site address'), '12 MG Road')
    await user.type(screen.getByPlaceholderText('Project title'), 'Rao Residence')
    await user.type(screen.getByPlaceholderText('Project description'), 'Two floors, three bedrooms.')
    await user.type(screen.getByPlaceholderText('Plot area sqft'), '1200')
    // Each date's name is its label, inside the same box.
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2027-01-10' } })
    fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2027-09-30' } })
    await user.type(screen.getByPlaceholderText('Budget'), '2000000')

    await user.click(screen.getByRole('button', { name: /Get Estimate/ }))
    expect(await screen.findByText('Total Estimated Cost')).toBeInTheDocument()
    const sentEstimate = JSON.parse(server.calls('POST /estimates/calculate')[0].data)
    expect(sentEstimate).toMatchObject({ pincode: '560001', plot_area: 1200, location: 'Bengaluru, Karnataka', finishing_type: 'standard' })
    await user.click(screen.getByRole('button', { name: 'Yes' }))
    expect(await screen.findByText('Accepted')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Create project/ }))
    await waitFor(() => expect(server.calls('POST /projects/create')).toHaveLength(1))
    expect(JSON.parse(server.calls('POST /projects/create')[0].data)).toMatchObject({
      title: 'Rao Residence',
      description: 'Two floors, three bedrooms.',
      address: '12 MG Road',
      pincode: '560001',
      project_country: 'India',
      project_state: 'Karnataka',
      project_city: 'Bengaluru',
      building_type: 'RESIDENTIAL',
      construction_type: 'CONTRACTOR',
      land_area: 1200,
      budget: 2000000,
      start_date: '2027-01-10',
      end_date: '2027-09-30',
      estimated_cost: 3000000,
      estimated_duration_days: 240,
    })
    expect(await screen.findByText('Project created successfully.')).toBeInTheDocument()
    expect(onProjectCreated).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rao Residence' }))
  })

  it('shows a State that does not match the pincode in red and does not create the project', async () => {
    const user = userEvent.setup()
    const { server } = renderForm()
    await enterPincode(user)
    const state = screen.getByDisplayValue('Karnataka')
    await user.selectOptions(state, 'Kerala')

    expect(state).toHaveAttribute('aria-invalid', 'true')
    // The field's box turns red, and the pincode says why.
    expect(state.parentElement.className).toMatch(/border-red-500/)
    const pincodeBox = screen.getByPlaceholderText('Pincode').parentElement.parentElement
    expect(within(pincodeBox).getByRole('alert')).toHaveTextContent('Pincode does not match the selected state.')

    await user.type(screen.getByPlaceholderText('Site address'), '12 MG Road')
    await user.type(screen.getByPlaceholderText('Project title'), 'Rao Residence')
    await user.type(screen.getByPlaceholderText('Project description'), 'Two floors.')
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2027-01-10' } })
    fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2027-09-30' } })
    await user.click(screen.getByRole('button', { name: /Create project/ }))
    expect(await screen.findAllByText('Pincode does not match the selected state.')).toHaveLength(2)
    expect(server.calls('POST /projects/create')).toHaveLength(0)
  })

  it('asks for the plot area before estimating, and sends nothing', async () => {
    const user = userEvent.setup()
    const { server } = renderForm()
    await screen.findByPlaceholderText('Pincode', {}, FIND)
    await user.click(screen.getByRole('button', { name: /Get Estimate/ }))
    await waitFor(() => expect(server.calls('POST /estimates/calculate')).toHaveLength(0))
    expect(screen.queryByText('Total Estimated Cost')).not.toBeInTheDocument()
  })
})
