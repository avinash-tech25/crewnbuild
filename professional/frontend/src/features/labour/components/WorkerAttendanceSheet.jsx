/**
 * The Site Engineer's worker-wise attendance for one accepted labour request and one
 * date, inside the day's labour card. Each worker the supplier named gets a row:
 * status, check-in / check-out, regular and overtime hours, the work done, where,
 * planned / completed quantity, its status and photos. Saving sends the day's sheet
 * (PUT /labor-requests/{id}/worker-attendance/{date}); the server checks every rule and
 * refreshes the day's count record from it. Overtime is shown as waiting for the
 * builder; nothing here approves it. Open disputes on the request are decided here.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Camera, Loader2, Users } from 'lucide-react'
import { uploadLocalFile } from '../../../shared/api/uploadApi.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import {
  fetchRequestDisputes, fetchRequestWorkerAttendance, fetchRequestWorkers, laborErrorMessage, resolveAttendanceDispute,
  saveWorkerAttendance,
} from '../labourApi.js'
import { DisputeList } from './LabourAttendanceMonitor.jsx'
import { Notice } from './WorkerRegisterSection.jsx'
import { AttendanceHistoryButton } from './AttendanceHistory.jsx'
import { formatLaborDate } from './SupplierLaborSections.jsx'

const STATUSES = ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE']
const ACTIVITY_STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'ON_HOLD']
const FIELD = 'h-8 w-full rounded-md border border-slate-200 bg-white px-2 text-xs font-semibold outline-none focus:border-brand-500 disabled:bg-slate-50'
const LABEL = 'grid gap-0.5 text-[10px] font-extrabold uppercase tracking-wide text-slate-500'
const working = (status) => status === 'PRESENT' || status === 'HALF_DAY'

const blankRow = () => ({ status: '', check_in: '', check_out: '', regular_hours: '', overtime_hours: '', activity: '', work_location: '',
  planned_quantity: '', completed_quantity: '', activity_status: '', photo_urls: [] })
const rowFrom = (day) => (day ? {
  status: day.status, check_in: (day.check_in || '').slice(0, 5), check_out: (day.check_out || '').slice(0, 5),
  regular_hours: day.regular_hours ? String(day.regular_hours) : '', overtime_hours: day.overtime_hours ? String(day.overtime_hours) : '',
  activity: day.activity || '', work_location: day.work_location || '', planned_quantity: day.planned_quantity ?? '',
  completed_quantity: day.completed_quantity ?? '', activity_status: day.activity_status || '', photo_urls: day.photo_urls || [],
} : blankRow())

function entryFrom(workerId, row) {
  const keepHours = working(row.status)
  const num = (value) => (value === '' || value == null ? null : Number(value))
  return {
    worker_id: workerId, status: row.status,
    check_in: keepHours ? row.check_in || null : null, check_out: keepHours ? row.check_out || null : null,
    regular_hours: keepHours ? num(row.regular_hours) || 0 : 0, overtime_hours: keepHours ? num(row.overtime_hours) || 0 : 0,
    activity: row.activity || null, work_location: row.work_location || null,
    planned_quantity: num(row.planned_quantity), completed_quantity: num(row.completed_quantity),
    activity_status: row.activity_status || null, photo_urls: row.photo_urls,
  }
}

export function WorkerAttendanceSheet({ request, date, editable, onSaved }) {
  const { t } = useLanguage()
  const [workers, setWorkers] = useState([])
  const [days, setDays] = useState({})
  const [rows, setRows] = useState({})
  const [disputes, setDisputes] = useState([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)

  const load = useCallback(() => Promise.all([
    fetchRequestWorkers(request.id), fetchRequestWorkerAttendance(request.id, date), fetchRequestDisputes(request.id, 'OPEN'),
  ]).then(([named, sheet, open]) => {
    const byWorker = Object.fromEntries(sheet.map((day) => [day.worker_id, day]))
    setWorkers(named)
    setDays(byWorker)
    setRows(Object.fromEntries(named.map((worker) => [worker.id, rowFrom(byWorker[worker.id])])))
    setDisputes(open)
  }).catch((error) => setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.error.attendanceLoad')) }))
    .finally(() => setLoading(false)), [request.id, date])
  useEffect(() => { setLoading(true); setNotice(null); load() }, [load])

  const set = (workerId, field) => (event) => setRows((current) => ({ ...current, [workerId]: { ...current[workerId], [field]: event.target.value } }))
  // A day with an open dispute is held as it was disputed until the dispute is decided
  // (the server refuses a change): it is read-only and left out of the save.
  const held = (workerId) => Boolean(days[workerId]?.open_dispute_id)
  const filled = useMemo(() => workers.filter((worker) => rows[worker.id]?.status && !days[worker.id]?.open_dispute_id), [workers, rows, days])

  const addPhoto = async (workerId, file) => {
    if (!file) return
    setBusy(`photo:${workerId}`)
    try {
      const uploaded = await uploadLocalFile(file)
      setRows((current) => ({ ...current, [workerId]: { ...current[workerId], photo_urls: [...current[workerId].photo_urls, uploaded.url].slice(0, 6) } }))
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.worker.photoFailed')) })
    } finally { setBusy('') }
  }
  const save = async () => {
    setBusy('save')
    setNotice(null)
    try {
      await saveWorkerAttendance(request.id, date, filled.map((worker) => entryFrom(worker.id, rows[worker.id])))
      await load()
      await onSaved?.()
      setNotice({ tone: 'ok', text: t('labor.sheet.saved') })
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.error.attendanceSave')) })
    } finally { setBusy('') }
  }
  const resolve = async (dispute, decision, note) => {
    setBusy(`dispute:${dispute.id}`)
    setNotice(null)
    try {
      await resolveAttendanceDispute(dispute.id, decision, note)
      await load()
      await onSaved?.()
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.dispute.failed')) })
    } finally { setBusy('') }
  }

  if (loading) return <p className="mt-3 flex items-center gap-2 text-xs font-semibold text-slate-500"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('labor.attendance.loading')}</p>
  return (
    <div className="mt-3 border-t border-slate-100 pt-3" data-testid="worker-attendance-sheet">
      <h5 className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-600"><Users className="h-3.5 w-3.5" />{t('labor.sheet.title')}</h5>
      {!workers.length ? (
        <p className="rounded-md bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-500">{t('labor.sheet.noWorkers')}</p>
      ) : (
        <div className="space-y-2">
          {workers.map((worker) => {
            const row = rows[worker.id] || blankRow()
            const day = days[worker.id]
            const hours = working(row.status)
            const locked = !editable || held(worker.id)
            return (
              <fieldset key={worker.id} className="rounded-md border border-slate-200 p-2" aria-label={`${worker.worker_code} ${worker.full_name}`}>
                <legend className="flex flex-wrap items-center gap-1.5 px-1 text-xs font-extrabold text-slate-900">
                  {worker.worker_code} · {worker.full_name}
                  {day?.overtime_status && day.overtime_status !== 'NONE' && <span className="rounded-full bg-orange-50 px-1.5 py-0.5 text-[10px] text-orange-700">{t(`labor.overtime.${day.overtime_status}`)}</span>}
                  {day?.open_dispute_id && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">{t('labor.dispute.open')}</span>}
                  {day && <AttendanceHistoryButton attendanceId={day.id} title={`${worker.full_name} · ${formatLaborDate(date)}`} className="!h-6" />}
                </legend>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                  <label className={LABEL}>{t('labor.worker.status')}
                    <select value={row.status} onChange={set(worker.id, 'status')} disabled={locked} className={FIELD}>
                      <option value="">{t('labor.sheet.notMarked')}</option>
                      {STATUSES.map((status) => <option key={status} value={status}>{t(`labor.attendanceStatus.${status}`)}</option>)}
                    </select>
                  </label>
                  <label className={LABEL}>{t('labor.sheet.checkIn')}<input type="time" value={row.check_in} onChange={set(worker.id, 'check_in')} disabled={locked || !hours} className={FIELD} /></label>
                  <label className={LABEL}>{t('labor.sheet.checkOut')}<input type="time" value={row.check_out} onChange={set(worker.id, 'check_out')} disabled={locked || !hours} className={FIELD} /></label>
                  <label className={LABEL}>{t('labor.worker.hours')}<input type="number" min="0" max="24" step="0.5" value={row.regular_hours} onChange={set(worker.id, 'regular_hours')} disabled={locked || !hours} className={FIELD} /></label>
                  <label className={LABEL}>{t('labor.field.otHours')}<input type="number" min="0" max="24" step="0.5" value={row.overtime_hours} onChange={set(worker.id, 'overtime_hours')} disabled={locked || !hours} className={FIELD} /></label>
                  {/* In this order the fields pair up on a phone's two columns as well as on five. */}
                  <label className={LABEL}>{t('labor.sheet.activityStatus')}
                    <select value={row.activity_status} onChange={set(worker.id, 'activity_status')} disabled={locked} className={FIELD}>
                      <option value="">—</option>
                      {ACTIVITY_STATUSES.map((status) => <option key={status} value={status}>{t(`labor.activityStatus.${status}`)}</option>)}
                    </select>
                  </label>
                  <label className={`${LABEL} col-span-2`}>{t('labor.field.activity')}<input maxLength={1000} value={row.activity} onChange={set(worker.id, 'activity')} disabled={locked} className={FIELD} /></label>
                  <label className={LABEL}>{t('labor.sheet.location')}<input maxLength={160} value={row.work_location} onChange={set(worker.id, 'work_location')} disabled={locked} className={FIELD} /></label>
                  <label className={LABEL}>{t('labor.sheet.planned')}<input type="number" min="0" step="any" value={row.planned_quantity} onChange={set(worker.id, 'planned_quantity')} disabled={locked} className={FIELD} /></label>
                  <label className={LABEL}>{t('labor.sheet.completed')}<input type="number" min="0" step="any" value={row.completed_quantity} onChange={set(worker.id, 'completed_quantity')} disabled={locked} className={FIELD} /></label>
                  {!locked && (
                    <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 self-end rounded-md border border-slate-200 px-2 text-[11px] font-extrabold text-slate-700 hover:bg-slate-50">
                      <input type="file" accept="image/*" className="sr-only" onChange={(event) => { addPhoto(worker.id, event.target.files?.[0]); event.target.value = '' }} />
                      {busy === `photo:${worker.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
                      {t('labor.sheet.photos', { count: row.photo_urls.length })}
                    </label>
                  )}
                </div>
                {editable && held(worker.id) && <p className="mt-1.5 text-[11px] font-bold text-amber-800">{t('labor.sheet.disputeHeld')}</p>}
              </fieldset>
            )
          })}
          <Notice notice={notice} />
          {editable && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-semibold text-slate-500">{t('labor.sheet.overtimeNote')}</p>
              <button type="button" onClick={save} disabled={busy === 'save' || !filled.length} className="inline-flex h-9 items-center gap-2 rounded-lg border-2 border-brand-600 bg-brand-500 px-4 text-xs font-extrabold text-slate-950 disabled:opacity-40">
                {busy === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{t('labor.sheet.save', { count: filled.length })}
              </button>
            </div>
          )}
        </div>
      )}
      {disputes.length > 0 && (
        <div className="mt-3">
          <h5 className="mb-1 text-[11px] font-extrabold uppercase tracking-wide text-amber-700">{t('labor.dispute.openOnRequest')}</h5>
          <DisputeList disputes={disputes} onResolve={editable ? resolve : null} busyId={busy.startsWith('dispute:') ? busy.slice(8) : null} />
        </div>
      )}
    </div>
  )
}
