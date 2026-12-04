/**
 * A worker-day's audit history: who did what, when, and which fields changed, read from
 * GET /labor-attendance/{id}/audit. The server decides who may read it (the request's
 * Site Engineer, the project's builder, the worker's own supplier); anyone else gets its
 * refusal, shown as sent. Read-only.
 */
import { useEffect, useState } from 'react'
import { History, Loader2 } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { formatDateTime } from '../../../shared/utils/formatters.js'
import { fetchAttendanceAudit, laborErrorMessage } from '../labourApi.js'
import { LaborDialog } from './SupplierLaborSections.jsx'

// The audited fields, in the order they are shown, with the labels the sheet uses.
const FIELD_LABELS = {
  status: 'labor.worker.status',
  check_in: 'labor.sheet.checkIn',
  check_out: 'labor.sheet.checkOut',
  regular_hours: 'labor.worker.hours',
  overtime_hours: 'labor.field.otHours',
  overtime_status: 'labor.audit.overtimeStatus',
  activity: 'labor.field.activity',
  work_location: 'labor.sheet.location',
  planned_quantity: 'labor.sheet.planned',
  completed_quantity: 'labor.sheet.completed',
  activity_status: 'labor.sheet.activityStatus',
  photo_urls: 'labor.audit.photos',
}
const TONES = {
  CREATED: 'bg-brand-50 text-brand-800', UPDATED: 'bg-slate-100 text-slate-700',
  DISPUTE_RAISED: 'bg-amber-50 text-amber-700', DISPUTE_ACCEPTED: 'bg-emerald-50 text-emerald-700', DISPUTE_REJECTED: 'bg-slate-100 text-slate-700',
  OVERTIME_APPROVED: 'bg-emerald-50 text-emerald-700', OVERTIME_REJECTED: 'bg-rose-50 text-rose-700',
}

const empty = (value) => value == null || value === '' || (Array.isArray(value) && !value.length)
const same = (a, b) => (empty(a) && empty(b)) || JSON.stringify(a) === JSON.stringify(b) || (!empty(a) && !empty(b) && Number(a) === Number(b))

/** The fields an entry changed: every filled field for a creation, the differences otherwise. */
export function auditChanges(entry) {
  const before = entry.before || {}
  const after = entry.after || {}
  return Object.keys(FIELD_LABELS)
    .filter((field) => (entry.before ? !same(before[field], after[field]) : !empty(after[field])))
    .map((field) => ({ field, before: entry.before ? before[field] : undefined, after: after[field] }))
}

function useValueText() {
  const { t } = useLanguage()
  return (field, value) => {
    if (empty(value)) return '—'
    if (field === 'status') return t(`labor.attendanceStatus.${value}`)
    if (field === 'overtime_status') return value === 'NONE' ? t('labor.audit.noOvertime') : t(`labor.overtime.${value}`)
    if (field === 'activity_status') return t(`labor.activityStatus.${value}`)
    if (field === 'check_in' || field === 'check_out') return String(value).slice(0, 5)
    if (field === 'photo_urls') return t('labor.audit.photoCount', { count: value.length })
    return String(value)
  }
}

function AuditEntry({ entry }) {
  const { t } = useLanguage()
  const valueText = useValueText()
  const changes = auditChanges(entry)
  return (
    <li className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${TONES[entry.action] || 'bg-slate-100 text-slate-700'}`}>{t(`labor.audit.action.${entry.action}`)}</span>
        <span className="text-[11px] font-semibold text-graphite/60">{formatDateTime(entry.created_at, '—')}</span>
      </div>
      <p className="mt-1 font-semibold text-graphite/75">{t('labor.audit.by', { name: entry.actor_name || t('labor.audit.unknown') })}</p>
      {changes.length > 0 ? (
        <dl className="mt-1.5 grid gap-0.5">
          {changes.map((change) => (
            <div key={change.field} className="grid grid-cols-[minmax(0,9rem)_1fr] gap-2">
              <dt className="truncate font-bold text-graphite/55">{t(FIELD_LABELS[change.field])}</dt>
              <dd className="min-w-0 break-words font-semibold text-graphite">
                {change.before !== undefined && <><span className="text-graphite/50 line-through">{valueText(change.field, change.before)}</span>{' → '}</>}
                {valueText(change.field, change.after)}
              </dd>
            </div>
          ))}
        </dl>
      ) : entry.action !== 'DISPUTE_RAISED' && <p className="mt-1 text-[11px] font-semibold text-graphite/50">{t('labor.audit.noChange')}</p>}
      {entry.note && <p className="mt-1.5 rounded-md bg-slate-50 px-2 py-1 text-[11px] font-semibold text-graphite/70">{entry.note}</p>}
    </li>
  )
}

export function AttendanceHistoryDialog({ attendanceId, title, onClose }) {
  const { t } = useLanguage()
  const [state, setState] = useState({ loading: true, entries: [], error: '' })
  useEffect(() => {
    let current = true
    fetchAttendanceAudit(attendanceId)
      .then((entries) => { if (current) setState({ loading: false, entries, error: '' }) })
      .catch((error) => { if (current) setState({ loading: false, entries: [], error: laborErrorMessage(error, t('labor.audit.loadFailed')) }) })
    return () => { current = false }
  }, [attendanceId])
  return (
    <LaborDialog title={title || t('labor.audit.title')} onClose={onClose}>
      <div data-testid="attendance-history">
        {state.loading && <p className="flex items-center gap-2 text-xs font-semibold text-graphite/50"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('labor.attendance.loading')}</p>}
        {state.error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">{state.error}</p>}
        {!state.loading && !state.error && (state.entries.length ? (
          // Newest first: the latest change is what a reader usually wants.
          <ol className="max-h-[60vh] space-y-2 overflow-y-auto">{[...state.entries].reverse().map((entry) => <AuditEntry key={entry.id} entry={entry} />)}</ol>
        ) : <p className="rounded-lg bg-slate-50 px-3 py-3 text-center text-xs font-semibold text-graphite/50">{t('labor.audit.none')}</p>)}
      </div>
    </LaborDialog>
  )
}

/** A small "History" button that opens a worker-day's audit history. */
export function AttendanceHistoryButton({ attendanceId, title, className = '' }) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={title ? t('labor.audit.openFor', { name: title }) : t('labor.audit.title')}
        className={`inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-extrabold text-graphite/70 hover:bg-slate-50 ${className}`}>
        <History className="h-3 w-3" />{t('labor.audit.history')}
      </button>
      {open && <AttendanceHistoryDialog attendanceId={attendanceId} title={title ? `${t('labor.audit.title')} · ${title}` : null} onClose={() => setOpen(false)} />}
    </>
  )
}
