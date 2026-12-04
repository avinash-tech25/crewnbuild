/**
 * The project's builder reviews the attendance disputes Labour Suppliers raised on the
 * project's labour requests, and accepts or rejects the open ones. It reuses the
 * existing routes: the project's labour requests (all of them, for its builder), each
 * request's disputes, and the one resolve route. The server checks that the caller is
 * the project's builder (or the request's Site Engineer); the original record stays.
 * Shown on the builder's Site Activity tab, and only when the project has a dispute.
 */
import { useCallback, useEffect, useState } from 'react'
import { MessageSquareWarning } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { fetchProjectLaborRequests, fetchRequestDisputes, laborErrorMessage, resolveAttendanceDispute } from '../labourApi.js'
import { DisputeList } from './LabourAttendanceMonitor.jsx'
import { Notice } from './WorkerRegisterSection.jsx'

// Only an accepted (or since completed) request can have worker-days, so only those are asked.
const WITH_ATTENDANCE = ['ACCEPTED', 'COMPLETED']

export function ProjectLabourDisputes({ projectId }) {
  const { t } = useLanguage()
  const [disputes, setDisputes] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [notice, setNotice] = useState(null)

  const load = useCallback(() => fetchProjectLaborRequests(projectId)
    .then((requests) => Promise.all((requests || [])
      .filter((request) => WITH_ATTENDANCE.includes(request.status))
      .map((request) => fetchRequestDisputes(request.id))))
    .then((lists) => setDisputes(lists.flat().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))))
    .catch((error) => setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.dispute.loadFailed')) }))
    .finally(() => setLoaded(true)), [projectId])
  useEffect(() => { load() }, [load])

  const resolve = async (dispute, decision, note) => {
    setBusyId(dispute.id)
    setNotice(null)
    try {
      await resolveAttendanceDispute(dispute.id, decision, note)
      await load()
      setNotice({ tone: 'ok', text: t(decision === 'ACCEPT' ? 'labor.dispute.accepted' : 'labor.dispute.rejected') })
    } catch (error) {
      setNotice({ tone: 'error', text: laborErrorMessage(error, t('labor.dispute.failed')) })
    } finally { setBusyId(null) }
  }

  if (!loaded || (!disputes.length && !notice)) return null
  const open = disputes.filter((dispute) => dispute.status === 'OPEN')
  const decided = disputes.filter((dispute) => dispute.status !== 'OPEN').slice(0, 10)
  return (
    <section className="mb-3 rounded-xl border border-amber-200 bg-amber-50/40 p-3" data-testid="project-labour-disputes">
      <h4 className="mb-2 inline-flex items-center gap-1.5 text-xs font-extrabold text-amber-800">
        <MessageSquareWarning className="h-3.5 w-3.5" />{t('labor.dispute.reviewTitle')}
        <span className="rounded-full bg-amber-100 px-1.5 text-[10px] tabular-nums">{open.length}</span>
      </h4>
      <div className="space-y-2">
        <Notice notice={notice} />
        {open.length
          ? <DisputeList disputes={open} onResolve={resolve} busyId={busyId} showProject />
          : <p className="text-xs font-semibold text-graphite/55">{t('labor.dispute.nonePending')}</p>}
        {decided.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer font-extrabold text-graphite/60">{t('labor.dispute.recent')}</summary>
            <div className="mt-2"><DisputeList disputes={decided} showProject /></div>
          </details>
        )}
      </div>
    </section>
  )
}
