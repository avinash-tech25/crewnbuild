/**
 * The House Owner's project Overview, redrawn after the reference design: the same
 * fields from the project the API returns, in coloured fact tiles, a description card
 * and a Project details card. Edit still opens the same form.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'
import { ProjectDetailPanel } from './components/OwnerProjectViews.jsx'
import { money } from './ownerHelpers.js'

vi.mock('../requests/requestsApi.js', () => ({
  fetchProjectAward: vi.fn().mockResolvedValue({ award: null, declined_request_ids: [] }),
  cancelAward: vi.fn(),
}))

const project = {
  id: 'p-1',
  title: '3bhk villa',
  status: 'active',
  description: '3bhk villa with parking space',
  address: 'gachibowli',
  pincode: '500032',
  project_country: 'India',
  construction_type: 'CONTRACTOR',
  building_type: 'RESIDENTIAL',
  floors: 2,
  land_area: 1500,
  budget: 25000000,
  contract_amount: 2550000,
  start_date: '2026-11-30',
  end_date: '2027-10-12',
  compliance_status: null,
}

const show = (changes = {}) => render(
  <LanguageProvider><ProjectDetailPanel project={{ ...project, ...changes }} ownerName="priya" activeTab="details" /></LanguageProvider>,
)
const fact = (label) => screen.getByText(label, { selector: 'dt' }).closest('div').parentElement

describe('the House Owner project Overview', () => {
  it('shows every fact, the description and the project details from the project', async () => {
    show()
    expect(await screen.findByRole('heading', { name: '3bhk villa' })).toBeTruthy()
    expect(screen.getByText('priya')).toBeTruthy()
    expect(screen.getByText('gachibowli 500032')).toBeTruthy()

    expect(within(fact('Contract value')).getByText(money(2550000, 'India'))).toBeTruthy()
    expect(within(fact('Original budget')).getByText(money(25000000, 'India'))).toBeTruthy()
    expect(within(fact('Land Area')).getByText('1500 sq ft (166.67 yards)')).toBeTruthy()
    expect(within(fact('Project Type')).getByText('2 floors Residential')).toBeTruthy()

    expect(screen.getByRole('heading', { name: 'Description' })).toBeTruthy()
    expect(screen.getByText('3bhk villa with parking space')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Project details' })).toBeTruthy()
    expect(screen.getByText('500032')).toBeTruthy()
    expect(screen.getByText('Pending Verification')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /edit/i }))
    expect(screen.getByDisplayValue('3bhk villa with parking space')).toBeTruthy()
  })

  it('leaves out a description card and a contract tile the project does not have', async () => {
    show({ description: '', contract_amount: null })
    expect(await screen.findByRole('heading', { name: 'Project details' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Description' })).toBeNull()
    expect(screen.queryByText('Contract value', { selector: 'dt' })).toBeNull()
  })
})
