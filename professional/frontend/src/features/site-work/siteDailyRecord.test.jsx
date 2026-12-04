import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import AppProviders from '../../app/AppProviders.jsx'
import { createAppStore } from '../../app/store.js'
import { initialAuthState } from '../../shared/auth/authSlice.js'
import { anAccount, installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedInAs } from '../../test/renderApp.jsx'
import { PROJECT_ID, SITE_ENGINEER, anAssignedProject, engineerDashboardServer } from '../engineer/engineerTestData.js'
import SiteEngineerDashboard from './components/SiteEngineerDashboard.jsx'

// The Site Engineer's daily record (calendar): what the form loads and what a save
// posts. The day is the server's "today" before the cutoff, so the form is editable.
const FIND = { timeout: 15000 }
const DAY = '2026-12-01'
const OTHER_ENGINEER = '0190a8b2-4c1e-7aa0-9f00-0000000000e9'
const OWN_RECORD = '0190a8b2-4c1e-7aa0-9f00-00000000c001'
const OTHER_RECORD = '0190a8b2-4c1e-7aa0-9f00-00000000c002'
const WORKFLOW = { timezone: 'Asia/Kolkata', cutoff: '18:00', local_date: DAY, local_time: '09:00' }

const aRecord = (overrides = {}) => ({
  id: OWN_RECORD, project_id: PROJECT_ID, created_by_id: SITE_ENGINEER.id, created_by_name: 'Meena Iyer',
  work_date: DAY, work_type: 'Footings', status: 'IN_PROGRESS', progress_note: 'Poured the footings',
  inspection_remarks: null, material_used: null, equipment_used: null,
  labour_worker_count: 6, labour_cost: 4800, material_cost: 0, equipment_cost: 0, total_expenses: 0,
  activity_category: null, boq_reference: null, activity_unit: null, planned_quantity: null, completed_quantity: null,
  last_updated_at: `${DAY}T09:00:00+05:30`, boq_activity: null, ...overrides,
})
// Cement: 10 bags left on site after today's usage of `usedToday` bags (all records).
const cement = (usedToday) => ({
  id: 'stock-cement', material: 'Cement', unit: 'bags', product_id: null, rate: 400, minimum_stock: 0,
  received: 20, total_used: 10, remaining: 10, available: 10 + usedToday, used_today: usedToday, daily_usage: [],
})
const usage = (registerId, quantity) => ({ id: `${registerId}-cement`, register_id: registerId, material: 'Cement', quantity_used: quantity, unit: 'bags', rate: 400 })
const aSummary = ({ registers = [], usages = [], materials = [], dashboard = {} } = {}) => ({
  registers, material_usages: usages, materials, machinery_usages: [], payments: [], inventory: [],
  received_orders: [], workflow: WORKFLOW,
  dashboard: { total_workers: 0, labour_cost: 0, machinery_cost: 0, expenses: 0, ...dashboard },
})
const aTimelineEntry = (createdBy, overrides = {}) => ({
  id: `timeline-${createdBy}`, project_id: PROJECT_ID, created_by_id: createdBy, date: `${DAY}T09:00:00`,
  title: 'Footings', description: 'Poured the footings', completion_status: 'IN_PROGRESS', images: [], ...overrides,
})

const dayRoutes = (summary, { timeline = [], routes = {} } = {}) => ({
  [`GET /cost-tool/projects/${PROJECT_ID}/summary`]: { data: summary },
  [`GET /timelines/project/${PROJECT_ID}`]: { data: timeline },
  [`GET /projects/${PROJECT_ID}/labor-requests`]: { data: [] },
  [`GET /projects/${PROJECT_ID}/equipment-requests`]: { data: [] },
  [`POST /projects/${PROJECT_ID}/daily-workflow`]: { data: { register: summary.registers[0] || null, summary } },
  ...routes,
})

function openDay(summary, options = {}) {
  const server = installFakeServer(engineerDashboardServer({
    'GET /engineers/my-projects': { data: [anAssignedProject()] },
    ...dayRoutes(summary, options),
  }))
  const view = renderApp(`/engineer/calendar?project=${PROJECT_ID}&date=${DAY}`, { auth: signedInAs(SITE_ENGINEER) })
  return { server, ...view }
}
const workTitle = () => screen.findByRole('textbox', { name: /work title/i }, FIND)
const posted = (server) => server.calls(`POST /projects/${PROJECT_ID}/daily-workflow`).map((request) => request.data)
// The engineer's day is in tabs (Work Done open first): a field is reached through its tab.
const showTab = (name) => fireEvent.click(screen.getByRole('tab', { name }))
async function saveProgress(user) {
  await user.click(screen.getByRole('button', { name: /save progress/i }))
}

describe('Site Engineer daily record: what the form loads and saves', () => {
  it('keeps blank inspection remarks and notes blank instead of filling them with generated text', async () => {
    const user = userEvent.setup()
    const summary = aSummary({ registers: [aRecord()], usages: [usage(OWN_RECORD, 2)], materials: [cement(2)] })
    const { server } = openDay(summary, { timeline: [aTimelineEntry(SITE_ENGINEER.id)] })
    expect((await workTitle()).value).toBe('Footings')
    expect(screen.getByRole('textbox', { name: /site inspection remarks/i }).value).toBe('')
    showTab('Materials')
    expect(screen.getByRole('textbox', { name: /material notes/i }).value).toBe('')
    showTab('Equipment')
    expect(screen.getByRole('textbox', { name: /other equipment \(not a supplier rental\)/i }).value).toBe('')

    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1))
    const form = posted(server)[0]
    // Before: the work description, "Cement 2 bags" and the machinery summary were posted here.
    expect([form.get('inspection_remarks'), form.get('material_used'), form.get('equipment_used')]).toEqual(['', '', ''])
    expect(form.get('detailed_remarks')).toBe('Poured the footings')
  })

  it('loads a single engineer\'s day as before: usage, day totals and the record\'s own values', async () => {
    // The record's own count is blank, so the day's total fills it, exactly as before.
    const summary = aSummary({ registers: [aRecord({ labour_worker_count: 0 })], usages: [usage(OWN_RECORD, 2)], materials: [cement(2)], dashboard: { total_workers: 7 } })
    openDay(summary)
    await workTitle()
    showTab('Labour')
    expect(screen.getByRole('spinbutton', { name: /workers on site/i }).value).toBe('7')
    showTab('Materials')
    expect(screen.getByRole('spinbutton', { name: /used today: cement/i }).value).toBe('2')
    expect(screen.getByText('Left after today: 10 bags')).toBeTruthy()
  })

  it('loads and saves remarks and notes the engineer typed, unchanged', async () => {
    const user = userEvent.setup()
    const record = aRecord({ inspection_remarks: 'Levels checked', material_used: 'Sand from the local yard', equipment_used: 'Mixer 4 hours' })
    const { server } = openDay(aSummary({ registers: [record] }))
    await workTitle()
    expect(screen.getByRole('textbox', { name: /site inspection remarks/i }).value).toBe('Levels checked')
    showTab('Materials')
    expect(screen.getByRole('textbox', { name: /material notes/i }).value).toBe('Sand from the local yard')

    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1))
    const form = posted(server)[0]
    expect([form.get('inspection_remarks'), form.get('material_used'), form.get('equipment_used')]).toEqual(['Levels checked', 'Sand from the local yard', 'Mixer 4 hours'])
  })

  it('shows and saves only this engineer\'s own record when two engineers recorded the day', async () => {
    const user = userEvent.setup()
    const theirs = aRecord({ id: OTHER_RECORD, created_by_id: OTHER_ENGINEER, created_by_name: 'Ravi Kumar', work_type: 'Brickwork', inspection_remarks: 'Their remarks', labour_worker_count: 9, labour_cost: 7200 })
    const mine = aRecord()
    // The server lists every record of the day (the other engineer's first) and adds up
    // "used today" (2 + 3) and the day's totals across both.
    const summary = aSummary({
      registers: [theirs, mine],
      usages: [usage(OTHER_RECORD, 3), usage(OWN_RECORD, 2)],
      materials: [cement(5)],
      dashboard: { total_workers: 15, labour_cost: 12000 },
    })
    const photo = { id: 'their-photo', image_url: '/files/their-photo', media_type: 'image' }
    const { server } = openDay(summary, { timeline: [aTimelineEntry(OTHER_ENGINEER, { id: 't-2', title: 'Brickwork', images: [photo] }), aTimelineEntry(SITE_ENGINEER.id)] })

    expect((await workTitle()).value).toBe('Footings')
    expect(screen.queryByDisplayValue('Brickwork')).toBeNull()
    expect(screen.queryByDisplayValue('Their remarks')).toBeNull()
    expect(screen.queryByAltText(/uploaded site photo/i)).toBeNull() // the other engineer's photo (Work Done)
    showTab('Labour')
    expect(screen.getByRole('spinbutton', { name: /workers on site/i }).value).toBe('6')
    showTab('Materials')
    const cementUsed = screen.getByRole('spinbutton', { name: /used today: cement/i })
    expect(cementUsed.value).toBe('2')
    expect(screen.getByText('Left after today: 10 bags')).toBeTruthy()

    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1))
    const form = posted(server)[0]
    expect(form.get('work_title')).toBe('Footings')
    expect(form.get('labour_worker_count')).toBe('6')
    expect(JSON.parse(form.get('material_usage'))).toEqual([{ product_id: null, material_name: 'Cement', unit: 'bags', quantity_used: 2 }])
  })

  it('starts empty for an engineer with no record yet, even when another engineer has one', async () => {
    const theirs = aRecord({ id: OTHER_RECORD, created_by_id: OTHER_ENGINEER, work_type: 'Brickwork', inspection_remarks: 'Their remarks', labour_worker_count: 9 })
    openDay(aSummary({ registers: [theirs], usages: [usage(OTHER_RECORD, 3)], materials: [cement(3)], dashboard: { total_workers: 9 } }))
    expect((await workTitle()).value).toBe('')
    expect(screen.getByRole('textbox', { name: /site inspection remarks/i }).value).toBe('')
    showTab('Materials')
    expect(screen.getByRole('spinbutton', { name: /used today: cement/i }).value).toBe('0')
    expect(screen.getByText('In stock: 10 bags')).toBeTruthy() // their 3 bags are not available again
  })

  it('keeps the work title within the stored 120 characters and says so instead of failing on save', async () => {
    const user = userEvent.setup()
    const { server } = openDay(aSummary({ registers: [aRecord()] }))
    const title = await workTitle()
    expect(title.maxLength).toBe(120)
    fireEvent.change(title, { target: { value: 'x'.repeat(130) } }) // e.g. pasted around the limit
    await saveProgress(user)
    expect((await screen.findAllByText('Keep the work title to 120 characters or fewer.', {}, FIND)).length).toBeGreaterThan(0)
    expect(posted(server)).toHaveLength(0)
  })

  it('refuses photos and videos the server would not accept before the day is saved, and keeps the rest', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const { server, container } = openDay(aSummary({ registers: [aRecord()] }))
    await workTitle()
    const [photoInput, videoInput] = container.querySelectorAll('input[type="file"]')
    expect(photoInput.accept).toBe('image/jpeg,image/png,image/webp')

    const large = (name, type, megabytes) => {
      const file = new File(['x'], name, { type })
      Object.defineProperty(file, 'size', { value: megabytes * 1024 * 1024 })
      return file
    }
    await user.upload(photoInput, [new File(['x'], 'site.heic', { type: 'image/heic' }), large('slab.png', 'image/png', 11), new File(['x'], 'ok.png', { type: 'image/png' })])
    expect(await screen.findByText('site.heic was not added: only JPG, PNG or WebP photos can be uploaded.', {}, FIND)).toBeTruthy()
    expect(screen.getByText('slab.png was not added: photos must be 10 MB or smaller.')).toBeTruthy()
    expect(screen.getByText(/1 photo\(s\) selected/)).toBeTruthy()

    await user.upload(videoInput, [new File(['x'], 'clip.avi', { type: 'video/x-msvideo' }), large('long.mp4', 'video/mp4', 101), new File(['x'], 'walk.mp4', { type: 'video/mp4' })])
    expect(await screen.findByText('clip.avi was not added: only MP4, MOV or WebM videos can be uploaded.', {}, FIND)).toBeTruthy()
    expect(screen.getByText('long.mp4 was not added: videos must be 100 MB or smaller.')).toBeTruthy()
    expect(screen.getByText(/1 video\(s\) selected/)).toBeTruthy()

    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1))
    const form = posted(server)[0]
    expect(form.getAll('images').map((file) => file.name)).toEqual(['ok.png'])
    expect(form.getAll('videos').map((file) => file.name)).toEqual(['walk.mp4'])
    // The saved day reloads, and the refused-file messages go with the selection.
    await waitFor(() => expect(within(container).queryByText(/site\.heic was not added/)).toBeNull())
  })
})

// ---- Phase 1: how the day's resources are grouped on the engineer's own calendar ----

const LABOUR_REQUEST = 'lr-0001'
const RENTAL = 'eq-0001'
const PURCHASE = 'eq-0002'
const opcCement = { id: 'stock-opc', material: 'OPC 53 Cement', unit: 'bags', product_id: null, rate: 410, minimum_stock: 0,
  received: 200, total_used: 122, remaining: 78, available: 120, used_today: 42, daily_usage: [] }  // fmt: skip
const deliveries = [
  { id: 'ol-1', request_code: 'MR-1042', material_name: 'OPC 53 Cement', quantity: 100, unit: 'bags', price: 410, amount: 41000, supplier_name: 'Sri Balaji Traders', fulfilled_at: `${DAY}T11:20:00+05:30` },
  { id: 'ol-2', request_code: 'MR-1043', material_name: 'Binding wire', quantity: 25, unit: 'kg', price: 85, amount: 2125, supplier_name: null, fulfilled_at: `${DAY}T15:05:00+05:30` },
]
const masons = { id: LABOUR_REQUEST, status: 'ACCEPTED', trade: 'Mason', supplier_name: 'Lakshmi Labour Contractors', workers_allocated: 10,
  start_date: '2026-11-25', end_date: '2026-12-20', engineer_id: SITE_ENGINEER.id }  // fmt: skip
const attendance = { id: 'att-1', labor_request_id: LABOUR_REQUEST, work_date: DAY, present_count: 8, absent_count: 1, half_day_count: 1,
  overtime_workers: 2, overtime_hours: 3, activity: 'Ground-floor brickwork', notes: '' }  // fmt: skip
const mixer = { id: RENTAL, request_kind: 'RENT', status: 'ACCEPTED', item_name: 'Concrete mixer', item_category: 'Mixer', supplier_name: 'Shree Ganesh Hire',
  quantity: 1, rate_unit: 'HOUR', unit_price: 450, start_date: '2026-11-28', end_date: '2026-12-05', engineer_id: SITE_ENGINEER.id }  // fmt: skip
const compactor = { id: PURCHASE, request_kind: 'BUY', status: 'ACCEPTED', item_name: 'Plate compactor', supplier_name: 'Shree Ganesh Hire',
  quantity: 1, unit_price: 38500, decided_at: '2026-11-20T10:00:00', start_date: null, end_date: null, engineer_id: SITE_ENGINEER.id }  // fmt: skip
const resourceDay = () => aSummary({ registers: [aRecord()], usages: [usage(OWN_RECORD, 42)], materials: [opcCement] })
const withDeliveries = () => ({ ...resourceDay(), received_orders: deliveries })
const resourceRoutes = {
  [`GET /projects/${PROJECT_ID}/labor-requests`]: { data: [masons] },
  [`GET /labor-requests/${LABOUR_REQUEST}/daily-records`]: { data: [attendance] },
  [`GET /projects/${PROJECT_ID}/equipment-requests`]: { data: [mixer, compactor] },
  [`GET /equipment-requests/${RENTAL}/usage`]: { data: [{ id: 'use-1', equipment_request_id: RENTAL, usage_date: DAY, hours_used: 8, notes: '' }] },
}
const sectionOf = (heading) => screen.getByRole('heading', { level: 3, name: heading }).closest('section')

describe('Site Engineer daily record: the day\'s resources, grouped', () => {
  it('separates materials consumed today (with available and left) from materials received today', async () => {
    openDay(withDeliveries(), { routes: resourceRoutes })
    await workTitle()
    showTab('Materials')
    const materials = sectionOf('Materials used today')
    expect(within(materials).getByRole('heading', { level: 4, name: 'Consumed today' })).toBeTruthy()
    const row = within(materials).getByRole('spinbutton', { name: /used today: opc 53 cement/i }).closest('tr')
    expect(within(row).getByRole('spinbutton').value).toBe('42')
    // Available: before this engineer's usage today. Left: after it. Nothing else deducted.
    expect(within(row).getByTestId('stock-available').textContent).toBe('120 bags')
    expect(within(row).getByTestId('stock-left').textContent).toBe('78 bags')

    const received = within(materials).getByRole('region', { name: 'Received today' })
    expect(within(received).getByRole('heading', { name: 'Received today (2)' })).toBeTruthy()
    expect(within(received).getByText('Sri Balaji Traders · MR-1042')).toBeTruthy()
    expect(within(received).getByText('Marketplace order · MR-1043')).toBeTruthy()
    expect(within(received).getByText('100 bags')).toBeTruthy()
    expect(within(received).getByText('25 kg')).toBeTruthy()
    expect(within(materials).queryByText('Received on this date (2)')).toBeNull() // the builder's collapsed list
  })

  it('shows each crew by trade with its saved attendance, and calls the activity Work performed', async () => {
    openDay(resourceDay(), { routes: resourceRoutes })
    await workTitle()
    showTab('Labour')
    const labour = sectionOf('Labour')
    const crews = await within(labour).findByRole('list', { name: 'Labour' }, FIND)
    // Present = present + half-day, exactly as the day's crew total counts it.
    await waitFor(() => expect(within(crews).getByRole('listitem').textContent).toBe('Mason9/10'))
    const card = within(labour).getByText('Lakshmi Labour Contractors').closest('.rounded-lg')
    expect(within(card).getByText('Mason')).toBeTruthy() // the trade badge
    expect(within(card).getByText('9 of 10 present')).toBeTruthy()
    expect(within(labour).getByRole('textbox', { name: 'Work performed' }).value).toBe('Ground-floor brickwork')
    expect(within(labour).queryByRole('textbox', { name: 'Activity' })).toBeNull()
    // Payments stay where they were, in the Labour section.
    expect(within(labour).getByText(/Payments recorded/)).toBeTruthy()
  })

  it('groups equipment into rented, purchased and other / owned, and names other site expenses', async () => {
    openDay(resourceDay(), { routes: resourceRoutes })
    await workTitle()
    showTab('Equipment')
    const equipment = sectionOf('Equipment')
    expect(within(equipment).getByRole('heading', { level: 4, name: 'Rented (1)' })).toBeTruthy()
    expect(await within(equipment).findByText('Concrete mixer · Mixer', {}, FIND)).toBeTruthy()
    await waitFor(() => expect(within(equipment).getAllByText(/3,600/).length).toBeGreaterThan(0)) // 8 h × 450, the existing rule
    expect(within(equipment).getByRole('heading', { level: 4, name: 'Purchased (1)' })).toBeTruthy()
    expect(within(equipment).getByText('Plate compactor × 1')).toBeTruthy()
    expect(within(equipment).getByText(/Shree Ganesh Hire · Bought /)).toBeTruthy()
    expect(within(equipment).getByRole('heading', { level: 4, name: 'Other / owned' })).toBeTruthy()
    expect(within(equipment).getByRole('textbox', { name: /other equipment \(not a supplier rental\)/i })).toBeTruthy()
    showTab('Costs & Summary')
    expect(sectionOf('Other site expenses')).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 3, name: 'Equipment & other expenses' })).toBeNull()
  })

  it('still posts exactly the same daily record when saved', async () => {
    const user = userEvent.setup()
    const { server } = openDay(withDeliveries(), { routes: resourceRoutes })
    await workTitle()
    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1))
    const form = posted(server)[0]
    expect([...form.keys()].sort()).toEqual(['action', 'activity_category', 'activity_unit', 'boq_reference', 'completed_quantity',
      'detailed_remarks', 'equipment_cost', 'equipment_used', 'inspection_remarks', 'labour_cost', 'labour_worker_count',
      'material_cost', 'material_usage', 'material_used', 'planned_quantity', 'total_expenses', 'work_date', 'work_title'])  // fmt: skip
    expect(JSON.parse(form.get('material_usage'))).toEqual([{ product_id: null, material_name: 'OPC 53 Cement', unit: 'bags', quantity_used: 42 }])
  })
})

describe('the builder reads the day exactly as before', () => {
  it('keeps the existing headings, the collapsed received list and the labour card wording', async () => {
    const builder = anAccount({ role: 'BUILDER', id: '0190a8b2-4c1e-7aa0-9f00-0000000000b1', name: 'Rao Builders' })
    installFakeServer(dayRoutes(withDeliveries(), { routes: resourceRoutes }))
    const store = createAppStore({ auth: { ...initialAuthState, ...signedInAs(builder) } })
    render(
      <AppProviders store={store}>
        <MemoryRouter initialEntries={[`/?project=${PROJECT_ID}&date=${DAY}`]}>
          <SiteEngineerDashboard inAddress projectList={[anAssignedProject()]} />
        </MemoryRouter>
      </AppProviders>,
    )
    expect(await screen.findByRole('heading', { level: 3, name: 'Equipment & other expenses' }, FIND)).toBeTruthy()
    expect(screen.getByRole('heading', { level: 3, name: 'Other expenses' })).toBeTruthy()
    expect(screen.getByText('Received on this date (2)')).toBeTruthy()
    expect(screen.queryByText('Consumed today')).toBeNull()
    expect(screen.queryByText('Received today (2)')).toBeNull()
    expect(screen.queryByText('Rented (1)')).toBeNull()
    expect(screen.queryByTestId('stock-available')).toBeNull()
    const card = (await screen.findByText('Lakshmi Labour Contractors · Mason', {}, FIND)).closest('.rounded-lg')
    expect(within(card).getByRole('textbox', { name: 'Activity' })).toBeTruthy()
    expect(within(card).queryByText('9 of 10 present')).toBeNull() // no attendance chip on the builder's card
    expect(screen.queryByRole('list', { name: 'Labour' })).toBeNull() // no crew strip
    expect(screen.queryByRole('tablist')).toBeNull() // the builder reads one long page, as before
  })
})

// ---- The reference layout: summary cards, five tabs over one record, Work Done summaries ----

describe('Site Engineer day: summary cards and tabs', () => {
  it('shows the six summary cards from the day\'s own figures', async () => {
    openDay(withDeliveries(), { routes: resourceRoutes })
    await workTitle()
    const card = (label) => screen.getByText(label, { selector: 'p' }).parentElement
    await waitFor(() => expect(card('Labour').textContent).toContain('9 Workers')) // present + half-day of the crew
    expect(card('Work Status').textContent).toContain('In progress')
    expect(card('Materials Used').textContent).toMatch(/1 material\(s\).*17,220/) // 42 bags x 410
    await waitFor(() => expect(card('Equipment').textContent).toMatch(/1 rented.*3,600/)) // the existing charge rule
    expect(card('Day Total').textContent).toMatch(/25,620/) // 17,220 materials + 4,800 labour + 3,600 rental
    expect(card('Project Progress')).toBeTruthy()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Work Done', 'Materials', 'Labour', 'Equipment', 'Costs & Summary'])
  })

  it('says Not recorded yet for a day without a record', async () => {
    openDay(aSummary())
    await workTitle()
    expect(screen.getByText('Work Status', { selector: 'p' }).parentElement.textContent).toContain('Not recorded yet')
  })

  it('keeps everything typed when switching tabs, a labour card included, and saves it all at once', async () => {
    const user = userEvent.setup()
    const { server } = openDay(resourceDay(), { routes: resourceRoutes })
    const title = await workTitle()
    await user.clear(title)
    await user.type(title, 'Ground-floor slab')
    showTab('Materials')
    const cement = screen.getByRole('spinbutton', { name: /used today: opc 53 cement/i })
    await user.clear(cement)
    await user.type(cement, '50')
    showTab('Labour')
    const performed = await screen.findByRole('textbox', { name: 'Work performed' }, FIND)
    await waitFor(() => expect(performed.value).toBe('Ground-floor brickwork'))
    await user.clear(performed)
    await user.type(performed, 'Columns, grid B')
    showTab('Costs & Summary')
    showTab('Work Done')
    expect(screen.getByRole('textbox', { name: /work title/i }).value).toBe('Ground-floor slab')
    showTab('Materials')
    expect(screen.getByRole('spinbutton', { name: /used today: opc 53 cement/i }).value).toBe('50')
    showTab('Labour')
    expect(screen.getByRole('textbox', { name: 'Work performed' }).value).toBe('Columns, grid B') // the card kept its edit

    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1)) // one save, one record
    const form = posted(server)[0]
    expect(form.get('work_title')).toBe('Ground-floor slab')
    expect(JSON.parse(form.get('material_usage'))[0].quantity_used).toBe(50)
  })

  it('opens the tab with the problem when a save is refused', async () => {
    const user = userEvent.setup()
    const { server } = openDay(resourceDay(), { routes: resourceRoutes })
    await workTitle()
    showTab('Materials')
    const cement = screen.getByRole('spinbutton', { name: /used today: opc 53 cement/i })
    await user.clear(cement)
    await user.type(cement, '999') // more than the 120 bags available
    showTab('Work Done')
    await saveProgress(user)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Materials' }).getAttribute('aria-selected')).toBe('true'))
    expect(posted(server)).toHaveLength(0)
    showTab('Work Done')
    await user.clear(screen.getByRole('textbox', { name: /work title/i }))
    showTab('Materials')
    await saveProgress(user)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Work Done' }).getAttribute('aria-selected')).toBe('true'))
    expect(posted(server)).toHaveLength(0)
  })

  it('folds the day\'s materials, labour and equipment under Work Done, each opening its tab', async () => {
    const user = userEvent.setup()
    openDay(withDeliveries(), { routes: resourceRoutes })
    await workTitle()
    const summary = (text) => screen.getByText(text).closest('details')
    const materials = summary('Materials Used Today')
    expect(within(materials).getByText('Received (2)')).toBeTruthy()
    expect(within(materials).getByText('Used (1)')).toBeTruthy()
    expect(within(materials).getByText(/Cost: .*17,220/)).toBeTruthy()
    const labour = summary('Labour attendance, count and cost.')
    await waitFor(() => expect(within(labour).getByText('Workers (9)')).toBeTruthy())
    expect(within(labour).getByText(/Labour Cost: .*4,800/)).toBeTruthy()
    const equipment = summary('Equipment rentals, usage and other equipment.')
    expect(within(equipment).getByText('Rented (1)')).toBeTruthy()

    await user.click(within(materials).getByText('Materials Used Today'))
    expect(materials.open).toBe(true)
    expect(within(materials).getByText('Used: OPC 53 Cement')).toBeTruthy()
    expect(within(materials).getByText('Received: Binding wire')).toBeTruthy()
    await user.click(within(materials).getByRole('button', { name: 'Open Materials' }))
    expect(screen.getByRole('tab', { name: 'Materials' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('spinbutton', { name: /used today: opc 53 cement/i })).toBeTruthy()

    showTab('Work Done')
    await user.click(within(equipment).getByText('Equipment rentals, usage and other equipment.'))
    await waitFor(() => expect(within(equipment).getByText(/8 h · .*3,600/)).toBeTruthy())
    await user.click(within(equipment).getByRole('button', { name: 'Open Equipment' }))
    expect(screen.getByRole('tab', { name: 'Equipment' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('Other / owned equipment (option A: existing text and cost, no count)', () => {
  it('lists the owned equipment description and its cost, and counts nothing', async () => {
    const user = userEvent.setup()
    openDay(aSummary({ registers: [aRecord({ equipment_used: 'JCB 3DX 4 hours, own', equipment_cost: 6000 })] }))
    await workTitle()
    const equipment = screen.getByText('Equipment rentals, usage and other equipment.').closest('details')
    expect(within(equipment).getByText(/Cost: .*6,000/)).toBeTruthy()
    expect(within(equipment).queryByText(/Owned \(/)).toBeNull() // no owned count chip
    await user.click(within(equipment).getByText('Equipment rentals, usage and other equipment.'))
    expect(within(equipment).getByText('Other / owned: JCB 3DX 4 hours, own')).toBeTruthy()
  })

  it('still lists an owned cost entered without a description', async () => {
    const user = userEvent.setup()
    openDay(aSummary({ registers: [aRecord({ equipment_used: null, equipment_cost: 1500 })] }))
    await workTitle()
    const equipment = screen.getByText('Equipment rentals, usage and other equipment.').closest('details')
    await user.click(within(equipment).getByText('Equipment rentals, usage and other equipment.'))
    const line = within(equipment).getByText('Other / owned').closest('p')
    expect(line.textContent).toMatch(/1,500/)
  })
})

describe('several site photos and videos in one day', () => {
  it('adds each pick to the photos already chosen (one per pick, as a phone gallery does) and saves them all', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const { server, container } = openDay(aSummary({ registers: [aRecord()] }))
    await workTitle()
    const photo = (name) => new File(['x'], name, { type: 'image/jpeg', lastModified: 1 })
    const photoInput = () => container.querySelectorAll('input[type="file"]')[0]
    await user.upload(photoInput(), photo('slab-1.jpg'))
    await user.upload(photoInput(), photo('slab-2.jpg'))
    await user.upload(photoInput(), [photo('slab-3.jpg'), photo('slab-4.jpg')])
    await user.upload(photoInput(), photo('slab-2.jpg')) // the same photo again: not added twice
    expect(screen.getByText(/4 photo\(s\) selected/)).toBeTruthy()
    expect(photoInput().value).toBe('') // cleared, so the next pick always counts
    await user.upload(container.querySelectorAll('input[type="file"]')[1], new File(['x'], 'walk.mp4', { type: 'video/mp4' }))

    // The cross on a preview still removes just that photo.
    await user.click(screen.getAllByRole('button', { name: /remove photo/i })[0])
    expect(screen.getByText(/3 photo\(s\) selected/)).toBeTruthy()

    await saveProgress(user)
    await waitFor(() => expect(posted(server)).toHaveLength(1))
    const form = posted(server)[0]
    expect(form.getAll('images').map((file) => file.name)).toEqual(['slab-2.jpg', 'slab-3.jpg', 'slab-4.jpg'])
    expect(form.getAll('videos').map((file) => file.name)).toEqual(['walk.mp4'])
  })
})

// ---- Worker-wise attendance is the source of a worker-managed crew's counts ----

const managedMasons = { ...masons, worker_managed: true, workers_named: 3 }
const workerDay = { ...attendance, present_count: 2, absent_count: 0, half_day_count: 1, leave_count: 0, labour_days: 2.5,
  workers_marked: 3, workers_on_day: 3, overtime_workers: 0, overtime_hours: 0, counts_source: 'WORKERS' }  // fmt: skip
const managedRoutes = (record) => ({
  ...resourceRoutes,
  [`GET /projects/${PROJECT_ID}/labor-requests`]: { data: [managedMasons] },
  [`GET /labor-requests/${LABOUR_REQUEST}/daily-records`]: { data: record ? [record] : [] },
  [`GET /labor-requests/${LABOUR_REQUEST}/workers`]: { data: [] },
  [`GET /labor-requests/${LABOUR_REQUEST}/worker-attendance`]: { data: [] },
  [`GET /labor-requests/${LABOUR_REQUEST}/disputes`]: { data: [] },
  [`PUT /labor-requests/${LABOUR_REQUEST}/daily-records/${DAY}`]: { data: record },
})
const bodyOf = (request) => (typeof request.data === 'string' ? JSON.parse(request.data) : request.data)
async function labourCard() {
  showTab('Labour')
  const labour = sectionOf('Labour')
  await within(labour).findByText('Lakshmi Labour Contractors', {}, FIND)
  return within(labour).getByText('Lakshmi Labour Contractors').closest('.rounded-lg')
}

describe('a crew whose workers are named: counts come from the worker-wise attendance', () => {
  it('shows the calculated counts read-only, with labour days and workers marked, and saves only the notes', async () => {
    const user = userEvent.setup()
    const { server } = openDay(resourceDay(), { routes: managedRoutes(workerDay) })
    await workTitle()
    const card = await labourCard()
    await waitFor(() => expect(within(card).getByText('2.5 labour days')).toBeTruthy())
    expect(within(card).getByText('3 of 10 present')).toBeTruthy() // the headcount stays separate
    expect(within(card).getByText(/3 of 3 workers marked/)).toBeTruthy()
    const presentField = within(card).getByRole('spinbutton', { name: 'Present' })
    expect([presentField.value, presentField.disabled]).toEqual(['2', true])
    expect(within(card).getByRole('spinbutton', { name: 'Half Day' }).disabled).toBe(true)

    const performed = within(card).getByRole('textbox', { name: 'Work performed' })
    await user.clear(performed)
    await user.type(performed, 'Columns, grid B')
    await user.click(within(card).getByRole('button', { name: 'Update Attendance' }))
    await waitFor(() => expect(server.calls(`PUT /labor-requests/${LABOUR_REQUEST}/daily-records/${DAY}`)).toHaveLength(1))
    const sent = bodyOf(server.calls(`PUT /labor-requests/${LABOUR_REQUEST}/daily-records/${DAY}`)[0])
    expect(sent).toEqual({ activity: 'Columns, grid B', notes: null }) // no counts
  })

  it('shows no totals, not zeros, for a day with only a note', async () => {
    openDay(resourceDay(), { routes: managedRoutes({ ...workerDay, present_count: 0, half_day_count: 0, labour_days: 0,
      workers_marked: 0, counts_source: null, notes: 'Crew arriving at noon' }) })  // fmt: skip
    await workTitle()
    const card = await labourCard()
    await waitFor(() => expect(within(card).getByText('not recorded yet')).toBeTruthy())
    expect(within(card).queryByText(/labour days/)).toBeNull()
    expect(within(card).getByRole('spinbutton', { name: 'Present' }).value).toBe('')
  })

  it('keeps a day recorded as counts before the workers were named as it was, and says so', async () => {
    openDay(resourceDay(), { routes: managedRoutes({ ...attendance, leave_count: null, labour_days: 8.5, workers_marked: 10,
      workers_on_day: null, counts_source: 'COUNTS' }) })  // fmt: skip
    await workTitle()
    const card = await labourCard()
    await waitFor(() => expect(within(card).getByText('8.5 labour days')).toBeTruthy())
    expect(within(card).getByText(/Recorded as counts before workers were named/)).toBeTruthy()
    expect(within(card).getByRole('spinbutton', { name: 'Present' }).value).toBe('8')
  })

  it('a back-filled day: the worker-wise totals decide it and the older count record is shown apart', async () => {
    openDay(resourceDay(), { routes: managedRoutes({ ...workerDay, count_history: { present_count: 8, absent_count: 1,
      half_day_count: 1, overtime_workers: 2, overtime_hours: 3, labour_days: 8.5 } }) })  // fmt: skip
    await workTitle()
    const card = await labourCard()
    await waitFor(() => expect(within(card).getByText('2.5 labour days')).toBeTruthy())
    expect(within(card).getByRole('spinbutton', { name: 'Present' }).value).toBe('2')
    expect(within(card).getByText(/A count record made before the worker-wise attendance is kept: 8 present, 1 half day, 1 absent \(8\.5 labour days\)/)).toBeTruthy()
  })

  it('a crew with no named worker keeps the editable count form', async () => {
    openDay(resourceDay(), { routes: resourceRoutes })
    await workTitle()
    const card = await labourCard()
    await waitFor(() => expect(within(card).getByRole('spinbutton', { name: 'Present' }).value).toBe('8'))
    expect(within(card).getByRole('spinbutton', { name: 'Present' }).disabled).toBe(false)
    expect(within(card).queryByText(/worker-wise attendance/)).toBeNull()
  })
})
