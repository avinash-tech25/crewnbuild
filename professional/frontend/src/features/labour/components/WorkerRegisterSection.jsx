/**
 * A Labour Supplier's Worker Register: summary cards, trade-wise counts, search and
 * filters, the workers table, add / edit / activate / deactivate, a worker's profile,
 * and naming workers on an accepted request.
 *
 * The server is the authority: the trades come from GET /labor/trades, the Worker ID is
 * issued by the server, and every refusal is shown as it was sent. A worker is never
 * deleted here, only deactivated, so their attendance history stays.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Camera, Eye, Loader2, Pencil, Plus, Power, Search, UserPlus, Users, X } from 'lucide-react'
import EmptyState from '../../../shared/dashboard/EmptyState.jsx'
import { SmartImage } from '../../../shared/ui/ui.jsx'
import { imageUrl } from '../../../shared/api/apiClient.js'
import { uploadLocalFile } from '../../../shared/api/uploadApi.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import {
  allocateRequestWorkers, createLabourWorker, fetchLabourWorker, fetchLabourWorkers, fetchRequestWorkers,
  laborErrorMessage, releaseRequestWorker, updateLabourWorker,
} from '../labourApi.js'
import { LaborDialog, formatLaborDate } from './SupplierLaborSections.jsx'
import { AttendanceHistoryButton } from './AttendanceHistory.jsx'

export const inputClass = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-semibold text-graphite outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20'
export const labelClass = 'mb-1 block text-[11px] font-extrabold uppercase tracking-wide text-graphite/55'

export function Notice({ notice }) {
  if (!notice?.text) return null
  return <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-lg px-3 py-2 text-xs font-bold ${notice.tone === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-800'}`}>{notice.text}</p>
}

// A wider dialog than LaborDialog, for tables (the same surface and close button).
export function WideDialog({ title, onClose, children }) {
  const { t } = useLanguage()
  return (
    <div className="fixed inset-0 z-dialog grid place-items-center overflow-y-auto bg-slate-900/40 p-3" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h3 className="font-display text-base font-extrabold text-graphite">{title}</h3>
          <button type="button" onClick={onClose} aria-label={t('labor.close')} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-graphite/50 hover:bg-slate-100 hover:text-graphite"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function StatCard({ label, value, tone = 'text-graphite' }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
      <p className="truncate text-[11px] font-bold text-graphite/55">{label}</p>
      <p className={`font-display text-xl font-extrabold tabular-nums ${tone}`}>{value}</p>
    </div>
  )
}

export function WorkerStatus({ worker }) {
  const { t } = useLanguage()
  return worker.is_active
    ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 ring-1 ring-emerald-100">{t('labor.worker.active')}</span>
    : <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-extrabold text-slate-600">{t('labor.worker.inactive')}</span>
}

function WorkerAvatar({ worker, size = 'h-8 w-8' }) {
  const initials = (worker.full_name || '').trim().split(/\s+/).map((part) => part[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()
  return (
    <span className={`grid ${size} shrink-0 place-items-center overflow-hidden rounded-full bg-brand-50 text-[11px] font-extrabold text-brand-700`}>
      {worker.photo_url
        ? <SmartImage src={imageUrl(worker.photo_url)} alt="" className="h-full w-full object-cover" />
        : initials || <Users className="h-1/2 w-1/2" aria-hidden="true" />}
    </span>
  )
}

const EMPTY_FORM = { full_name: '', trade: '', phone: '', photo_url: '', skill_level: '', experience_years: '', skills_note: '' }

function WorkerFormDialog({ worker, trades, onClose, onSaved }) {
  const { t, td } = useLanguage()
  const [form, setForm] = useState(() => (worker ? {
    full_name: worker.full_name || '', trade: worker.trade || '', phone: worker.phone || '', photo_url: worker.photo_url || '',
    skill_level: worker.skill_level || '', experience_years: worker.experience_years ?? '', skills_note: worker.skills_note || '',
  } : EMPTY_FORM))
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }))

  const uploadPhoto = async (file) => {
    if (!file) return
    setBusy('photo')
    setNotice(null)
    try {
      const uploaded = await uploadLocalFile(file)
      setForm((current) => ({ ...current, photo_url: uploaded.url }))
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.worker.photoFailed')) })
    } finally { setBusy('') }
  }

  const save = async (event) => {
    event.preventDefault()
    setBusy('save')
    setNotice(null)
    const payload = {
      full_name: form.full_name, trade: form.trade, phone: form.phone || null, photo_url: form.photo_url || null,
      skill_level: form.skill_level || null, experience_years: form.experience_years === '' ? null : Number(form.experience_years),
      skills_note: form.skills_note || null,
    }
    try {
      const saved = worker ? await updateLabourWorker(worker.id, payload) : await createLabourWorker(payload)
      onSaved(saved)
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.worker.saveFailed')) })
      setBusy('')
    }
  }

  return (
    <LaborDialog title={worker ? t('labor.worker.editTitle', { code: worker.worker_code }) : t('labor.worker.addTitle')} onClose={onClose}>
      <form onSubmit={save} className="grid gap-2.5">
        <div className="flex items-center gap-3">
          <WorkerAvatar worker={form} size="h-14 w-14" />
          <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-xs font-extrabold text-graphite hover:bg-slate-50">
            <input type="file" accept="image/*" className="sr-only" onChange={(event) => { uploadPhoto(event.target.files?.[0]); event.target.value = '' }} />
            {busy === 'photo' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
            {form.photo_url ? t('labor.worker.changePhoto') : t('labor.worker.addPhoto')}
          </label>
        </div>
        <label><span className={labelClass}>{t('labor.worker.fullName')}</span><input required maxLength={120} value={form.full_name} onChange={set('full_name')} className={inputClass} /></label>
        <div className="grid grid-cols-2 gap-2.5">
          <label><span className={labelClass}>{t('labor.field.trade')}</span>
            <select required value={form.trade} onChange={set('trade')} className={inputClass}>
              <option value="">{t('labor.worker.chooseTrade')}</option>
              {trades.map((trade) => <option key={trade} value={trade}>{td(trade)}</option>)}
            </select>
          </label>
          <label><span className={labelClass}>{t('labor.worker.mobile')}</span><input inputMode="numeric" maxLength={14} value={form.phone} onChange={set('phone')} className={inputClass} /></label>
          <label><span className={labelClass}>{t('labor.worker.skillLevel')}</span><input maxLength={20} value={form.skill_level} onChange={set('skill_level')} className={inputClass} /></label>
          <label><span className={labelClass}>{t('labor.worker.experience')}</span><input type="number" min="0" max="80" value={form.experience_years} onChange={set('experience_years')} className={inputClass} /></label>
        </div>
        <label><span className={labelClass}>{t('labor.worker.skillsNote')}</span><textarea maxLength={1000} rows={2} value={form.skills_note} onChange={set('skills_note')} className={`${inputClass} !h-auto py-2`} /></label>
        <Notice notice={notice} />
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-slate-200 text-xs font-extrabold text-graphite hover:bg-slate-50">{t('labor.cancel')}</button>
          <button type="submit" disabled={Boolean(busy)} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-brand-700 text-xs font-extrabold text-white hover:bg-brand-800 disabled:opacity-60">
            {busy === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{worker ? t('labor.worker.save') : t('labor.worker.add')}
          </button>
        </div>
      </form>
    </LaborDialog>
  )
}

export function AttendanceStatus({ status }) {
  const { t } = useLanguage()
  const tones = { PRESENT: 'bg-emerald-50 text-emerald-700', ABSENT: 'bg-rose-50 text-rose-700', HALF_DAY: 'bg-amber-50 text-amber-700', LEAVE: 'bg-sky-50 text-sky-700' }
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-extrabold ${tones[status] || 'bg-slate-100 text-slate-600'}`}>{t(`labor.attendanceStatus.${status}`)}</span>
}

function WorkerProfileDialog({ workerId, onClose }) {
  const { t, td } = useLanguage()
  const [state, setState] = useState({ loading: true, worker: null, error: '' })
  useEffect(() => {
    let current = true
    fetchLabourWorker(workerId)
      .then((worker) => { if (current) setState({ loading: false, worker, error: '' }) })
      .catch((error) => { if (current) setState({ loading: false, worker: null, error: laborErrorMessage(error, t('labor.worker.loadFailed')) }) })
    return () => { current = false }
  }, [workerId])
  const worker = state.worker
  return (
    <WideDialog title={worker ? `${worker.worker_code} · ${worker.full_name}` : t('labor.worker.profile')} onClose={onClose}>
      {state.loading && <p className="flex items-center gap-2 text-xs font-semibold text-graphite/50"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('labor.attendance.loading')}</p>}
      <Notice notice={state.error ? { tone: 'error', text: state.error } : null} />
      {worker && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <WorkerAvatar worker={worker} size="h-14 w-14" />
            <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
              {[
                [t('labor.field.trade'), td(worker.trade)], [t('labor.worker.mobile'), worker.phone || '—'],
                [t('labor.worker.skillLevel'), worker.skill_level || '—'], [t('labor.worker.experience'), worker.experience_years ?? '—'],
                [t('labor.worker.registered'), formatLaborDate(worker.registered_on)], [t('labor.worker.supplier'), worker.supplier_name || '—'],
              ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="font-bold text-graphite/55">{label}</dt><dd className="truncate font-extrabold text-graphite">{value}</dd></div>)}
            </dl>
            <WorkerStatus worker={worker} />
          </div>
          {worker.skills_note && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-graphite/70">{worker.skills_note}</p>}
          <section>
            <h4 className="mb-1 text-[11px] font-extrabold uppercase tracking-wide text-graphite/55">{t('labor.worker.allocations')}</h4>
            {worker.allocations.length ? (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
                {worker.allocations.map((allocation) => (
                  <li key={allocation.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                    <span className="font-extrabold text-graphite">{allocation.project_title || '—'} · {td(allocation.trade || '')}</span>
                    <span className="font-semibold text-graphite/60">{formatLaborDate(allocation.allocated_at)} – {allocation.released_at ? formatLaborDate(allocation.released_at) : t('labor.worker.current')}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs font-semibold text-graphite/50">{t('labor.worker.noAllocations')}</p>}
          </section>
          <section>
            <h4 className="mb-1 text-[11px] font-extrabold uppercase tracking-wide text-graphite/55">{t('labor.worker.recentAttendance')}</h4>
            <AttendanceTable rows={worker.recent_attendance} showWorker={false} />
          </section>
        </div>
      )}
    </WideDialog>
  )
}

// A table of worker-days (the supplier's monitoring and a worker's profile).
export function AttendanceTable({ rows, showWorker = true, onDispute = null }) {
  const { t, td } = useLanguage()
  if (!rows.length) return <p className="rounded-lg bg-slate-50 px-3 py-3 text-center text-xs font-semibold text-graphite/50">{t('labor.attendance.none')}</p>
  // On a phone each row is laid out as a small card: who and the status first, then the
  // day's figures with their labels, the activity and the actions (no sideways scroll).
  const lead = 'max-sm:order-first max-sm:w-[calc(100%-8.25rem)] max-sm:p-0'
  const figure = 'max-sm:order-1 max-sm:p-0'
  const phoneLabel = (key) => <span className="text-graphite/50 sm:hidden">{t(key)} </span>
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full text-start text-xs max-sm:block sm:min-w-[720px]">
        <thead className="bg-slate-50 text-[10px] font-extrabold uppercase tracking-wide text-graphite/50 max-sm:hidden">
          <tr>
            <th className="px-2.5 py-2 text-start">{t('labor.field.date')}</th>
            {showWorker && <th className="px-2.5 py-2 text-start">{t('labor.worker.worker')}</th>}
            <th className="px-2.5 py-2 text-start">{t('labor.project')}</th>
            <th className="px-2.5 py-2 text-start">{t('labor.worker.status')}</th>
            <th className="px-2.5 py-2 text-center">{t('labor.worker.inOut')}</th>
            <th className="px-2.5 py-2 text-center">{t('labor.worker.hours')}</th>
            <th className="px-2.5 py-2 text-center">{t('labor.field.otHours')}</th>
            <th className="px-2.5 py-2 text-start">{t('labor.field.activity')}</th>
            <th className="px-2.5 py-2"><span className="sr-only">{t('labor.worker.actions')}</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 font-semibold text-graphite/80 max-sm:block">
          {rows.map((row) => (
            <tr key={row.id} className="max-sm:flex max-sm:flex-wrap max-sm:items-start max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-3 max-sm:py-2.5">
              <td className={`whitespace-nowrap px-2.5 py-1.5 font-extrabold text-graphite ${showWorker ? figure : lead}`}>{formatLaborDate(row.work_date)}</td>
              {showWorker && <td className={`px-2.5 py-1.5 ${lead}`}><span className="font-extrabold text-graphite">{row.worker_code}</span> {row.worker_name}<span className="block text-[10px] text-graphite/50">{td(row.trade || '')}</span></td>}
              <td className={`px-2.5 py-1.5 ${figure}`}>{row.project_title || '—'}</td>
              <td className="px-2.5 py-1.5 max-sm:order-first max-sm:flex max-sm:w-[7.5rem] max-sm:flex-wrap max-sm:justify-end max-sm:gap-1 max-sm:p-0"><AttendanceStatus status={row.status} />{row.open_dispute_id && <span className="ms-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-700 max-sm:ms-0">{t('labor.dispute.open')}</span>}</td>
              <td className={`whitespace-nowrap px-2.5 py-1.5 text-center tabular-nums ${figure} ${row.check_in ? '' : 'max-sm:hidden'}`}>{row.check_in ? `${row.check_in.slice(0, 5)}–${(row.check_out || '').slice(0, 5)}` : '—'}</td>
              <td className={`whitespace-nowrap px-2.5 py-1.5 text-center tabular-nums ${figure}`}>{phoneLabel('labor.worker.hours')}{row.regular_hours}</td>
              <td className={`whitespace-nowrap px-2.5 py-1.5 text-center tabular-nums ${figure}`}>{phoneLabel('labor.field.otHours')}{row.overtime_hours || 0}{row.overtime_status !== 'NONE' && <span className="block text-[10px] font-extrabold text-graphite/55 max-sm:ms-1 max-sm:inline">{t(`labor.overtime.${row.overtime_status}`)}</span>}</td>
              <td className={`max-w-[220px] px-2.5 py-1.5 max-sm:order-2 max-sm:max-w-none max-sm:basis-full max-sm:p-0 ${row.activity || row.work_location ? '' : 'max-sm:hidden'}`}><span className="line-clamp-2">{row.activity || '—'}</span>{row.work_location && <span className="block text-[10px] text-graphite/50">{row.work_location}</span>}</td>
              <td className="whitespace-nowrap px-2.5 py-1.5 text-end max-sm:order-3 max-sm:basis-full max-sm:p-0 max-sm:text-start">
                <span className="inline-flex gap-1">
                  <AttendanceHistoryButton attendanceId={row.id} title={`${row.worker_name || row.worker_code || ''} · ${formatLaborDate(row.work_date)}`} />
                  {onDispute && !row.open_dispute_id && <button type="button" onClick={() => onDispute(row)} className="h-7 rounded-lg border border-amber-200 px-2 text-[11px] font-extrabold text-amber-700 hover:bg-amber-50">{t('labor.dispute.raise')}</button>}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function WorkerRegisterSection({ trades = [] }) {
  const { t, td } = useLanguage()
  const [filters, setFilters] = useState({ q: '', trade: '', status: '' })
  const [data, setData] = useState({ loading: true, workers: [], summary: null, error: '' })
  const [editing, setEditing] = useState(null)
  const [profileId, setProfileId] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const load = useCallback(() => {
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value))
    return fetchLabourWorkers(params)
      .then((answer) => setData({ loading: false, workers: answer.workers, summary: answer.summary, error: '' }))
      .catch((error) => setData((current) => ({ ...current, loading: false, error: laborErrorMessage(error, t('labor.worker.loadFailed')) })))
  }, [filters])
  // Typing in the search waits a moment, so each key does not ask the server.
  useEffect(() => { const timer = setTimeout(load, 250); return () => clearTimeout(timer) }, [load])

  const toggle = async (worker) => {
    setBusyId(worker.id)
    setNotice(null)
    try {
      await updateLabourWorker(worker.id, { is_active: !worker.is_active })
      await load()
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.worker.saveFailed')) })
    } finally { setBusyId(null) }
  }
  const summary = data.summary
  const set = (field) => (event) => setFilters((current) => ({ ...current, [field]: event.target.value }))

  return (
    <section className="space-y-3" data-testid="worker-register">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        <StatCard label={t('labor.worker.total')} value={summary?.total ?? '—'} />
        <StatCard label={t('labor.worker.active')} value={summary?.active ?? '—'} tone="text-emerald-700" />
        <StatCard label={t('labor.worker.inactive')} value={summary?.inactive ?? '—'} tone="text-slate-500" />
        <StatCard label={t('labor.worker.allocated')} value={summary?.allocated ?? '—'} tone="text-orange-600" />
        <StatCard label={t('labor.worker.available')} value={summary?.available ?? '—'} tone="text-brand-700" />
      </div>
      {summary?.by_trade?.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label={t('labor.worker.byTrade')}>
          {summary.by_trade.map((row) => (
            <button key={row.trade} type="button" onClick={() => setFilters((current) => ({ ...current, trade: current.trade === row.trade ? '' : row.trade }))}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-extrabold transition ${filters.trade === row.trade ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-graphite hover:bg-slate-50'}`}>
              {td(row.trade)} <span className="tabular-nums opacity-70">{row.active}/{row.total}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-white p-2.5">
        <label className="min-w-[180px] flex-1 max-sm:basis-full"><span className="sr-only">{t('labor.worker.search')}</span>
          <span className="relative block"><Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-graphite/40" />
            <input value={filters.q} onChange={set('q')} placeholder={t('labor.worker.search')} className={`${inputClass} ps-8`} /></span>
        </label>
        <label className="w-40 max-sm:w-auto max-sm:flex-1"><span className="sr-only">{t('labor.field.trade')}</span>
          <select value={filters.trade} onChange={set('trade')} className={inputClass} aria-label={t('labor.field.trade')}>
            <option value="">{t('labor.worker.allTrades')}</option>
            {trades.map((trade) => <option key={trade} value={trade}>{td(trade)}</option>)}
          </select>
        </label>
        <label className="w-36 max-sm:w-auto max-sm:flex-1"><span className="sr-only">{t('labor.worker.status')}</span>
          <select value={filters.status} onChange={set('status')} className={inputClass} aria-label={t('labor.worker.status')}>
            <option value="">{t('labor.worker.allStatuses')}</option>
            <option value="active">{t('labor.worker.active')}</option>
            <option value="inactive">{t('labor.worker.inactive')}</option>
          </select>
        </label>
        <button type="button" onClick={() => setEditing('new')} className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-brand-700 px-3 text-xs font-extrabold text-white hover:bg-brand-800 max-sm:basis-full"><UserPlus className="h-3.5 w-3.5" />{t('labor.worker.add')}</button>
      </div>
      <Notice notice={notice || (data.error ? { tone: 'error', text: data.error } : null)} />
      {data.loading ? (
        <p className="flex items-center gap-2 py-6 text-xs font-semibold text-graphite/50"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('labor.attendance.loading')}</p>
      ) : data.workers.length ? (
        // On a phone each row is laid out as a small card (the same cells, no sideways scroll).
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-start text-xs max-sm:block sm:min-w-[760px]" data-testid="worker-table">
            <thead className="bg-slate-50 text-[10px] font-extrabold uppercase tracking-wide text-graphite/50 max-sm:hidden">
              <tr>
                <th className="px-3 py-2 text-start">{t('labor.worker.id')}</th><th className="px-3 py-2 text-start">{t('labor.worker.fullName')}</th>
                <th className="px-3 py-2 text-start">{t('labor.field.trade')}</th><th className="px-3 py-2 text-start">{t('labor.worker.mobile')}</th>
                <th className="px-3 py-2 text-start">{t('labor.worker.skill')}</th><th className="px-3 py-2 text-start">{t('labor.worker.status')}</th>
                <th className="px-3 py-2 text-start">{t('labor.worker.allocation')}</th><th className="px-3 py-2 text-end">{t('labor.worker.actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-semibold text-graphite/80 max-sm:block">
              {data.workers.map((worker) => (
                <tr key={worker.id} className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-3 max-sm:py-2.5">
                  <td className="whitespace-nowrap px-3 py-1.5 font-extrabold text-graphite max-sm:order-1 max-sm:p-0">{worker.worker_code}</td>
                  <td className="px-3 py-1.5 max-sm:order-first max-sm:w-[calc(100%-6rem)] max-sm:p-0"><span className="flex items-center gap-2"><WorkerAvatar worker={worker} /><span className="font-extrabold text-graphite">{worker.full_name}</span></span></td>
                  <td className="px-3 py-1.5 max-sm:order-1 max-sm:p-0">{td(worker.trade)}</td>
                  <td className={`whitespace-nowrap px-3 py-1.5 tabular-nums max-sm:order-1 max-sm:p-0 ${worker.phone ? '' : 'max-sm:hidden'}`}>{worker.phone || '—'}</td>
                  <td className="px-3 py-1.5 max-sm:order-1 max-sm:p-0">{[worker.skill_level, worker.experience_years != null ? t('labor.worker.years', { count: worker.experience_years }) : null].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="px-3 py-1.5 max-sm:order-first max-sm:w-20 max-sm:p-0 max-sm:text-end"><WorkerStatus worker={worker} /></td>
                  <td className="px-3 py-1.5 max-sm:order-2 max-sm:basis-full max-sm:p-0">{worker.current_allocation ? <span className="font-extrabold text-orange-700">{worker.current_allocation.project_title}</span> : <span className="text-graphite/50">{t('labor.worker.unallocated')}</span>}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-end max-sm:order-3 max-sm:basis-full max-sm:p-0 max-sm:text-start">
                    <span className="inline-flex gap-1">
                      <button type="button" onClick={() => setProfileId(worker.id)} aria-label={t('labor.worker.view', { name: worker.full_name })} className="grid h-7 w-7 place-items-center rounded-lg text-graphite/60 hover:bg-slate-100"><Eye className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => setEditing(worker)} aria-label={t('labor.worker.edit', { name: worker.full_name })} className="grid h-7 w-7 place-items-center rounded-lg text-graphite/60 hover:bg-slate-100"><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" disabled={busyId === worker.id} onClick={() => toggle(worker)} className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-extrabold disabled:opacity-50 ${worker.is_active ? 'border-slate-200 text-graphite/70 hover:bg-slate-50' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}`}>
                        <Power className="h-3 w-3" />{worker.is_active ? t('labor.worker.deactivate') : t('labor.worker.activate')}
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={Users} title={t('labor.worker.emptyTitle')} message={t('labor.worker.emptyMessage')} />
      )}
      {editing && (
        <WorkerFormDialog
          worker={editing === 'new' ? null : editing}
          trades={trades}
          onClose={() => setEditing(null)}
          onSaved={(saved) => { setEditing(null); setNotice({ tone: 'ok', text: t('labor.worker.saved', { code: saved.worker_code }) }); load() }}
        />
      )}
      {profileId && <WorkerProfileDialog workerId={profileId} onClose={() => setProfileId(null)} />}
    </section>
  )
}

// Naming workers on one of the supplier's accepted requests (from its assignment card).
export function NameWorkersDialog({ request, onClose, onChanged }) {
  const { t, td } = useLanguage()
  const [named, setNamed] = useState([])
  const [candidates, setCandidates] = useState([])
  const [picked, setPicked] = useState([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const limit = Number(request.workers_allocated || 0)

  const load = useCallback(() => Promise.all([fetchRequestWorkers(request.id), fetchLabourWorkers({ trade: request.trade, status: 'active' })])
    .then(([onRequest, register]) => {
      setNamed(onRequest)
      setCandidates(register.workers.filter((worker) => !worker.current_allocation && !onRequest.some((item) => item.id === worker.id)))
      setPicked([])
    })
    .catch((error) => setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.worker.loadFailed')) }))
    .finally(() => setLoading(false)), [request.id, request.trade])
  useEffect(() => { load() }, [load])

  const room = Math.max(limit - named.length, 0)
  const toggle = (id) => setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : current.length < room ? [...current, id] : current))
  const run = async (action) => {
    setBusy(true)
    setNotice(null)
    try { await action(); await load(); onChanged?.() } catch (error) { setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.worker.saveFailed')) }) } finally { setBusy(false) }
  }
  const title = useMemo(() => t('labor.worker.nameTitle', { trade: td(request.trade), project: request.project_title || '' }), [request])

  return (
    <LaborDialog title={title} onClose={onClose}>
      <p className="mb-2 text-xs font-semibold text-graphite/60">{t('labor.worker.namedOf', { named: named.length, allocated: limit })}</p>
      {loading ? <p className="flex items-center gap-2 text-xs text-graphite/50"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('labor.attendance.loading')}</p> : (
        <div className="space-y-3">
          {named.length > 0 && (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
              {named.map((worker) => (
                <li key={worker.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span className="font-extrabold text-graphite">{worker.worker_code} · {worker.full_name}</span>
                  <button type="button" disabled={busy} onClick={() => run(() => releaseRequestWorker(request.id, worker.id))} className="h-7 rounded-lg border border-slate-200 px-2 text-[11px] font-extrabold text-graphite/70 hover:bg-slate-50 disabled:opacity-50">{t('labor.worker.release')}</button>
                </li>
              ))}
            </ul>
          )}
          {room > 0 && (candidates.length ? (
            <fieldset className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
              <legend className="px-1 text-[11px] font-extrabold uppercase tracking-wide text-graphite/55">{t('labor.worker.availableToName', { count: room })}</legend>
              {candidates.map((worker) => (
                <label key={worker.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs font-semibold hover:bg-slate-50">
                  <input type="checkbox" checked={picked.includes(worker.id)} onChange={() => toggle(worker.id)} disabled={!picked.includes(worker.id) && picked.length >= room} className="h-4 w-4 accent-brand-700" />
                  <span className="font-extrabold text-graphite">{worker.worker_code}</span> {worker.full_name}
                </label>
              ))}
            </fieldset>
          ) : <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-graphite/55">{t('labor.worker.noneToName', { trade: td(request.trade) })}</p>)}
          <Notice notice={notice} />
          {room > 0 && candidates.length > 0 && (
            <button type="button" disabled={busy || !picked.length} onClick={() => run(() => allocateRequestWorkers(request.id, picked))} className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 text-xs font-extrabold text-white hover:bg-brand-800 disabled:opacity-50">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}{t('labor.worker.nameSelected', { count: picked.length })}
            </button>
          )}
        </div>
      )}
    </LaborDialog>
  )
}