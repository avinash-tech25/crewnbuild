/**
 * The project's builder decides the labour overtime a Site Engineer recorded: approve or
 * reject, with an optional note. Only the builder sees the buttons; the server refuses
 * anyone else. Shown on the builder's Site Activity tab, and only when the project has
 * overtime at all.
 */
import { useCallback, useEffect, useState } from 'react'
import { Clock3, Loader2 } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { decideOvertime, fetchProjectOvertime, laborErrorMessage } from '../labourApi.js'
import { formatLaborDate } from './SupplierLaborSections.jsx'
import { AttendanceStatus, Notice } from './WorkerRegisterSection.jsx'
import { AttendanceHistoryButton } from './AttendanceHistory.jsx'

export function OvertimeApprovals({ projectId }) {
  const { t, td } = useLanguage()
  const [rows, setRows] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [notes, setNotes] = useState({})
  const [notice, setNotice] = useState(null)

  const load = useCallback(() => fetchProjectOvertime(projectId)
    .then(setRows)
    .catch((error) => setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.error.attendanceLoad')) }))
    .finally(() => setLoaded(true)), [projectId])
  useEffect(() => { load() }, [load])

  const decide = async (row, decision) => {
    setBusyId(row.id)
    setNotice(null)
    try {
      await decideOvertime(row.id, decision, notes[row.id])
      await load()
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.overtime.decideFailed')) })
    } finally { setBusyId(null) }
  }

  if (!loaded || !rows.length) return null
  const pending = rows.filter((row) => row.overtime_status === 'PENDING')
  const decided = rows.filter((row) => row.overtime_status !== 'PENDING').slice(0, 10)
  return (
    <section className="mb-3 rounded-xl border border-orange-200 bg-orange-50/40 p-3" data-testid="overtime-approvals">
      <h4 className="mb-2 inline-flex items-center gap-1.5 text-xs font-extrabold text-orange-800">
        <Clock3 className="h-3.5 w-3.5" />{t('labor.overtime.title')}
        <span className="rounded-full bg-orange-100 px-1.5 text-[10px] tabular-nums">{pending.length}</span>
      </h4>
      <Notice notice={notice} />
      {pending.length ? (
        <ul className="space-y-1.5">
          {pending.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-orange-100 bg-white px-2.5 py-1.5 text-xs">
              <span className="min-w-0 flex-1 font-semibold text-graphite/80 max-sm:basis-full">
                <span className="font-extrabold text-graphite">{formatLaborDate(row.work_date)} · {row.worker_code} {row.worker_name}</span>
                {' '}· {td(row.trade || '')} · {row.supplier_name} · <AttendanceStatus status={row.status} />
                <span className="ms-1 whitespace-nowrap font-extrabold text-orange-700">{t('labor.overtime.hours', { hours: row.overtime_hours })}</span>
                {row.activity && <span className="block truncate text-[11px] text-graphite/55">{row.activity}</span>}
              </span>
              <input value={notes[row.id] || ''} onChange={(event) => setNotes((current) => ({ ...current, [row.id]: event.target.value }))} placeholder={t('labor.overtime.notePh')} aria-label={t('labor.overtime.notePh')} maxLength={2000} className="h-7 w-40 rounded-md border border-slate-200 px-2 text-[11px] font-semibold outline-none focus:border-brand-500 max-sm:w-auto max-sm:basis-full" />
              <button type="button" disabled={busyId === row.id} onClick={() => decide(row, 'APPROVE')} className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11px] font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50">
                {busyId === row.id && <Loader2 className="h-3 w-3 animate-spin" />}{t('labor.overtime.approve')}
              </button>
              <button type="button" disabled={busyId === row.id} onClick={() => decide(row, 'REJECT')} className="h-7 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-extrabold text-graphite hover:bg-slate-50 disabled:opacity-50">{t('labor.overtime.reject')}</button>
              <AttendanceHistoryButton attendanceId={row.id} title={`${row.worker_name || row.worker_code || ''} · ${formatLaborDate(row.work_date)}`} />
            </li>
          ))}
        </ul>
      ) : <p className="text-xs font-semibold text-graphite/55">{t('labor.overtime.nonePending')}</p>}
      {decided.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer font-extrabold text-graphite/60">{t('labor.overtime.recent')}</summary>
          <ul className="mt-1 space-y-0.5 font-semibold text-graphite/70">
            {decided.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">{formatLaborDate(row.work_date)} · {row.worker_code} {row.worker_name} · {row.overtime_hours}h · {t(`labor.overtime.${row.overtime_status}`)}{row.overtime_note ? ` · ${row.overtime_note}` : ''}</span>
                <AttendanceHistoryButton attendanceId={row.id} title={`${row.worker_name || row.worker_code || ''} · ${formatLaborDate(row.work_date)}`} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
