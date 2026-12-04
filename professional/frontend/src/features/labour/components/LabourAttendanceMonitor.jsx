/**
 * The Labour Supplier's attendance monitoring: read-only. Every day here was recorded
 * by a Site Engineer; the supplier reads it, summarises it and may raise a dispute (the
 * original record is kept by the server). There is no control here that writes a day or
 * decides overtime: the server refuses both to a supplier anyway.
 */
import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { DisclaimerNote } from '../../../shared/ui/DisclaimerNote.jsx'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import {
  fetchSupplierAttendanceSummary, fetchSupplierDisputes, fetchSupplierMonthlyReport, fetchSupplierWorkerAttendance,
  laborErrorMessage, localIsoDate, raiseAttendanceDispute,
} from '../labourApi.js'
import { LaborDialog, formatLaborDate } from './SupplierLaborSections.jsx'
import { AttendanceStatus, AttendanceTable, Notice, StatCard, inputClass, labelClass } from './WorkerRegisterSection.jsx'
import { AttendanceHistoryButton } from './AttendanceHistory.jsx'

const TABS = ['daily', 'summary', 'monthly', 'disputes']
const STATUSES = ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE']

function useLoad(loader, deps) {
  const { t } = useLanguage()
  const [state, setState] = useState({ loading: true, data: null, error: '' })
  const load = useCallback(() => {
    setState((current) => ({ ...current, loading: true }))
    return loader()
      .then((data) => setState({ loading: false, data, error: '' }))
      .catch((error) => setState({ loading: false, data: null, error: laborErrorMessage(error, t('labor.error.attendanceLoad')) }))
  }, deps)
  useEffect(() => { load() }, [load])
  return [state, load]
}

function Loading({ state, children }) {
  const { t } = useLanguage()
  if (state.loading && !state.data) return <p className="flex items-center gap-2 py-4 text-xs font-semibold text-graphite/50"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('labor.attendance.loading')}</p>
  if (state.error) return <Notice notice={{ tone: 'error', text: state.error }} />
  return children
}

function StatusCards({ counts }) {
  const { t } = useLanguage()
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      <StatCard label={t('labor.attendanceStatus.PRESENT')} value={counts.present} tone="text-emerald-700" />
      <StatCard label={t('labor.attendanceStatus.ABSENT')} value={counts.absent} tone="text-rose-600" />
      <StatCard label={t('labor.attendanceStatus.HALF_DAY')} value={counts.half_day} tone="text-amber-600" />
      <StatCard label={t('labor.attendanceStatus.LEAVE')} value={counts.leave} tone="text-sky-700" />
      <StatCard label={t('labor.field.otHours')} value={counts.overtime_hours} />
      <StatCard label={t('labor.overtime.PENDING')} value={counts.overtime_hours_by_status?.pending ?? 0} tone="text-orange-600" />
    </div>
  )
}

function DisputeDialog({ day, onClose, onDone }) {
  const { t } = useLanguage()
  const [form, setForm] = useState({ reason: '', proposed_status: '', proposed_overtime_hours: '' })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }))
  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setNotice(null)
    try {
      await raiseAttendanceDispute(day.id, {
        reason: form.reason,
        proposed_status: form.proposed_status || null,
        proposed_overtime_hours: form.proposed_overtime_hours === '' ? null : Number(form.proposed_overtime_hours),
      })
      onDone()
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.dispute.failed')) })
      setBusy(false)
    }
  }
  return (
    <LaborDialog title={t('labor.dispute.title', { worker: day.worker_name, date: formatLaborDate(day.work_date) })} onClose={onClose}>
      <form onSubmit={submit} className="grid gap-2.5">
        <p className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-graphite/70">
          {t('labor.dispute.recorded')} <AttendanceStatus status={day.status} /> · {t('labor.field.otHours')}: {day.overtime_hours}
        </p>
        <label><span className={labelClass}>{t('labor.dispute.reason')}</span><textarea required minLength={3} maxLength={2000} rows={3} value={form.reason} onChange={set('reason')} className={`${inputClass} !h-auto py-2`} /></label>
        <div className="grid grid-cols-2 gap-2.5">
          <label><span className={labelClass}>{t('labor.dispute.proposedStatus')}</span>
            <select value={form.proposed_status} onChange={set('proposed_status')} className={inputClass}>
              <option value="">{t('labor.dispute.noChange')}</option>
              {STATUSES.map((status) => <option key={status} value={status}>{t(`labor.attendanceStatus.${status}`)}</option>)}
            </select>
          </label>
          <label><span className={labelClass}>{t('labor.dispute.proposedOvertime')}</span><input type="number" min="0" max="24" step="0.5" value={form.proposed_overtime_hours} onChange={set('proposed_overtime_hours')} className={inputClass} /></label>
        </div>
        <p className="text-[11px] font-semibold text-graphite/55">{t('labor.dispute.keepsOriginal')}</p>
        <Notice notice={notice} />
        <button type="submit" disabled={busy} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-amber-600 text-xs font-extrabold text-white hover:bg-amber-700 disabled:opacity-60">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{t('labor.dispute.submit')}
        </button>
      </form>
    </LaborDialog>
  )
}

function DailyTab({ trades }) {
  const { t, td } = useLanguage()
  const [filters, setFilters] = useState({ date: localIsoDate(), trade: '', status: '' })
  const [disputing, setDisputing] = useState(null)
  const [notice, setNotice] = useState(null)
  const [state, load] = useLoad(
    () => fetchSupplierWorkerAttendance(Object.fromEntries(Object.entries(filters).filter(([, value]) => value))),
    [filters.date, filters.trade, filters.status],
  )
  const set = (field) => (event) => setFilters((current) => ({ ...current, [field]: event.target.value }))
  const rows = state.data || []
  const counts = { present: 0, absent: 0, half_day: 0, leave: 0, overtime_hours: 0, overtime_hours_by_status: { pending: 0 } }
  rows.forEach((row) => {
    counts[row.status.toLowerCase()] += 1
    counts.overtime_hours += row.overtime_hours
    if (row.overtime_status === 'PENDING') counts.overtime_hours_by_status.pending += row.overtime_hours
  })
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="w-40 max-sm:w-auto max-sm:flex-1"><span className={labelClass}>{t('labor.field.date')}</span><input type="date" value={filters.date} max={localIsoDate()} onChange={set('date')} className={inputClass} /></label>
        <label className="w-40 max-sm:w-auto max-sm:flex-1"><span className={labelClass}>{t('labor.field.trade')}</span>
          <select value={filters.trade} onChange={set('trade')} className={inputClass}><option value="">{t('labor.worker.allTrades')}</option>{trades.map((trade) => <option key={trade} value={trade}>{td(trade)}</option>)}</select>
        </label>
        <label className="w-36 max-sm:basis-full"><span className={labelClass}>{t('labor.worker.status')}</span>
          <select value={filters.status} onChange={set('status')} className={inputClass}><option value="">{t('labor.worker.allStatuses')}</option>{STATUSES.map((status) => <option key={status} value={status}>{t(`labor.attendanceStatus.${status}`)}</option>)}</select>
        </label>
      </div>
      <StatusCards counts={counts} />
      <Notice notice={notice} />
      <Loading state={state}><AttendanceTable rows={rows} onDispute={setDisputing} /></Loading>
      {disputing && <DisputeDialog day={disputing} onClose={() => setDisputing(null)} onDone={() => { setDisputing(null); setNotice({ tone: 'ok', text: t('labor.dispute.raised') }); load() }} />}
    </div>
  )
}

function SummaryTab() {
  const { t, td } = useLanguage()
  const today = localIsoDate()
  const [range, setRange] = useState({ from: `${today.slice(0, 8)}01`, to: today })
  const [state] = useLoad(() => fetchSupplierAttendanceSummary(range.from, range.to), [range.from, range.to])
  const data = state.data
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="w-40 max-sm:w-auto max-sm:flex-1"><span className={labelClass}>{t('labor.report.from')}</span><input type="date" value={range.from} onChange={(event) => setRange((current) => ({ ...current, from: event.target.value }))} className={inputClass} /></label>
        <label className="w-40 max-sm:w-auto max-sm:flex-1"><span className={labelClass}>{t('labor.report.to')}</span><input type="date" value={range.to} onChange={(event) => setRange((current) => ({ ...current, to: event.target.value }))} className={inputClass} /></label>
      </div>
      <Loading state={state}>
        {data && (
          <>
            <StatusCards counts={data} />
            <div className="grid gap-3 lg:grid-cols-2">
              <section>
                <h4 className="mb-1 text-[11px] font-extrabold uppercase tracking-wide text-graphite/55">{t('labor.report.byTrade')}</h4>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs" data-testid="trade-summary">
                    <thead className="bg-slate-50 text-[10px] font-extrabold uppercase text-graphite/50"><tr>
                      <th className="px-2.5 py-1.5 text-start">{t('labor.field.trade')}</th>
                      {STATUSES.map((status) => <th key={status} className="px-2 py-1.5 text-center">{t(`labor.attendanceStatus.${status}`)}</th>)}
                      <th className="px-2 py-1.5 text-center">{t('labor.field.otHours')}</th>
                    </tr></thead>
                    <tbody className="divide-y divide-slate-100 font-semibold">
                      {data.by_trade.length ? data.by_trade.map((row) => (
                        <tr key={row.trade}><td className="px-2.5 py-1.5 font-extrabold">{td(row.trade)}</td>
                          {STATUSES.map((status) => <td key={status} className="px-2 py-1.5 text-center tabular-nums">{row[status.toLowerCase()]}</td>)}
                          <td className="px-2 py-1.5 text-center tabular-nums">{row.overtime_hours}</td></tr>
                      )) : <tr><td colSpan={6} className="px-2.5 py-3 text-center text-graphite/50">{t('labor.attendance.none')}</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>
              <section>
                <h4 className="mb-1 text-[11px] font-extrabold uppercase tracking-wide text-graphite/55">{t('labor.report.projectAllocation')}</h4>
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs" data-testid="project-allocation">
                  {data.project_allocation.length ? data.project_allocation.map((row) => (
                    <li key={row.labor_request_id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                      <span className="min-w-0 truncate font-extrabold text-graphite">{row.project_title} · {td(row.trade)}</span>
                      <span className="shrink-0 font-semibold tabular-nums text-graphite/70">{t('labor.worker.namedOf', { named: row.workers_named, allocated: row.workers_allocated })}</span>
                    </li>
                  )) : <li className="px-2.5 py-3 text-center text-graphite/50">{t('labor.report.noAllocation')}</li>}
                </ul>
              </section>
            </div>
          </>
        )}
      </Loading>
    </div>
  )
}

function MonthlyTab() {
  const { t, td } = useLanguage()
  const [month, setMonth] = useState(localIsoDate().slice(0, 7))
  const [state] = useLoad(() => fetchSupplierMonthlyReport(month), [month])
  const data = state.data
  return (
    <div className="space-y-3">
      <label className="block w-44"><span className={labelClass}>{t('labor.report.month')}</span><input type="month" value={month} onChange={(event) => setMonth(event.target.value)} className={inputClass} /></label>
      <Loading state={state}>
        {data && (
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[640px] text-xs" data-testid="monthly-report">
              <thead className="bg-slate-50 text-[10px] font-extrabold uppercase text-graphite/50"><tr>
                <th className="px-2.5 py-1.5 text-start">{t('labor.worker.worker')}</th><th className="px-2.5 py-1.5 text-start">{t('labor.field.trade')}</th>
                {STATUSES.map((status) => <th key={status} className="px-2 py-1.5 text-center">{t(`labor.attendanceStatus.${status}`)}</th>)}
                <th className="px-2 py-1.5 text-center">{t('labor.report.days')}</th><th className="px-2 py-1.5 text-center">{t('labor.field.otHours')}</th>
                <th className="px-2 py-1.5 text-center">{t('labor.overtime.APPROVED')}</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100 font-semibold">
                {data.workers.map((line) => (
                  <tr key={line.worker_id}>
                    <td className="px-2.5 py-1.5"><span className="font-extrabold">{line.worker_code}</span> {line.worker_name}</td>
                    <td className="px-2.5 py-1.5">{td(line.trade)}</td>
                    {STATUSES.map((status) => <td key={status} className="px-2 py-1.5 text-center tabular-nums">{line[status.toLowerCase()]}</td>)}
                    <td className="px-2 py-1.5 text-center tabular-nums">{line.days_recorded}</td>
                    <td className="px-2 py-1.5 text-center tabular-nums">{line.overtime_hours}</td>
                    <td className="px-2 py-1.5 text-center tabular-nums">{line.overtime_hours_by_status.approved}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-extrabold"><tr>
                <td className="px-2.5 py-1.5" colSpan={2}>{t('labor.report.total')}</td>
                {STATUSES.map((status) => <td key={status} className="px-2 py-1.5 text-center tabular-nums">{data.totals[status.toLowerCase()]}</td>)}
                <td className="px-2 py-1.5 text-center tabular-nums">{data.totals.days_recorded}</td>
                <td className="px-2 py-1.5 text-center tabular-nums">{data.totals.overtime_hours}</td>
                <td className="px-2 py-1.5 text-center tabular-nums">{data.totals.overtime_hours_by_status.approved}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
      </Loading>
    </div>
  )
}

// The disputes of one list, for the supplier (read), the Site Engineer and the project's
// builder (decide: `onResolve(dispute, 'ACCEPT' | 'REJECT', note)`; `busyId` while one is sent).
export function DisputeList({ disputes, onResolve = null, busyId = null, showProject = false }) {
  const { t } = useLanguage()
  const [notes, setNotes] = useState({})
  if (!disputes.length) return <p className="rounded-lg bg-slate-50 px-3 py-3 text-center text-xs font-semibold text-graphite/50">{t('labor.dispute.none')}</p>
  const tone = { OPEN: 'bg-amber-50 text-amber-700', ACCEPTED: 'bg-emerald-50 text-emerald-700', REJECTED: 'bg-slate-100 text-slate-600' }
  return (
    <ul className="space-y-2" data-testid="dispute-list">
      {disputes.map((dispute) => (
        <li key={dispute.id} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 font-extrabold text-graphite">
              {dispute.worker_code} · {dispute.worker_name} · {formatLaborDate(dispute.work_date)}
              {showProject && dispute.project_title && <span className="block text-[11px] font-semibold text-graphite/55">{dispute.project_title}{dispute.raised_by_name ? ` · ${dispute.raised_by_name}` : ''}</span>}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <AttendanceHistoryButton attendanceId={dispute.attendance_id} title={`${dispute.worker_name || dispute.worker_code || ''} · ${formatLaborDate(dispute.work_date)}`} />
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${tone[dispute.status]}`}>{t(`labor.dispute.status.${dispute.status}`)}</span>
            </span>
          </div>
          <p className="mt-1 font-semibold text-graphite/75">{dispute.reason}</p>
          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-graphite/60">
            {t('labor.dispute.original')} <AttendanceStatus status={dispute.original_record.status} /> {dispute.original_record.overtime_hours}h
            {(dispute.proposed_status || dispute.proposed_overtime_hours != null) && (
              <>{' · '}{t('labor.dispute.proposed')} {dispute.proposed_status && <AttendanceStatus status={dispute.proposed_status} />}{dispute.proposed_overtime_hours != null && ` ${dispute.proposed_overtime_hours}h`}</>
            )}
          </p>
          {dispute.resolution_note && <p className="mt-1 text-[11px] font-semibold text-graphite/60">{t('labor.dispute.decision', { name: dispute.resolved_by_name || '—' })}: {dispute.resolution_note}</p>}
          {onResolve && dispute.status === 'OPEN' && (
            <div className="mt-2 flex flex-wrap gap-2">
              <input value={notes[dispute.id] || ''} onChange={(event) => setNotes((current) => ({ ...current, [dispute.id]: event.target.value }))}
                placeholder={t('labor.overtime.notePh')} aria-label={t('labor.dispute.notePh', { name: dispute.worker_name || '' })} maxLength={2000}
                className="h-7 min-w-0 flex-1 rounded-md max-sm:basis-full sm:basis-40 border border-slate-200 px-2 text-[11px] font-semibold outline-none focus:border-brand-500" />
              <button type="button" disabled={busyId === dispute.id} onClick={() => onResolve(dispute, 'ACCEPT', notes[dispute.id])} className="h-7 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50">{t('labor.dispute.accept')}</button>
              <button type="button" disabled={busyId === dispute.id} onClick={() => onResolve(dispute, 'REJECT', notes[dispute.id])} className="h-7 rounded-lg border border-slate-200 px-2.5 text-[11px] font-extrabold text-graphite hover:bg-slate-50 disabled:opacity-50">{t('labor.dispute.reject')}</button>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

function DisputesTab() {
  const [state] = useLoad(() => fetchSupplierDisputes(), [])
  return <Loading state={state}><DisputeList disputes={state.data || []} /></Loading>
}

export function LabourAttendanceMonitor({ trades = [] }) {
  const { t } = useLanguage()
  const [tab, setTab] = useState('daily')
  return (
    <section className="space-y-3" data-testid="labour-attendance-monitor">
      <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800">{t('labor.monitor.readOnly')}</p>
      <div className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1" role="tablist">
        {TABS.map((id) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`inline-flex h-9 shrink-0 items-center rounded-lg px-3 text-xs font-extrabold transition ${tab === id ? 'bg-brand-700 text-white' : 'text-graphite/60 hover:bg-slate-50'}`}>
            {t(`labor.monitor.tab.${id}`)}
          </button>
        ))}
      </div>
      {tab === 'daily' && <DailyTab trades={trades} />}
      {tab === 'summary' && <SummaryTab />}
      {tab === 'monthly' && <MonthlyTab />}
      {tab === 'disputes' && <DisputesTab />}
      <DisclaimerNote kind="labour" />
    </section>
  )
}
