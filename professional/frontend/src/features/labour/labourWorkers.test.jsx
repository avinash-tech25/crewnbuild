/**
 * The Labour Supplier's Worker Register and read-only attendance monitoring, the Site
 * Engineer's worker-wise sheet, naming workers on a request, and the builder's overtime
 * approvals. Synthetic data through the fake server only.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import AppProviders from '../../app/AppProviders.jsx'
import { createAppStore } from '../../app/store.js'
import { initialAuthState } from '../../shared/auth/authSlice.js'
import { installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedInAs } from '../../test/renderApp.jsx'
import { LABOUR, MATERIAL, SUPPLIER, supplierDashboardServer } from '../supplier/supplierTestData.js'
import { WorkerAttendanceSheet } from './components/WorkerAttendanceSheet.jsx'
import { NameWorkersDialog } from './components/WorkerRegisterSection.jsx'
import { OvertimeApprovals } from './components/OvertimeApprovals.jsx'
import { ProjectLabourDisputes } from './components/ProjectLabourDisputes.jsx'
import { auditChanges } from './components/AttendanceHistory.jsx'
import { LaborDailyRecordsTable } from './components/SupplierLaborSections.jsx'
import { hasDayTotals, labourDaysText } from './laborRequestRules.js'

const FIND = { timeout: 15000 }
const uuid = (n) => `0190a8b2-4c1e-7aa0-9f00-${n.toString(16).padStart(12, '0')}`
const REQUEST_ID = uuid(0x1b01)
const PROJECT_ID = uuid(0xa1)

const aWorker = (n, overrides = {}) => ({
  id: uuid(0x2000 + n),
  worker_code: `LW-${String(n).padStart(4, '0')}`,
  full_name: `Worker ${n}`,
  phone: null,
  photo_url: null,
  trade: 'Mason',
  skill_level: 'Skilled',
  experience_years: 5,
  skills_note: null,
  is_active: true,
  status: 'ACTIVE',
  registered_on: '2026-11-01',
  supplier_name: 'Lakshmi Traders',
  current_allocation: null,
  ...overrides,
})

const aDay = (n, overrides = {}) => ({
  id: uuid(0x3000 + n),
  labor_request_id: REQUEST_ID,
  project_id: PROJECT_ID,
  project_title: 'Green Villa',
  worker_id: uuid(0x2000 + n),
  worker_code: `LW-${String(n).padStart(4, '0')}`,
  worker_name: `Worker ${n}`,
  trade: 'Mason',
  supplier_name: 'Lakshmi Traders',
  work_date: '2026-12-02',
  status: 'PRESENT',
  check_in: '09:00:00',
  check_out: '18:00:00',
  regular_hours: 8,
  overtime_hours: 0,
  overtime_status: 'NONE',
  overtime_note: null,
  activity: 'Block work',
  work_location: 'Ground floor',
  planned_quantity: null,
  completed_quantity: null,
  activity_status: null,
  photo_urls: [],
  open_dispute_id: null,
  ...overrides,
})

const register = (workers) => ({
  workers,
  summary: {
    total: workers.length,
    active: workers.filter((worker) => worker.is_active).length,
    inactive: workers.filter((worker) => !worker.is_active).length,
    allocated: workers.filter((worker) => worker.current_allocation).length,
    available: workers.filter((worker) => worker.is_active && !worker.current_allocation).length,
    by_trade: [{ trade: 'Mason', total: workers.length, active: workers.filter((worker) => worker.is_active).length }],
  },
})

function openSupplier(path, category, routes = {}) {
  const server = installFakeServer(supplierDashboardServer(category, routes))
  renderApp(path, { auth: signedInAs(SUPPLIER) })
  return server
}

function renderAlone(element, routes) {
  // The app's own start-up calls (session, notifications) answered as on the dashboard.
  const server = installFakeServer(supplierDashboardServer(LABOUR, routes))
  const store = createAppStore({ auth: { ...initialAuthState, ...signedInAs(SUPPLIER) } })
  render(<AppProviders store={store}><MemoryRouter>{element}</MemoryRouter></AppProviders>)
  return server
}

const body = (request) => (typeof request.data === 'string' ? JSON.parse(request.data) : request.data)

describe('Worker Register (Labour Supplier)', () => {
  it('shows the counts and the workers, and adds a labourer', async () => {
    const server = openSupplier('/supplier/workers', LABOUR, {
      'GET /labor/workers': { data: register([aWorker(1), aWorker(2, { is_active: false, status: 'INACTIVE' })]) },
      'POST /labor/workers': (request) => ({ status: 201, data: aWorker(3, { full_name: body(request).full_name }) }),
    })
    const table = await screen.findByTestId('worker-table', {}, FIND)
    expect(within(table).getByText('LW-0001')).toBeInTheDocument()
    expect(within(table).getByText('Worker 2')).toBeInTheDocument()
    const section = screen.getByTestId('worker-register')
    expect(within(section).getByText('Registered').parentElement).toHaveTextContent('2')

    await userEvent.click(within(section).getByRole('button', { name: 'Add labourer' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add labourer' })
    await userEvent.type(within(dialog).getByLabelText('Full name'), 'Ravi Kumar')
    await userEvent.selectOptions(within(dialog).getByLabelText('Trade'), 'Mason')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add labourer' }))
    await waitFor(() => expect(server.calls('POST /labor/workers')).toHaveLength(1))
    expect(body(server.calls('POST /labor/workers')[0])).toMatchObject({ full_name: 'Ravi Kumar', trade: 'Mason' })
    expect(await screen.findByText('LW-0003 saved.')).toBeInTheDocument()
  })

  it('deactivates a worker instead of deleting them, and shows the server refusal', async () => {
    const server = openSupplier('/supplier/workers', LABOUR, {
      'GET /labor/workers': { data: register([aWorker(1)]) },
      'PATCH /labor/workers/0190a8b2-4c1e-7aa0-9f00-000000002001': { status: 409, data: { detail: 'Release the worker from their current request first.' } },
    })
    await screen.findByTestId('worker-table', {}, FIND)
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    expect(await screen.findByText('Release the worker from their current request first.')).toBeInTheDocument()
    expect(body(server.calls('PATCH /labor/workers/0190a8b2-4c1e-7aa0-9f00-000000002001')[0])).toEqual({ is_active: false })
    expect(server.requests.some((request) => request.method === 'DELETE')).toBe(false)
  })

  it('is only in a Labour Supplier\'s navigation', async () => {
    openSupplier('/supplier', MATERIAL)
    await screen.findAllByText('Dashboard', {}, FIND)
    expect(screen.queryByText('Worker Register')).not.toBeInTheDocument()
  })
})

describe('Attendance monitoring (Labour Supplier, read-only)', () => {
  it('lists the day without any way to change it, and raises a dispute', async () => {
    const server = openSupplier('/supplier/attendance', LABOUR, {
      'GET /labor/attendance': { data: [aDay(1), aDay(2, { status: 'ABSENT', check_in: null, check_out: null, regular_hours: 0 })] },
      'POST /labor/attendance/0190a8b2-4c1e-7aa0-9f00-000000003002/disputes': { status: 201, data: {} },
    })
    const monitor = await screen.findByTestId('labour-attendance-monitor', {}, FIND)
    await within(monitor).findByText('Worker 1')
    expect(within(monitor).getByText(/recorded by the Site Engineer/)).toBeInTheDocument()
    expect(within(monitor).queryByRole('button', { name: /save|approve/i })).not.toBeInTheDocument()

    await userEvent.click(within(monitor).getAllByRole('button', { name: 'Dispute' })[1])
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'He was on site all day')
    await userEvent.selectOptions(within(dialog).getByLabelText('Correct status'), 'PRESENT')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Raise dispute' }))
    await waitFor(() => expect(server.calls('POST /labor/attendance/0190a8b2-4c1e-7aa0-9f00-000000003002/disputes')).toHaveLength(1))
    expect(body(server.calls('POST /labor/attendance/0190a8b2-4c1e-7aa0-9f00-000000003002/disputes')[0]))
      .toEqual({ reason: 'He was on site all day', proposed_status: 'PRESENT', proposed_overtime_hours: null })
    // Only reads and the dispute: no write to attendance itself.
    expect(server.requests.filter((request) => request.method !== 'GET').map((request) => request.path))
      .toEqual(['/labor/attendance/0190a8b2-4c1e-7aa0-9f00-000000003002/disputes'])
  })

  it('shows the monthly report', async () => {
    const counts = { present: 20, absent: 2, half_day: 1, leave: 1, days_recorded: 24, overtime_hours: 6, overtime_hours_by_status: { pending: 2, approved: 4, rejected: 0 } }
    openSupplier('/supplier/attendance', LABOUR, {
      'GET /labor/attendance': { data: [] },
      'GET /labor/attendance/monthly': { data: { month: '2026-12', workers: [{ worker_id: uuid(0x2001), worker_code: 'LW-0001', worker_name: 'Worker 1', trade: 'Mason', worker_active: true, ...counts }], totals: counts } },
    })
    const monitor = await screen.findByTestId('labour-attendance-monitor', {}, FIND)
    await userEvent.click(within(monitor).getByRole('tab', { name: 'Monthly report' }))
    const report = await screen.findByTestId('monthly-report', {}, FIND)
    expect(within(report).getByText('Worker 1')).toBeInTheDocument()
    expect(within(report).getAllByText('24')).toHaveLength(2)
  })
})

describe('Naming workers on an accepted request', () => {
  it('names a free worker of the same trade', async () => {
    const request = { id: REQUEST_ID, trade: 'Mason', workers_allocated: 2, project_title: 'Green Villa', status: 'ACCEPTED' }
    const server = renderAlone(<NameWorkersDialog request={request} onClose={() => {}} />, {
      'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/workers': { data: [] },
      'GET /labor/workers': { data: register([aWorker(1), aWorker(2, { current_allocation: { project_title: 'Other' } })]) },
      'POST /labor/requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/workers': { data: [] },
    })
    const dialog = await screen.findByRole('dialog', {}, FIND)
    await within(dialog).findByText(/Worker 1/)
    expect(within(dialog).queryByText(/Worker 2/)).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('checkbox'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Name 1 selected' }))
    await waitFor(() => expect(server.calls('POST /labor/requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/workers')).toHaveLength(1))
    expect(body(server.calls('POST /labor/requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/workers')[0])).toEqual({ worker_ids: [uuid(0x2001)] })
  })
})

describe('Worker-wise attendance (Site Engineer)', () => {
  const routes = (extra = {}) => ({
    'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/workers': { data: [aWorker(1), aWorker(2)] },
    'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance': { data: [] },
    'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/disputes': { data: [] },
    ...extra,
  })

  it('saves each worker\'s day; leave sends no hours', async () => {
    const server = renderAlone(<WorkerAttendanceSheet request={{ id: REQUEST_ID }} date="2026-12-02" editable />, routes({
      'PUT /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance/2026-12-02': { data: [] },
    }))
    const first = await screen.findByRole('group', { name: 'LW-0001 Worker 1' }, FIND)
    const second = screen.getByRole('group', { name: 'LW-0002 Worker 2' })
    await userEvent.selectOptions(within(first).getByLabelText('Status'), 'PRESENT')
    await userEvent.type(within(first).getByLabelText('Hours'), '8')
    await userEvent.type(within(first).getByLabelText('OT Hours'), '2')
    await userEvent.type(within(first).getByLabelText('Activity'), 'Block work')
    await userEvent.selectOptions(within(second).getByLabelText('Status'), 'LEAVE')
    expect(within(second).getByLabelText('Hours')).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Save attendance (2)' }))
    const put = 'PUT /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance/2026-12-02'
    await waitFor(() => expect(server.calls(put)).toHaveLength(1))
    const { entries } = body(server.calls(put)[0])
    expect(entries[0]).toMatchObject({ worker_id: uuid(0x2001), status: 'PRESENT', regular_hours: 8, overtime_hours: 2, activity: 'Block work' })
    expect(entries[1]).toMatchObject({ worker_id: uuid(0x2002), status: 'LEAVE', regular_hours: 0, overtime_hours: 0, check_in: null })
    expect(await screen.findByText(/Worker attendance saved/)).toBeInTheDocument()
  })

  it('is read-only outside the engineer\'s editable day', async () => {
    renderAlone(<WorkerAttendanceSheet request={{ id: REQUEST_ID }} date="2026-12-02" editable={false} />, routes())
    const first = await screen.findByRole('group', { name: 'LW-0001 Worker 1' }, FIND)
    expect(within(first).getByLabelText('Status')).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument()
  })

  it('decides an open dispute', async () => {
    const dispute = {
      id: uuid(0x4001), attendance_id: uuid(0x3001), work_date: '2026-12-02', worker_id: uuid(0x2001), worker_code: 'LW-0001', worker_name: 'Worker 1',
      reason: 'He was present', proposed_status: 'PRESENT', proposed_overtime_hours: null, original_record: { status: 'ABSENT', overtime_hours: 0 },
      status: 'OPEN', resolution_note: null, resolved_by_name: null,
    }
    const server = renderAlone(<WorkerAttendanceSheet request={{ id: REQUEST_ID }} date="2026-12-02" editable />, routes({
      'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/disputes': { data: [dispute] },
      'POST /labor-disputes/0190a8b2-4c1e-7aa0-9f00-000000004001/resolve': { data: { ...dispute, status: 'ACCEPTED' } },
    }))
    const list = await screen.findByTestId('dispute-list', {}, FIND)
    await userEvent.click(within(list).getByRole('button', { name: 'Accept' }))
    await waitFor(() => expect(server.calls('POST /labor-disputes/0190a8b2-4c1e-7aa0-9f00-000000004001/resolve')).toHaveLength(1))
    expect(body(server.calls('POST /labor-disputes/0190a8b2-4c1e-7aa0-9f00-000000004001/resolve')[0])).toEqual({ decision: 'ACCEPT', note: null })
  })

  it('holds a day with an open dispute: read-only, said so, and left out of the save', async () => {
    const put = 'PUT /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance/2026-12-02'
    const server = renderAlone(<WorkerAttendanceSheet request={{ id: REQUEST_ID }} date="2026-12-02" editable />, routes({
      'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance': { data: [aDay(1, { open_dispute_id: uuid(0x4001) }), aDay(2)] },
      [put]: { data: [] },
    }))
    const held = await screen.findByRole('group', { name: 'LW-0001 Worker 1' }, FIND)
    const other = screen.getByRole('group', { name: 'LW-0002 Worker 2' })
    expect(within(held).getByLabelText('Status')).toBeDisabled()
    expect(within(held).getByLabelText('Hours')).toBeDisabled()
    expect(within(held).getByText(/open dispute\. It cannot be changed until the dispute below is accepted or rejected/)).toBeInTheDocument()
    expect(within(other).getByLabelText('Status')).not.toBeDisabled()
    await userEvent.type(within(other).getByLabelText('Activity'), ' and curing')
    await userEvent.click(screen.getByRole('button', { name: 'Save attendance (1)' }))
    await waitFor(() => expect(server.calls(put)).toHaveLength(1))
    expect(body(server.calls(put)[0]).entries.map((entry) => entry.worker_id)).toEqual([uuid(0x2002)])
  })

  it('shows the server\'s refusal when a held day is changed elsewhere', async () => {
    const put = 'PUT /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance/2026-12-02'
    renderAlone(<WorkerAttendanceSheet request={{ id: REQUEST_ID }} date="2026-12-02" editable />, routes({
      'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/worker-attendance': { data: [aDay(1), aDay(2)] },
      [put]: { status: 409, data: { detail: "Worker 2's attendance on 2026-12-02 has an open dispute. Accept or reject the dispute before changing this day." } },
    }))
    const other = await screen.findByRole('group', { name: 'LW-0002 Worker 2' }, FIND)
    await userEvent.type(within(other).getByLabelText('Activity'), ' and curing')
    await userEvent.click(screen.getByRole('button', { name: 'Save attendance (2)' }))
    expect(await screen.findByText(/has an open dispute\. Accept or reject the dispute before changing this day/)).toBeInTheDocument()
  })
})

describe('Overtime approvals (the project\'s builder)', () => {
  it('approves pending overtime with a note', async () => {
    const server = renderAlone(<OvertimeApprovals projectId={PROJECT_ID} />, {
      'GET /projects/0190a8b2-4c1e-7aa0-9f00-0000000000a1/labor-overtime': { data: [aDay(1, { overtime_hours: 2, overtime_status: 'PENDING' })] },
      'POST /labor-attendance/0190a8b2-4c1e-7aa0-9f00-000000003001/overtime': { data: {} },
    })
    const panel = await screen.findByTestId('overtime-approvals', {}, FIND)
    expect(within(panel).getByText('2 h overtime')).toBeInTheDocument()
    await userEvent.type(within(panel).getByLabelText('Note (optional)'), 'Slab pour')
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(server.calls('POST /labor-attendance/0190a8b2-4c1e-7aa0-9f00-000000003001/overtime')).toHaveLength(1))
    expect(body(server.calls('POST /labor-attendance/0190a8b2-4c1e-7aa0-9f00-000000003001/overtime')[0])).toEqual({ decision: 'APPROVE', note: 'Slab pour' })
  })

  it('shows nothing when the project has no overtime', async () => {
    const server = renderAlone(<OvertimeApprovals projectId={PROJECT_ID} />, {
      'GET /projects/0190a8b2-4c1e-7aa0-9f00-0000000000a1/labor-overtime': { data: [] },
    })
    await waitFor(() => expect(server.calls('GET /projects/0190a8b2-4c1e-7aa0-9f00-0000000000a1/labor-overtime')).toHaveLength(1))
    expect(screen.queryByTestId('overtime-approvals')).not.toBeInTheDocument()
  })
})

const aDispute = (n, overrides = {}) => ({
  id: uuid(0x4000 + n), attendance_id: uuid(0x3000 + n), labor_request_id: REQUEST_ID, project_id: PROJECT_ID, project_title: 'Green Villa',
  work_date: '2026-12-02', worker_id: uuid(0x2000 + n), worker_code: `LW-000${n}`, worker_name: `Worker ${n}`,
  reason: 'He was present', proposed_status: 'PRESENT', proposed_overtime_hours: null, original_record: { status: 'ABSENT', overtime_hours: '0' },
  status: 'OPEN', raised_by_name: 'Lakshmi Traders', resolution_note: null, resolved_by_name: null, created_at: '2026-12-02T18:00:00+05:30',
  ...overrides,
})

describe('Attendance disputes (the project\'s builder)', () => {
  const OTHER_REQUEST = uuid(0x1b02)
  const routes = (extra = {}) => ({
    'GET /projects/0190a8b2-4c1e-7aa0-9f00-0000000000a1/labor-requests': { data: [{ id: REQUEST_ID, status: 'ACCEPTED' }, { id: OTHER_REQUEST, status: 'PENDING' }] },
    'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/disputes': { data: [aDispute(1), aDispute(2, { status: 'ACCEPTED', resolution_note: 'Checked the register', resolved_by_name: 'Ravi Builders' })] },
    ...extra,
  })

  it('reviews the open disputes and rejects one with a note, through the existing routes', async () => {
    const resolve = 'POST /labor-disputes/0190a8b2-4c1e-7aa0-9f00-000000004001/resolve'
    const server = renderAlone(<ProjectLabourDisputes projectId={PROJECT_ID} />, routes({ [resolve]: { data: {} } }))
    const panel = await screen.findByTestId('project-labour-disputes', {}, FIND)
    // Only the accepted request is asked: a pending one has no worker-days.
    expect(server.calls('GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b02/disputes')).toHaveLength(0)
    const open = within(panel).getAllByTestId('dispute-list')[0]
    expect(within(open).getByText('He was present')).toBeInTheDocument()
    expect(within(open).getByText(/Green Villa · Lakshmi Traders/)).toBeInTheDocument()
    await userEvent.type(within(open).getByLabelText('Decision note for Worker 1'), 'Not on the gate register')
    await userEvent.click(within(open).getByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(server.calls(resolve)).toHaveLength(1))
    expect(body(server.calls(resolve)[0])).toEqual({ decision: 'REJECT', note: 'Not on the gate register' })
    expect(await within(panel).findByText(/Dispute rejected; the record is unchanged/)).toBeInTheDocument()
  })

  it('shows the server refusal as sent', async () => {
    const resolve = 'POST /labor-disputes/0190a8b2-4c1e-7aa0-9f00-000000004001/resolve'
    renderAlone(<ProjectLabourDisputes projectId={PROJECT_ID} />, routes({ [resolve]: { status: 409, data: { detail: 'This dispute is already accepted.' } } }))
    const panel = await screen.findByTestId('project-labour-disputes', {}, FIND)
    await userEvent.click(within(panel).getAllByRole('button', { name: 'Accept' })[0])
    expect(await within(panel).findByText('This dispute is already accepted.')).toBeInTheDocument()
  })

  it('shows nothing when the project has no dispute', async () => {
    const server = renderAlone(<ProjectLabourDisputes projectId={PROJECT_ID} />, routes({ 'GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/disputes': { data: [] } }))
    await waitFor(() => expect(server.calls('GET /labor-requests/0190a8b2-4c1e-7aa0-9f00-000000001b01/disputes')).toHaveLength(1))
    expect(screen.queryByTestId('project-labour-disputes')).not.toBeInTheDocument()
  })
})

describe('Attendance audit history', () => {
  const audit = 'GET /labor-attendance/0190a8b2-4c1e-7aa0-9f00-000000003001/audit'
  const created = { status: 'PRESENT', check_in: '09:00:00', regular_hours: '8', overtime_hours: '2', overtime_status: 'PENDING', activity: 'Block work', photo_urls: [] }

  it('shows who did what, when, and what changed (newest first)', async () => {
    const server = renderAlone(<OvertimeApprovals projectId={PROJECT_ID} />, {
      'GET /projects/0190a8b2-4c1e-7aa0-9f00-0000000000a1/labor-overtime': { data: [aDay(1, { overtime_hours: 2, overtime_status: 'PENDING' })] },
      [audit]: { data: [
        { id: uuid(0x5001), action: 'CREATED', actor_name: 'Meena Iyer', before: null, after: created, note: null, created_at: '2026-12-02T18:00:00+05:30' },
        { id: uuid(0x5002), action: 'OVERTIME_APPROVED', actor_name: 'Ravi Builders', before: created, after: { ...created, overtime_status: 'APPROVED' }, note: 'Slab pour', created_at: '2026-12-03T09:00:00+05:30' },
      ] },
    })
    const panel = await screen.findByTestId('overtime-approvals', {}, FIND)
    await userEvent.click(within(panel).getByRole('button', { name: 'History of Worker 1 · 02 Dec 2026' }))
    const history = await screen.findByTestId('attendance-history', {}, FIND)
    await within(history).findByText('Overtime approved')
    const [latest, first] = within(history).getAllByRole('listitem')
    expect(within(latest).getByText('By Ravi Builders')).toBeInTheDocument()
    expect(within(latest).getByText('Overtime status').nextSibling).toHaveTextContent('OT pending → OT approved')
    expect(within(latest).getByText('Slab pour')).toBeInTheDocument()
    expect(within(first).getByText('Recorded')).toBeInTheDocument()
    expect(within(first).getByText('By Meena Iyer')).toBeInTheDocument()
    expect(within(first).getByText('Activity').nextSibling).toHaveTextContent('Block work')
    expect(server.calls(audit)).toHaveLength(1)
  })

  it('shows the server refusal for a record the viewer may not read', async () => {
    renderAlone(<OvertimeApprovals projectId={PROJECT_ID} />, {
      'GET /projects/0190a8b2-4c1e-7aa0-9f00-0000000000a1/labor-overtime': { data: [aDay(1, { overtime_hours: 2, overtime_status: 'PENDING' })] },
      [audit]: { status: 404, data: { detail: 'Attendance record not found' } },
    })
    const panel = await screen.findByTestId('overtime-approvals', {}, FIND)
    await userEvent.click(within(panel).getByRole('button', { name: /History of/ }))
    expect(await screen.findByText('Attendance record not found')).toBeInTheDocument()
  })

  it('lists only the fields that changed; equal numbers written differently are not a change', () => {
    const changes = auditChanges({ before: { ...created, regular_hours: '8.0' }, after: { ...created, regular_hours: '8', status: 'HALF_DAY' } })
    expect(changes.map((change) => change.field)).toEqual(['status'])
  })
})

describe('daily records: the backend\'s one calculation, read the same everywhere', () => {
  const day = (overrides) => ({ id: overrides.work_date, labor_request_id: 'lr-1', present_count: 0, absent_count: 0,
    half_day_count: 0, leave_count: 0, overtime_workers: 0, overtime_hours: 0, labour_days: 0, workers_marked: 0,
    workers_on_day: 2, activity: null, notes: null, counts_source: null, ...overrides })  // fmt: skip

  it('shows labour days beside the status counts, names the source, and shows no totals for a note-only day', async () => {
    renderAlone(<LaborDailyRecordsTable records={[
      day({ work_date: '2026-12-03', present_count: 1, half_day_count: 1, labour_days: 1.5, workers_marked: 2, counts_source: 'WORKERS' }),
      day({ work_date: '2026-12-02', notes: 'Rain', counts_source: null }),
      day({ work_date: '2026-12-01', present_count: 2, half_day_count: 1, labour_days: 2.5, counts_source: 'COUNTS', leave_count: null }),
    ]} />, {})  // fmt: skip
    const rows = (await screen.findAllByRole('row')).slice(1)
    const cells = (row) => within(row).getAllByRole('cell').map((cell) => cell.textContent)
    expect(cells(rows[0]).slice(0, 5)).toEqual(['03 Dec 2026Worker-wise', '1', '0', '1', '1.5'])
    expect(cells(rows[1]).slice(1, 7)).toEqual(['—', '—', '—', '—', '—', '—'])
    expect(cells(rows[1])[8]).toBe('Rain')
    expect(cells(rows[2]).slice(0, 5)).toEqual(['01 Dec 2026Counts', '2', '0', '1', '2.5'])
  })

  it('hasDayTotals and labourDaysText follow the backend fields', () => {
    expect([hasDayTotals(null), hasDayTotals({ counts_source: null }), hasDayTotals({ counts_source: 'WORKERS' })]).toEqual([false, false, true])
    expect([labourDaysText({ labour_days: 2.5 }), labourDaysText({})]).toEqual(['2.5', '—'])
  })
})
