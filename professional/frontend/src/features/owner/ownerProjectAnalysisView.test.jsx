/**
 * The House Owner's Project Analysis tab, redrawn after the reference design: the same
 * request, the same figures and the same empty and error states, every value read from
 * the analysis the backend returns. The builder's view of the same component is unchanged.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LanguageProvider } from '../../i18n/LanguageContext.jsx'
import { fetchCostToolSummary, fetchOwnerProjectAnalysis } from '../projects/costToolApi.js'
import OwnerProjectAnalysisView from './components/OwnerProjectAnalysisView.jsx'
import { money } from './ownerHelpers.js'

vi.mock('../projects/costToolApi.js', () => ({
  fetchOwnerProjectAnalysis: vi.fn(),
  fetchCostToolSummary: vi.fn(),
}))

const project = {
  id: 'p-1',
  project_country: 'India',
  contract_amount: 2550000,
  construction_type: 'BUILDER',
  start_date: '2026-11-30',
  end_date: '2027-10-12',
  schedule_status: 'in_progress',
  schedule_elapsed_days: 2,
  schedule_total_days: 317,
  schedule_progress_percentage: 0.6,
}

const nothingRecorded = {
  dashboard: { estimated_budget: 2550000, material_cost: 0, labour_cost: 0, machinery_cost: 0, expenses: 0, project_completion: null },
  registers: [],
  materials: [],
  expenses: [],
}

const recorded = {
  dashboard: { estimated_budget: 1000000, material_cost: 30000, labour_cost: 10000, machinery_cost: 0, expenses: 0, project_completion: 12.5 },
  registers: [
    {
      id: 'r-1',
      work_date: '2026-12-01',
      work_type: 'Footings',
      material_cost: 30000,
      labour_cost: 10000,
      equipment_cost: 0,
      total_expenses: 0,
      boq_activity: {
        boq_reference: 'BOQ-1',
        activity_category: 'Excavation',
        planned_quantity: 40,
        completed_to_date: 10,
        activity_progress_percent: 25,
        activity_unit: 'cum',
      },
    },
  ],
  materials: [],
  expenses: [],
}

const show = (viewer = 'owner') => render(<LanguageProvider><OwnerProjectAnalysisView project={project} viewer={viewer} /></LanguageProvider>)

describe('the House Owner Project Analysis', () => {
  beforeEach(() => {
    vi.mocked(fetchOwnerProjectAnalysis).mockReset()
    vi.mocked(fetchCostToolSummary).mockReset()
  })

  it('shows the four figures, every category at zero and the empty states before anything is recorded', async () => {
    vi.mocked(fetchOwnerProjectAnalysis).mockResolvedValue(nothingRecorded)
    show()
    expect(await screen.findByText('Total project budget')).toBeTruthy()
    // No second "Project Analysis" heading card inside the tab: the tab is already named.
    expect(screen.queryByRole('heading', { name: 'Project Analysis' })).toBeNull()

    // Budget and remaining read the same amount; nothing is spent; progress is not assumed.
    expect(screen.getAllByText(money(2550000, 'India'))).toHaveLength(2)
    expect(screen.getByText('Confirmed contract value')).toBeTruthy()
    expect(screen.getByText('0% of budget')).toBeTruthy()
    expect(screen.getByText('Left to spend')).toBeTruthy()
    expect(screen.getByText('Not available')).toBeTruthy()
    expect(screen.getByText('Verified completion is not tracked yet')).toBeTruthy()

    // The legend lists all four categories at zero, with no share when nothing is spent.
    const legend = within(screen.getByRole('list', { name: 'Spending by category' }))
    expect(legend.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Material₹0', 'Labour₹0', 'Equipment₹0', 'Other₹0'])
    expect(screen.getByText('No spending recorded yet')).toBeTruthy()
    expect(screen.getByText(/^No planned quantities recorded yet/)).toBeTruthy()
    expect(screen.getByText('No dated spending recorded yet.')).toBeTruthy()

    // Remaining work and schedule, from the project's own dates.
    expect(screen.getByText('315 days')).toBeTruthy()
    expect(screen.getByText('Schedule: Day 2 of 317')).toBeTruthy()
    expect(screen.getByText('None recorded')).toBeTruthy()
    expect(screen.getByText(/Delays are not tracked per work item yet/)).toBeTruthy()
    expect(fetchOwnerProjectAnalysis).toHaveBeenCalledWith('p-1')
    expect(fetchCostToolSummary).not.toHaveBeenCalled()
  })

  it('draws the recorded spending, its shares and the work item from the analysis', async () => {
    vi.mocked(fetchOwnerProjectAnalysis).mockResolvedValue(recorded)
    show()
    await screen.findByText('Total project budget')
    expect(screen.getByText('4% of budget')).toBeTruthy()
    expect(screen.getByText(money(960000, 'India'))).toBeTruthy()
    expect(screen.getByText('12.5%')).toBeTruthy()
    const legend = within(screen.getByRole('list', { name: 'Spending by category' }))
    expect(legend.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      `Material${money(30000, 'India')}(75%)`, `Labour${money(10000, 'India')}(25%)`, 'Equipment₹0(0%)', 'Other₹0(0%)',
    ])
    expect(screen.queryByText('No spending recorded yet')).toBeNull()
    expect(screen.getByText('Excavation')).toBeTruthy()
    expect(screen.getByText('10 of 40 cum completed')).toBeTruthy()
    expect(screen.getByText('0 completed · 1 in progress · 0 not started')).toBeTruthy()
    expect(screen.queryByText('No dated spending recorded yet.')).toBeNull()
  })

  it('keeps the error state, and its retry loads the same analysis again', async () => {
    vi.mocked(fetchOwnerProjectAnalysis).mockRejectedValueOnce({ response: { status: 500, data: { detail: 'Boom' } } })
    vi.mocked(fetchOwnerProjectAnalysis).mockResolvedValue(nothingRecorded)
    show()
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('HTTP 500')).toBeTruthy()
    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }))
    expect(await screen.findByText('Total project budget')).toBeTruthy()
    expect(fetchOwnerProjectAnalysis).toHaveBeenCalledTimes(2)
  })

  it('leaves the builder view as it was: no owner legend, its own request', async () => {
    vi.mocked(fetchCostToolSummary).mockResolvedValue(nothingRecorded)
    show('builder')
    expect(await screen.findByText('Total project budget')).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Spending by category' })).toBeNull()
    expect(fetchOwnerProjectAnalysis).not.toHaveBeenCalled()
  })
})
