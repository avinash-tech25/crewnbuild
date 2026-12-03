import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  BriefcaseBusiness,
  Home,
  LayoutGrid,
  List,
  Copy,
  HardHat,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Search,
  Send,
  Trash2,
  Truck,
  UserRound,
  Users,
  X,
} from 'lucide-react'
import { SmartImage } from '../../../shared/ui/ui.jsx'
import { EntityAvatar, InitialsAvatar } from '../../../shared/ui/EntityPill.jsx'
import { properName, properPlace } from '../../../shared/utils/displayName.js'
import { CardAvatar, CardChip, CardGrid, CardStatus, ListCard, cardButtonClass } from '../../../shared/ui/ListCard.jsx'
import { DETAIL_DIALOG_SIZE } from '../../../shared/ui/DetailDialog.jsx'
import { userAvatarSrc } from '../../../shared/ui/avatars.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { optionLabel, SUPPLIER_CATEGORY_KEYS, SUPPLIER_TYPE_KEYS } from '../../../i18n/optionKeys.js'
import { ENGINEER_CATEGORY_LABEL_KEYS } from '../../onboarding/profileConstants.js'
import { formatDate } from '../../../shared/utils/formatters.js'
import { projectStatusText } from '../builderHelpers.js'
import { assignmentCoverage } from '../supplierAssignment.js'
import { OWNER_PROJECT_CARD_SIZE } from '../../owner/components/OwnerProjectViews.jsx'

// The city of an address: its last comma-separated part.
const cityOf = (address) => properPlace(String(address || '').split(',').map((part) => part.trim()).filter(Boolean).pop() || '')

function CopyButton({ text, label, className = 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-extrabold text-slate-700 transition hover:border-brand-300 hover:bg-brand-50 hover:text-brand-800' }) {
  const { t } = useLanguage()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      className={className}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? t('ce.copied') : label}
    </button>
  )
}

// Experience bands for the filter, in years.
const EXPERIENCE_BANDS = [
  { id: '0-2', from: 0, to: 2 },
  { id: '3-5', from: 3, to: 5 },
  { id: '6-10', from: 6, to: 10 },
  { id: '10+', from: 11, to: Infinity },
]

// One filter dropdown. Module level, so a change never rebuilds it.
// On a phone each filter keeps a usable width and the (wrapping) row puts them
// two to a line; they were squeezed to ~27px each on one line and overlapped.
export function FilterSelect({ value, onChange, label, children }) {
  return (
    <label className="relative min-w-[min(100%,8.5rem)] flex-1 sm:min-w-0 sm:flex-none">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        className="h-9 w-full min-w-0 appearance-none rounded-lg border border-slate-200 bg-white pl-3 pr-8 text-xs font-bold text-slate-700 outline-none transition focus:border-brand-400 sm:w-auto"
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
    </label>
  )
}

// "5 Years", or "Fresher" for none; a dash when it was never given.
function experienceText(years, t) {
  if (years === null || years === undefined || years === '') return '—'
  return Number(years) > 0 ? t('ce.yearsCount', { years }) : t('ce.fresher')
}

// The one empty state of the four tabs: icon, message, and a button where there is an action.
function EmptyTab({ icon: Icon, title, message = null, action = null }) {
  return (
    <section className="rounded-xl border border-dashed border-brand-200 bg-white p-8 text-center">
      <Icon className="mx-auto mb-2.5 h-8 w-8 text-brand-400" aria-hidden="true" />
      <h2 className="font-display text-base font-extrabold text-slate-950">{title}</h2>
      {message && <p className="mx-auto mt-1 max-w-md text-[13px] font-medium text-slate-500">{message}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </section>
  )
}

/**
 * The builder's own site engineers: search, filters, and a grid of cards or a
 * list. Busy means the engineer holds at least one project here; Active means
 * none -- the only two states the data carries. Every action is the one the
 * old cards used: open the profile, Assign Project, Unassign.
 */
function MyTeamEngineers({ engineers, onViewEngineer, onAssignProject, onUnassignProject, search: sharedSearch, onSearchChange, onInvite = null }) {
  const { t, td } = useLanguage()
  const [localSearch, setLocalSearch] = useState('')
  // The header search box drives this list when the dashboard passes it in.
  const search = sharedSearch ?? localSearch
  const setSearch = onSearchChange ?? setLocalSearch
  const [location, setLocation] = useState('')
  const [experience, setExperience] = useState('')
  const [projects, setProjects] = useState('')
  const [status, setStatus] = useState('')
  const [view, setViewState] = useState(() => {
    try { return localStorage.getItem('crewnbuild_builder_engineers_view') === 'list' ? 'list' : 'grid' } catch { return 'grid' }
  })
  const setView = (next) => {
    setViewState(next)
    try { localStorage.setItem('crewnbuild_builder_engineers_view', next) } catch { /* storage unavailable */ }
  }

  const pincodes = useMemo(() => [...new Set(engineers.map((engineer) => engineer.pincode).filter(Boolean))].sort(), [engineers])
  // Busy is the server's one rule (`working_on_project`): an ACTIVE assignment on
  // a project that is still running -- the same rule the House Owner screens and
  // the assignment check use. The older count-based test stays only as a
  // fallback for a payload without the flag.
  const isBusy = (engineer) => (typeof engineer.working_on_project === 'boolean'
    ? engineer.working_on_project
    : Number(engineer.project_count || 0) > 0 || (engineer.assigned_projects || []).length > 0)
  // Working on a running project that is not one of this builder's: there is
  // nothing for this builder to assign or unassign until that project lets go.
  const isWorkingElsewhere = (engineer) => Boolean(engineer.working_on_other_project)

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return engineers.filter((engineer) => {
      if (needle && ![engineer.name, engineer.pincode, engineer.address].some((value) => String(value || '').toLowerCase().includes(needle))) return false
      if (location && engineer.pincode !== location) return false
      if (experience) {
        const band = EXPERIENCE_BANDS.find((item) => item.id === experience)
        const years = Number(engineer.experience_years || 0)
        if (band && (years < band.from || years > band.to)) return false
      }
      if (projects === 'on' && !isBusy(engineer)) return false
      if (projects === 'off' && isBusy(engineer)) return false
      if (status === 'busy' && !isBusy(engineer)) return false
      if (status === 'active' && isBusy(engineer)) return false
      return true
    })
  }, [engineers, search, location, experience, projects, status])


  const statusPill = (engineer) => (isBusy(engineer)
    ? <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{t('ce.busy')}</span>
    : <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{t('ce.available')}</span>)

  const actionButton = (engineer, wide = true) => (isWorkingElsewhere(engineer) ? (
    <span
      role="note"
      onClick={(event) => event.stopPropagation()}
      className={`inline-flex h-8 cursor-not-allowed items-center justify-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-3 text-center text-[11px] font-extrabold text-amber-700 ${wide ? 'w-full' : ''}`}
    >
      {t('ce.workingOnAnotherProject')}
    </span>
  ) : (engineer.assigned_projects || []).length > 0 ? (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onUnassignProject(engineer) }}
      className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-extrabold text-rose-600 transition hover:bg-rose-100 ${wide ? 'w-full' : ''}`}
    >
      <X className="h-3.5 w-3.5" /> {t('ce.unassign')}
    </button>
  ) : (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onAssignProject(engineer) }}
      className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-brand-800 px-3 text-xs font-extrabold text-white transition hover:bg-brand-900 ${wide ? 'w-full' : ''}`}
    >
      <HardHat className="h-3.5 w-3.5" /> {t('ce.assignProject')}
    </button>
  ))

  // The same action as actionButton, placed on a card's footer: Unassign on the
  // left (red text), Assign Project on the right; the "working on another
  // project" note sits on the left where there is no action.
  const cardAction = (engineer, side) => {
    if (isWorkingElsewhere(engineer)) {
      return side === 'secondary' ? (
        <span role="note" onClick={(event) => event.stopPropagation()} className="inline-flex h-9 cursor-not-allowed items-center rounded-lg border border-amber-200 bg-amber-50 px-3 text-[11px] font-extrabold text-amber-700">
          {t('ce.workingOnAnotherProject')}
        </span>
      ) : null
    }
    if ((engineer.assigned_projects || []).length > 0) {
      return side === 'secondary' ? (
        <button type="button" onClick={() => onUnassignProject(engineer)} className={cardButtonClass('danger')}>
          <X className="h-3.5 w-3.5" /> {t('ce.unassign')}
        </button>
      ) : null
    }
    return side === 'primary' ? (
      <button type="button" onClick={() => onAssignProject(engineer)} className={cardButtonClass('primary')}>
        <HardHat className="h-3.5 w-3.5" /> {t('ce.assignProject')}
      </button>
    ) : null
  }

  return (
    <div className="space-y-3">
      {/* Search, filters and the grid / list switch */}
      {engineers.length > 0 && (
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <label className="flex h-9 min-w-0 shrink-0 items-center gap-2 rounded-lg border lg:flex-1 lg:shrink border-slate-200 bg-white px-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('ce.filter.searchPh')}
            aria-label={t('ce.filter.searchPh')}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect value={location} onChange={setLocation} label={t('ce.filter.allLocations')}>
            <option value="">{t('ce.filter.allLocations')}</option>
            {pincodes.map((pincode) => <option key={pincode} value={pincode}>{pincode}</option>)}
          </FilterSelect>
          <FilterSelect value={experience} onChange={setExperience} label={t('ce.filter.experience')}>
            <option value="">{t('ce.filter.experience')}</option>
            {EXPERIENCE_BANDS.map((band) => (
              <option key={band.id} value={band.id}>
                {band.to === Infinity ? t('ce.filter.yearsPlus', { from: band.from - 1 }) : t('ce.filter.yearsRange', { from: band.from, to: band.to })}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect value={projects} onChange={setProjects} label={t('ce.filter.projects')}>
            <option value="">{t('ce.filter.projects')}</option>
            <option value="on">{t('ce.filter.onProject')}</option>
            <option value="off">{t('ce.filter.notOnProject')}</option>
          </FilterSelect>
          <FilterSelect value={status} onChange={setStatus} label={t('ce.filter.status')}>
            <option value="">{t('ce.filter.status')}</option>
            <option value="active">{t('ce.available')}</option>
            <option value="busy">{t('ce.busy')}</option>
          </FilterSelect>
          <div className="flex h-9 items-center rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label={`${t('ce.view.grid')} / ${t('ce.view.list')}`}>
            {[{ id: 'grid', icon: LayoutGrid, label: t('ce.view.grid') }, { id: 'list', icon: List, label: t('ce.view.list') }].map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setView(option.id)}
                aria-pressed={view === option.id}
                title={option.label}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-extrabold transition ${view === option.id ? 'bg-brand-800 text-white' : 'text-slate-500 hover:text-slate-800'}`}
              >
                <option.icon className="h-3.5 w-3.5" /> <span className="hidden sm:inline">{option.label}</span>
              </button>
            ))}
          </div>
          {/* Invite sits after the grid / list switch. */}
          {onInvite && (
            <button
              type="button"
              onClick={() => onInvite({})}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-xs font-extrabold text-white transition hover:bg-brand-700"
            >
              <UserRound className="h-3.5 w-3.5" /> {t('ce.inviteEngineer')}
            </button>
          )}
        </div>
      </div>
      )}

      {engineers.length === 0 ? (
        <EmptyTab
          icon={HardHat}
          title={t('ce.noActiveEngineers')}
          action={onInvite && (
            <button
              type="button"
              onClick={() => onInvite({})}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-xs font-extrabold text-white transition hover:bg-brand-700"
            >
              <UserRound className="h-3.5 w-3.5" /> {t('ce.inviteEngineer')}
            </button>
          )}
        />
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-white p-6 text-center text-sm font-semibold text-slate-500">{t('ce.filter.noMatch')}</p>
      ) : view === 'list' ? (
        <div className="dash-scroll overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/90 text-[9px] font-extrabold uppercase tracking-wide text-slate-400">
                <th className="px-3 py-1.5">{t('role.engineer')}</th>
                <th className="px-3 py-1.5">{t('ce.col.location')}</th>
                <th className="px-3 py-1.5">{t('ce.filter.experience')}</th>
                <th className="px-3 py-1.5">{t('ce.filter.projects')}</th>
                <th className="px-3 py-1.5">{t('ce.filter.status')}</th>
                <th className="px-3 py-1.5 text-right">{t('dash.common.action')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((engineer) => (
                <tr key={engineer.user_id} onClick={() => onViewEngineer(engineer)} className="cursor-pointer border-b border-slate-100 last:border-b-0 hover:bg-slate-50/70">
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className="grid h-7 w-7 shrink-0 overflow-hidden rounded-full [&_span]:text-[10px]"><InitialsAvatar user={engineer} name={properName(engineer.name)} /></span>
                      <span className="font-bold text-slate-900">{properName(td(engineer.name))}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-slate-600"><span className="font-bold text-slate-800">{engineer.pincode || '—'}</span>{engineer.address ? <span className="block max-w-[200px] truncate text-[11px]" title={td(engineer.address)}>{td(engineer.address)}</span> : null}</td>
                  <td className="px-3 py-2 text-slate-700">{experienceText(engineer.experience_years, t)}</td>
                  <td className="px-3 py-2 text-slate-700">{engineer.project_count || 0}</td>
                  <td className="px-3 py-2">{statusPill(engineer)}</td>
                  <td className="px-3 py-2 text-right">{actionButton(engineer, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        // The same compact size as the project cards, and at least as tall as one
        // (230px), with the buttons at the bottom of the card, always 12px below the text.
        <div className={`${OWNER_PROJECT_CARD_SIZE} [&_[data-card=list]]:min-h-[230px] [&_[data-card-part=footer]]:!mt-auto [&_[data-card-part=footer]]:!pt-3`}>
        <CardGrid testId="builder-team-engineer-cards">
          {shown.map((engineer) => {
            const elsewhere = isWorkingElsewhere(engineer)
            const assigned = engineer.assigned_projects || []
            return (
              <ListCard
                key={engineer.user_id}
                onClick={() => onViewEngineer(engineer)}
                avatar={<CardAvatar fallback={<InitialsAvatar user={engineer} name={properName(engineer.name)} />} />}
                title={properName(td(engineer.name))}
                subtitle={t('role.engineer')}
                // Available / Busy in the top-right corner, beside the name.
                headerAction={isBusy(engineer)
                  ? <CardStatus status="busy" tone="amber">{t('ce.busy')}</CardStatus>
                  : <CardStatus status="active" tone="green">{t('ce.available')}</CardStatus>}
                secondary={(
                  <>
                    <button type="button" onClick={() => onViewEngineer(engineer)} className={cardButtonClass('secondary')}>
                      {t('ce.viewProfile')}
                    </button>
                    {cardAction(engineer, 'secondary')}
                  </>
                )}
                primary={cardAction(engineer, 'primary')}
              >
                {/* The project(s) this engineer holds, from the same assigned_projects data: first, under the name. */}
                {assigned.length > 0 && !elsewhere && (
                  <p className="truncate text-[11px] text-oc-muted" title={assigned.map((project) => td(project.title)).join(', ')}>{assigned.map((project) => td(project.title)).join(', ')}</p>
                )}
                {/* Location, experience and projects side by side, each label over its value. */}
                <dl className="grid min-w-0 grid-cols-3 gap-2 rounded-xl bg-oc-paper px-3 py-2.5">
                  {[
                    { key: 'location', label: t('ce.col.location'), value: [engineer.pincode, td(cityOf(engineer.address))].filter(Boolean).join(' · ') || '—', title: td(engineer.address || '') || undefined },
                    { key: 'experience', label: t('ce.filter.experience'), value: experienceText(engineer.experience_years, t) },
                    { key: 'projects', label: t('ce.filter.projects'), value: engineer.project_count || 0 },
                  ].map((fact) => (
                    <div key={fact.key} className="min-w-0">
                      <dt className="truncate text-[11px] font-semibold text-oc-muted">{fact.label}</dt>
                      <dd className="mt-0.5 truncate text-[13px] font-bold text-oc-ink" title={fact.title || String(fact.value)}>{fact.value}</dd>
                    </div>
                  ))}
                </dl>
                {/* The engineer's address, from the same record the Location above reads. */}
                {engineer.address && (
                  <p className="flex min-w-0 items-center gap-1 text-[11px] text-oc-muted" title={td(engineer.address)}>
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-oc-green" aria-hidden="true" />
                    <span className="shrink-0 font-semibold">{t('dash.common.address')}:</span>
                    <span className="truncate font-semibold text-oc-ink">{td(engineer.address)}</span>
                  </p>
                )}
              </ListCard>
            )
          })}
        </CardGrid>
        </div>
      )}
    </div>
  )
}

/**
 * Find Site Engineers: the nearby engineers for a pincode, narrowed by
 * location, experience and skill (their engineer category). The pincode box
 * and Find run the same search as before; Send Request is the same request.
 */
function FindEngineers({ engineers, pincode, onPincodeChange, onFind, onViewEngineer, onSendRequest, onRespond, sentEngineerIds, sendingEngineerId, search = '', onSearchChange }) {
  const { t, td } = useLanguage()
  // One box for both: digits look up engineers near that pincode, as before;
  // anything else narrows the loaded results by name, skill or address.
  const boxValue = search || pincode || ''
  const changeBox = (value) => {
    if (/^\d*$/.test(value)) {
      onSearchChange?.('')
      onPincodeChange?.(value.slice(0, 6))
    } else {
      onSearchChange?.(value)
    }
  }
  const clearBox = () => {
    onSearchChange?.('')
    onPincodeChange?.('')
  }
  const [location, setLocation] = useState('')
  const [experience, setExperience] = useState('')
  const [skill, setSkill] = useState('')
  const list = engineers || []
  const pincodes = useMemo(() => [...new Set(list.map((engineer) => engineer.pincode).filter(Boolean))].sort(), [list])
  const skills = useMemo(() => [...new Set(list.map((engineer) => engineer.specialization).filter(Boolean))].sort(), [list])
  const needle = search.trim().toLowerCase()
  const shown = useMemo(() => list.filter((engineer) => {
    if (needle && ![engineer.name, engineer.pincode, engineer.address, engineer.specialization].some((value) => String(value || '').toLowerCase().includes(needle))) return false
    // A pincode still being typed narrows what is loaded; six digits fetch afresh.
    if (pincode && !String(engineer.pincode || '').startsWith(pincode)) return false
    if (location && engineer.pincode !== location) return false
    if (experience) {
      const band = EXPERIENCE_BANDS.find((item) => item.id === experience)
      const years = Number(engineer.experience_years || 0)
      if (band && (years < band.from || years > band.to)) return false
    }
    if (skill && engineer.specialization !== skill) return false
    return true
  }), [list, needle, pincode, location, experience, skill])
  const skillLabel = (value) => optionLabel(t, ENGINEER_CATEGORY_LABEL_KEYS, value)

  return (
    <div className="space-y-3">
      {/* Pincode search, filters and Find */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <label className="flex h-9 min-w-0 shrink-0 items-center gap-2 rounded-lg border lg:flex-1 lg:shrink border-slate-200 bg-white px-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            value={boxValue}
            onChange={(event) => changeBox(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !search) onFind?.() }}
            placeholder={t('ce.findSearchPh')}
            aria-label={t('ce.findSearchPh')}
            className="min-w-0 flex-1 bg-transparent text-xs font-bold text-slate-800 outline-none placeholder:font-semibold placeholder:text-slate-400"
          />
          {boxValue && (
            <button type="button" onClick={clearBox} aria-label={t('dash.common.close')} className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-slate-200 text-slate-600 hover:bg-slate-300">
              <X className="h-3 w-3" />
            </button>
          )}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {list.length > 0 && (
          <>
          <FilterSelect value={location} onChange={setLocation} label={t('ce.filter.allLocations')}>
            <option value="">{t('ce.filter.allLocations')}</option>
            {pincodes.map((value) => <option key={value} value={value}>{value}</option>)}
          </FilterSelect>
          <FilterSelect value={experience} onChange={setExperience} label={t('ce.filter.allExperience')}>
            <option value="">{t('ce.filter.allExperience')}</option>
            {EXPERIENCE_BANDS.map((band) => (
              <option key={band.id} value={band.id}>
                {band.to === Infinity ? t('ce.filter.yearsPlus', { from: band.from - 1 }) : t('ce.filter.yearsRange', { from: band.from, to: band.to })}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect value={skill} onChange={setSkill} label={t('ce.filter.allSkills')}>
            <option value="">{t('ce.filter.allSkills')}</option>
            {skills.map((value) => <option key={value} value={value}>{skillLabel(value)}</option>)}
          </FilterSelect>
          </>
          )}
          <button
            type="button"
            onClick={() => onFind?.()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-800 px-4 text-xs font-extrabold text-white transition hover:bg-brand-900"
          >
            <Search className="h-3.5 w-3.5" /> {t('ce.find')}
          </button>
        </div>
      </div>

      {list.length === 0 ? (
        <EmptyTab icon={HardHat} title={t('ce.noEngineersFound')} message={t('ui.contractor.engineersInPincodeHint')} />
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-white p-6 text-center text-sm font-semibold text-slate-500">{t('ce.filter.noMatch')}</p>
      ) : (
        <CardGrid testId="builder-find-engineer-cards">
          {shown.map((engineer) => {
            // request_status comes from the engineer's pending membership row:
            // INCOMING (the engineer asked to join) or SENT (this builder asked).
            const incoming = engineer.request_status === 'INCOMING' && engineer.relationship_id
            const requestSent = engineer.request_status === 'SENT' || sentEngineerIds?.has(engineer.user_id)
            const isSending = sendingEngineerId === engineer.user_id
            const projects = Number(engineer.project_count || 0)
            return (
              <ListCard
                key={engineer.user_id}
                onClick={() => onViewEngineer(engineer)}
                avatar={<CardAvatar fallback={<InitialsAvatar user={engineer} name={properName(engineer.name)} />} />}
                title={properName(td(engineer.name))}
                subtitle={engineer.specialization ? skillLabel(engineer.specialization) : t('role.engineer')}
                status={incoming
                  ? <CardStatus status="pending">{t('ui.status.pending')}</CardStatus>
                  : <CardStatus status="available">{t('ce.available')}</CardStatus>}
                rows={[
                  { key: 'location', label: t('ce.col.location'), value: [engineer.pincode, td(cityOf(engineer.address))].filter(Boolean).join(' · ') || '—', title: td(engineer.address || '') || undefined },
                  { key: 'experience', label: t('ce.filter.experience'), value: experienceText(engineer.experience_years, t) },
                  { key: 'projects', label: t('ce.filter.projects'), value: projects },
                ]}
                // The same Accept / Reject as Pending Requests, on the same membership row.
                secondary={incoming ? (
                  <button type="button" onClick={() => onRespond?.(engineer.relationship_id, 'REJECT')} className={cardButtonClass('danger')}>
                    <X className="h-3.5 w-3.5" /> {t('ce.reject')}
                  </button>
                ) : null}
                primary={incoming ? (
                  <button type="button" onClick={() => onRespond?.(engineer.relationship_id, 'ACCEPT')} className={cardButtonClass('primary')}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> {t('ce.accept')}
                  </button>
                ) : requestSent ? (
                  <span className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-brand-50 px-3.5 text-xs font-bold text-brand-700 ring-1 ring-brand-100">
                    <Check className="h-3.5 w-3.5" /> {t('ce.requestSent')}
                  </span>
                ) : (
                  <button type="button" disabled={isSending} onClick={() => onSendRequest?.(engineer)} className={cardButtonClass('primary')}>
                    <Send className="h-3.5 w-3.5" /> {isSending ? t('ce.sending') : t('ce.sendRequest')}
                  </button>
                )}
              />
            )
          })}
        </CardGrid>
      )}
    </div>
  )
}

// The tone of a supplier's type chip, by the supplier's own type.
const SUPPLIER_TYPE_TONES = {
  'Material Supplier': 'green',
  'Labor Supplier': 'amber',
  'Equipment Supplier': 'blue',
}

/**
 * My Suppliers: the builder's accepted suppliers, searchable and filterable,
 * as cards or a list. Assign Project and Unassign are the same actions the old
 * cards used; a click on the card opens the supplier's profile.
 */
function MySuppliers({ suppliers, projectList = [], onFindSuppliers, onOpenSupplierProfile, onAssignSupplier, onUnassignSupplier, search: sharedSearch, onSearchChange }) {
  const { t, td } = useLanguage()
  const [localSearch, setLocalSearch] = useState('')
  const search = sharedSearch ?? localSearch
  const setSearch = onSearchChange ?? setLocalSearch
  const [location, setLocation] = useState('')
  const [service, setService] = useState('')
  const [ratingOrder, setRatingOrder] = useState('')
  const [view, setViewState] = useState(() => {
    try { return localStorage.getItem('crewnbuild_builder_suppliers_view') === 'list' ? 'list' : 'grid' } catch { return 'grid' }
  })
  const setView = (next) => {
    setViewState(next)
    try { localStorage.setItem('crewnbuild_builder_suppliers_view', next) } catch { /* storage unavailable */ }
  }
  const list = suppliers || []
  const pincodes = useMemo(() => [...new Set(list.map((supplier) => supplier.pincode).filter(Boolean))].sort(), [list])
  const services = useMemo(() => [...new Set(list.flatMap((supplier) => supplier.categories || []).filter(Boolean))].sort(), [list])
  const serviceLabel = (value) => optionLabel(t, SUPPLIER_CATEGORY_KEYS, value)
  const nameOf = (supplier) => properName(td(supplier.store_name || supplier.name)) || t('role.supplier')

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    let result = list.filter((supplier) => {
      if (needle && ![supplier.store_name, supplier.name, supplier.pincode, supplier.address, ...(supplier.categories || []).map(serviceLabel)]
        .some((value) => String(value || '').toLowerCase().includes(needle))) return false
      if (location && supplier.pincode !== location) return false
      if (service && !(supplier.categories || []).includes(service)) return false
      return true
    })
    if (ratingOrder) {
      result = [...result].sort((a, b) => (ratingOrder === 'high' ? 1 : -1) * (Number(b.rating || 0) - Number(a.rating || 0)))
    }
    return result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, search, location, service, ratingOrder])

  // Which of this builder's projects the supplier is already on: the same rule the
  // Assign drawer uses, so the card never offers a choice the drawer then refuses.
  const coverageOf = (supplier) => assignmentCoverage({ supplier, projectList, contractorSuppliers: list })
  const coverageText = (coverage) => (coverage.state === 'all'
    ? t('ce.assignedAllProjects')
    : t('ce.assignedNofM', { count: coverage.assigned, total: coverage.total }))

  const buttons = (supplier, compact = false) => {
    const assignments = supplier.assigned_projects || []
    const coverage = coverageOf(supplier)
    return (
      <div className={`flex items-center gap-2 ${compact ? 'justify-end' : ''}`}>
        {assignments.length > 0 && (
          <button
            type="button"
            onClick={(event) => { event.stopPropagation(); onUnassignSupplier?.(supplier) }}
            className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-extrabold text-rose-600 transition hover:bg-rose-100 ${compact ? '' : 'flex-1'}`}
          >
            <X className="h-3.5 w-3.5" /> {t('ce.unassign')}
          </button>
        )}
        {coverage.state === 'all' ? (
          // On every project already: nothing left to assign, so no active button.
          <button
            type="button"
            disabled
            onClick={(event) => event.stopPropagation()}
            className={`inline-flex h-8 cursor-not-allowed items-center justify-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-extrabold text-emerald-800 ${compact ? '' : 'flex-[1.4]'}`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> {t('ce.assignedAllProjects')}
          </button>
        ) : (
          <button
            type="button"
            onClick={(event) => { event.stopPropagation(); onAssignSupplier?.(supplier) }}
            className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-brand-800 px-3 text-xs font-extrabold text-white transition hover:bg-brand-900 ${compact ? '' : 'flex-[1.4]'}`}
          >
            <BriefcaseBusiness className="h-3.5 w-3.5" /> {t('ce.assignProject')}
          </button>
        )}
      </div>
    )
  }

  // Suppliers are found on the Suppliers tab of Find Clients.
  const findSuppliers = (
    <Link
      to="/contractor/find-clients?tab=suppliers"
      onClick={onFindSuppliers}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-xs font-extrabold text-white transition hover:bg-brand-700"
    >
      <Search className="h-3.5 w-3.5" /> {t('ce.findSuppliers')}
    </Link>
  )

  const acceptedPill = (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{t('ui.status.accepted')}</span>
  )

  return (
    <div className="space-y-3">
      {/* Search, filters and the grid / list switch */}
      {list.length > 0 && (
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <label className="flex h-9 min-w-0 shrink-0 items-center gap-2 rounded-lg border lg:flex-1 lg:shrink border-slate-200 bg-white px-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('ce.sup.searchPh')}
            aria-label={t('ce.sup.searchPh')}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect value={location} onChange={setLocation} label={t('ce.filter.allLocations')}>
            <option value="">{t('ce.filter.allLocations')}</option>
            {pincodes.map((value) => <option key={value} value={value}>{value}</option>)}
          </FilterSelect>
          <FilterSelect value={service} onChange={setService} label={t('ce.sup.allServices')}>
            <option value="">{t('ce.sup.allServices')}</option>
            {services.map((value) => <option key={value} value={value}>{serviceLabel(value)}</option>)}
          </FilterSelect>
          <FilterSelect value={ratingOrder} onChange={setRatingOrder} label={t('ce.sup.rating')}>
            <option value="">{t('ce.sup.rating')}</option>
            <option value="high">{t('ce.sup.ratingHigh')}</option>
            <option value="low">{t('ce.sup.ratingLow')}</option>
          </FilterSelect>
          <div className="flex h-9 items-center rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label={`${t('ce.view.grid')} / ${t('ce.view.list')}`}>
            {[{ id: 'grid', icon: LayoutGrid, label: t('ce.view.grid') }, { id: 'list', icon: List, label: t('ce.view.list') }].map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setView(option.id)}
                aria-pressed={view === option.id}
                title={option.label}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-extrabold transition ${view === option.id ? 'bg-brand-800 text-white' : 'text-slate-500 hover:text-slate-800'}`}
              >
                <option.icon className="h-3.5 w-3.5" /> <span className="hidden sm:inline">{option.label}</span>
              </button>
            ))}
          </div>
          {findSuppliers}
        </div>
      </div>
      )}

      {list.length === 0 ? (
        <EmptyTab icon={Truck} title={t('ce.noAcceptedSuppliers')} message={t('ce.noAcceptedSuppliersSub')} action={findSuppliers} />
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-white p-6 text-center text-sm font-semibold text-slate-500">{t('ce.filter.noMatch')}</p>
      ) : view === 'list' ? (
        <div className="dash-scroll overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/90 text-[9px] font-extrabold uppercase tracking-wide text-slate-400">
                <th className="px-3 py-1.5">{t('role.supplier')}</th>
                <th className="px-3 py-1.5">{t('ce.col.location')}</th>
                <th className="px-3 py-1.5">{t('ce.sup.rating')}</th>
                <th className="px-3 py-1.5">{t('ce.filter.projects')}</th>
                <th className="px-3 py-1.5">{t('ce.filter.status')}</th>
                <th className="px-3 py-1.5 text-right">{t('dash.common.action')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((supplier) => (
                <tr key={supplier.id} onClick={() => onOpenSupplierProfile?.(supplier)} className="cursor-pointer border-b border-slate-100 last:border-b-0 hover:bg-slate-50/70">
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <EntityAvatar user={supplier} role="SUPPLIER" alt={nameOf(supplier)} className="!h-7 !w-7" />
                      <div className="min-w-0">
                        <p className="truncate font-bold text-slate-900">{nameOf(supplier)}</p>
                        <p className="max-w-[220px] truncate text-[11px] text-slate-500">{(supplier.categories || []).map(serviceLabel).join(', ')}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2"><span className="font-bold text-slate-800">{supplier.pincode || '—'}</span><span className="block text-[11px] text-slate-500">{td(cityOf(supplier.address))}</span></td>
                  <td className="px-3 py-2 text-slate-700">{Number(supplier.rating || 0).toFixed(1)}</td>
                  <td className="px-3 py-2 text-slate-700" data-testid="supplier-coverage">
                    {coverageOf(supplier).total > 0 ? `${coverageOf(supplier).assigned} / ${coverageOf(supplier).total}` : (supplier.assigned_projects || []).length}
                  </td>
                  <td className="px-3 py-2">{acceptedPill}</td>
                  <td className="px-3 py-2">{buttons(supplier, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <CardGrid testId="builder-supplier-cards">
          {shown.map((supplier) => {
            const assignments = supplier.assigned_projects || []
            const servicesText = (supplier.categories || []).map(serviceLabel).join(', ')
            const coverage = coverageOf(supplier)
            const titles = (coverage.projects.length ? coverage.projects.map((project) => project.title) : assignments.map((project) => project.project_title))
              .map((title) => td(title)).filter(Boolean)
            return (
              <ListCard
                key={supplier.id}
                onClick={() => onOpenSupplierProfile?.(supplier)}
                avatar={<CardAvatar src={userAvatarSrc(supplier, 'SUPPLIER')} alt={nameOf(supplier)} />}
                title={nameOf(supplier)}
                subtitle={servicesText || t('role.supplier')}
                status={<CardStatus status="accepted">{t('ui.status.accepted')}</CardStatus>}
                rows={[
                  { key: 'location', label: t('ce.col.location'), value: [supplier.pincode, td(cityOf(supplier.address))].filter(Boolean).join(' · ') || '—', title: td(supplier.address || '') || undefined },
                  { key: 'rating', label: t('ce.sup.rating'), value: Number(supplier.rating || 0).toFixed(1) },
                  { key: 'projects', label: t('ce.filter.projects'), value: assignments.length },
                ]}
                // The supplier's own type, which the card's coloured edge used to carry.
                chips={supplier.supplier_category ? [
                  <CardChip key="type" tone={SUPPLIER_TYPE_TONES[supplier.supplier_category] || 'grey'}>{optionLabel(t, SUPPLIER_TYPE_KEYS, supplier.supplier_category)}</CardChip>,
                ] : []}
                secondary={assignments.length > 0 ? (
                  <button type="button" onClick={() => onUnassignSupplier?.(supplier)} className={cardButtonClass('danger')}>
                    <X className="h-3.5 w-3.5" /> {t('ce.unassign')}
                  </button>
                ) : null}
                primary={coverage.state === 'all' ? (
                  // On every project already: nothing left to assign, so no active button.
                  <button type="button" disabled className={cardButtonClass('primary')}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> {t('ce.assignedAllProjects')}
                  </button>
                ) : (
                  <button type="button" onClick={() => onAssignSupplier?.(supplier)} className={cardButtonClass('primary')}>
                    <BriefcaseBusiness className="h-3.5 w-3.5" /> {t('ce.assignProject')}
                  </button>
                )}
              >
                {/* How many of the builder's projects this supplier is on, and which. */}
                {titles.length > 0 && (
                  <div className="min-w-0 text-[11px]" data-testid="supplier-coverage">
                    {coverage.total > 0 && (
                      <p className={`font-extrabold ${coverage.state === 'all' ? 'text-emerald-800' : 'text-slate-800'}`}>{coverageText(coverage)}</p>
                    )}
                    <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-slate-600" title={titles.join(', ')}>
                      <Home className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <span className="truncate">{titles.join(', ')}</span>
                    </p>
                  </div>
                )}
              </ListCard>
            )
          })}
        </CardGrid>
      )}
    </div>
  )
}

/**
 * Pending Requests in the same card style as the other tabs: engineers asking
 * to join (Accept / Reject), invitations not yet used (code, share, Revoke),
 * and requests this builder sent. Every action is the one the tab already had.
 */
function PendingPartnerRequests({ pendingRequests, invitations, outgoingRequests, shareFrom, onRespond, onViewEngineer, onRevokeInvitation, search: sharedSearch, onSearchChange }) {
  const { t, td } = useLanguage()
  const [localSearch, setLocalSearch] = useState('')
  const search = sharedSearch ?? localSearch
  const setSearch = onSearchChange ?? setLocalSearch
  const [type, setType] = useState('')
  const needle = search.trim().toLowerCase()
  const matches = (...values) => !needle || values.some((value) => String(value || '').toLowerCase().includes(needle))
  const joinShown = (type === '' || type === 'join') ? pendingRequests.filter((engineer) => matches(engineer.name, engineer.pincode, engineer.address)) : []
  const inviteShown = (type === '' || type === 'invite') ? invitations.filter((invitation) => matches(invitation.phone, invitation.email, invitation.invite_code)) : []
  const sentShown = (type === '' || type === 'sent') ? outgoingRequests.filter((engineer) => matches(engineer.name, engineer.pincode, engineer.address)) : []
  const nothingAtAll = pendingRequests.length === 0 && invitations.length === 0 && outgoingRequests.length === 0

  const SectionTitle = ({ title, count }) => (
    <div className="flex items-center gap-2">
      <p className="text-xs font-extrabold uppercase tracking-wide text-slate-400">{title}</p>
      <span className="grid h-5 min-w-5 place-items-center rounded-full bg-slate-100 px-1.5 text-[10px] font-extrabold text-slate-600">{count}</span>
    </div>
  )
  const engineerCard = (engineer, { status, secondary = null, primary = null, dateLabel }) => (
    <ListCard
      key={engineer.relationship_id || engineer.user_id}
      onClick={() => onViewEngineer(engineer)}
      avatar={<CardAvatar fallback={<InitialsAvatar user={engineer} name={properName(engineer.name)} />} />}
      title={properName(td(engineer.name))}
      subtitle={t('role.engineer')}
      status={status}
      rows={[
        { key: 'location', label: t('ce.col.location'), value: [engineer.pincode, td(cityOf(engineer.address))].filter(Boolean).join(' · ') || '—', title: td(engineer.address || '') || undefined },
        { key: 'experience', label: t('ce.filter.experience'), value: experienceText(engineer.experience_years, t) },
        { key: 'date', label: dateLabel || t('ce.pend.received'), value: formatDate(engineer.created_at, '—') },
      ]}
      secondary={secondary}
      primary={primary}
    />
  )

  return (
    <div className="space-y-3">
      {/* Search and type */}
      {!nothingAtAll && (
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <label className="flex h-9 min-w-0 shrink-0 items-center gap-2 rounded-lg border lg:flex-1 lg:shrink border-slate-200 bg-white px-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('ce.pend.searchPh')}
            aria-label={t('ce.pend.searchPh')}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400"
          />
        </label>
        <FilterSelect value={type} onChange={setType} label={t('ce.pend.allTypes')}>
          <option value="">{t('ce.pend.allTypes')}</option>
          <option value="join">{t('ce.pendingJoinRequests')} ({pendingRequests.length})</option>
          <option value="invite">{t('ce.pendingInvitations')} ({invitations.length})</option>
          <option value="sent">{t('ce.sentRequests')} ({outgoingRequests.length})</option>
        </FilterSelect>
      </div>
      )}

      {nothingAtAll ? (
        <EmptyTab icon={Clock} title={t('ce.noPendingRequests')} />
      ) : joinShown.length === 0 && inviteShown.length === 0 && sentShown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-white p-6 text-center text-sm font-semibold text-slate-500">{t('ce.filter.noMatch')}</p>
      ) : null}

      {/* Engineers asking to join */}
      {joinShown.length > 0 && (
        <section className="space-y-2">
          <SectionTitle title={t('ce.pendingJoinRequests')} count={joinShown.length} />
          <CardGrid testId="builder-pending-join-cards">
            {joinShown.map((engineer) => engineerCard(engineer, {
              status: <CardStatus status="pending">{t('ui.status.pending')}</CardStatus>,
              secondary: (
                <button type="button" onClick={() => onRespond(engineer.relationship_id, 'REJECT')} className={cardButtonClass('danger')}>
                  <X className="h-3.5 w-3.5" /> {t('ce.reject')}
                </button>
              ),
              primary: (
                <button type="button" onClick={() => onRespond(engineer.relationship_id, 'ACCEPT')} className={cardButtonClass('primary')}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> {t('ce.accept')}
                </button>
              ),
            }))}
          </CardGrid>
        </section>
      )}

      {/* Invitations not yet used */}
      {inviteShown.length > 0 && (
        <section className="space-y-2">
          <SectionTitle title={t('ce.pendingInvitations')} count={inviteShown.length} />
          <CardGrid testId="builder-pending-invite-cards">
            {inviteShown.map((invitation) => (
              <ListCard
                key={invitation.id}
                avatar={<CardAvatar fallback={<Mail className="h-4 w-4 text-violet-700" />} />}
                title={invitation.phone || invitation.email || t('ce.waitingForEngineer')}
                subtitle={<>{t('ce.pend.inviteCode')}: <span className="font-mono font-extrabold tracking-wider text-brand-800">{invitation.invite_code}</span></>}
                status={<CardStatus status="pending" tone="violet">{t('ui.status.pending')}</CardStatus>}
                secondary={(
                  <>
                    <CopyButton text={invitation.invite_code} label={t('ce.copyCode')} className={cardButtonClass('secondary')} />
                    <CopyButton text={invitation.invite_link} label={t('ce.copyLink')} className={cardButtonClass('secondary')} />
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(t('ce.shareMessage', { name: shareFrom, code: invitation.invite_code, link: invitation.invite_link }))}`}
                      target="_blank"
                      rel="noreferrer"
                      className={cardButtonClass('secondary')}
                    >
                      <MessageCircle className="h-3.5 w-3.5" /> {t('ce.whatsapp')}
                    </a>
                    <a
                      href={`sms:?body=${encodeURIComponent(t('ui.contractor.smsInviteMessage', { code: invitation.invite_code, name: shareFrom, link: invitation.invite_link }))}`}
                      className={cardButtonClass('secondary')}
                    >
                      <Send className="h-3.5 w-3.5" /> {t('ui.contractor.sms')}
                    </a>
                    {onRevokeInvitation && (
                      <button type="button" onClick={() => onRevokeInvitation(invitation.id)} className={cardButtonClass('danger')}>
                        <Trash2 className="h-3.5 w-3.5" /> {t('ui.contractor.revoke')}
                      </button>
                    )}
                  </>
                )}
              />
            ))}
          </CardGrid>
        </section>
      )}

      {/* Requests this builder sent */}
      {sentShown.length > 0 && (
        <section className="space-y-2">
          <SectionTitle title={t('ce.sentRequests')} count={sentShown.length} />
          <CardGrid testId="builder-pending-sent-cards">
            {sentShown.map((engineer) => engineerCard(engineer, {
              status: <CardStatus status="requested" tone="amber">{t('ce.requestSent')}</CardStatus>,
              dateLabel: t('dash.contractor.filter.sent'),
            }))}
          </CardGrid>
        </section>
      )}
    </div>
  )
}

export function MySiteEngineersSection({
  teamData,
  contractorName,
  onInvite,
  onRespond,
  onViewEngineer,
  onAssignProject,
  onUnassignProject,
  onRevokeInvitation,
  message,
  // New props for 3-tab layout
  activeTab = 'team',
  onTabChange,
  // Find Engineers props
  engineers,
  engineersPincode,
  onPincodeChange,
  onSendEngineerRequest,
  sentEngineerIds,
  sendingEngineerId,
  onRefreshNearbyEngineers,
  // Supplier props
  contractorSuppliers,
  // The builder's projects, for each supplier card's 'N of M projects'.
  projectList = [],
  onOpenSupplierProfile,
  onAssignSupplier,
  onUnassignSupplier,
  // Opening Find Clients from My Suppliers clears its new-leads dot, as the menu item does.
  onFindSuppliers,
  // The dashboard header's search box, shared with every tab's own search.
  searchQuery,
  onSearchChange,
}) {
  const { t } = useLanguage()
  const active = teamData.active || []
  const pendingRequests = teamData.pending_requests || []
  const invitations = teamData.invitations || []
  const outgoingRequests = teamData.outgoing_requests || []
  const shareFrom = contractorName || t('ce.yourBuilder')
  const tabs = [
    { id: 'team', label: t('ui.siteEngineers'), icon: Users, count: active.length },
    { id: 'find', label: t('ui.findEngineers'), icon: Search, count: (engineers || []).length },
    { id: 'suppliers', label: t('ce.mySuppliers'), icon: Truck, count: (contractorSuppliers || []).length },
    { id: 'pending', label: t('ce.pendingRequests'), icon: Clock, count: pendingRequests.length + invitations.length + outgoingRequests.length },
  ]
  return (
    <div className="space-y-4">
      {/* The caption that sat here said "My Site Engineers" directly under the
          navigation item of the same name. Invite Site Engineer moved up with
          it, onto the page header row, the slot this shell already gives an
          action -- the same place the House Owner's Create New Project sits. */}
      {/* Tab bar — full width on its own row, so all four tabs fit and the
          strip never has to scroll sideways. */}
      <div className="flex gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => onTabChange?.(tab.id)}
              className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-xl px-4 text-xs font-extrabold transition ${
                isActive ? 'bg-brand-700 text-white shadow-sm' : 'text-graphite/55 hover:bg-slate-50 hover:text-graphite'
              }`}
            >
              <tab.icon className="h-4 w-4" />
              {tab.label}
              {tab.count !== undefined && (
                <span className={`grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[10px] font-extrabold tabular-nums ${isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>{tab.count}</span>
              )}
            </button>
          )
        })}
      </div>

      {message && <p className="rounded-xl border border-brand-100 bg-brand-50 px-4 py-2.5 text-sm font-bold text-brand-800">{message}</p>}

      {/* Tab: My Team — the builder's own site engineers */}
      {activeTab === 'team' && (
        <MyTeamEngineers
          engineers={active}
          onViewEngineer={onViewEngineer}
          onAssignProject={onAssignProject}
          onUnassignProject={onUnassignProject}
          search={searchQuery}
          onSearchChange={onSearchChange}
          onInvite={onInvite}
        />
      )}

      {/* Tab: Find Site Engineers */}
      {activeTab === 'find' && (
        <FindEngineers
          engineers={engineers}
          pincode={engineersPincode}
          onPincodeChange={onPincodeChange}
          onFind={onRefreshNearbyEngineers}
          onViewEngineer={onViewEngineer}
          onSendRequest={onSendEngineerRequest}
          onRespond={onRespond}
          sentEngineerIds={sentEngineerIds}
          sendingEngineerId={sendingEngineerId}
          search={searchQuery}
          onSearchChange={onSearchChange}
        />
      )}

      {/* Tab: My Suppliers — the builder's accepted suppliers */}
      {activeTab === 'suppliers' && (
        <MySuppliers
          suppliers={contractorSuppliers}
          projectList={projectList}
          onFindSuppliers={onFindSuppliers}
          onOpenSupplierProfile={onOpenSupplierProfile}
          onAssignSupplier={onAssignSupplier}
          onUnassignSupplier={onUnassignSupplier}
          search={searchQuery}
          onSearchChange={onSearchChange}
        />
      )}

      {/* Tab: Pending Requests — join requests, invitations and sent requests */}
      {activeTab === 'pending' && (
        <PendingPartnerRequests
          pendingRequests={pendingRequests}
          invitations={invitations}
          outgoingRequests={outgoingRequests}
          shareFrom={shareFrom}
          onRespond={onRespond}
          onViewEngineer={onViewEngineer}
          onRevokeInvitation={onRevokeInvitation}
          search={searchQuery}
          onSearchChange={onSearchChange}
        />
      )}
    </div>
  )
}

export function InviteEngineerDrawer({ contractorName, prefill, onClose, onGenerate, inviteResult, error, busy }) {
  const { t } = useLanguage()
  const [phone, setPhone] = useState(prefill?.phone || '')
  const [email, setEmail] = useState(prefill?.email || '')
  useEffect(() => {
    if (prefill?.phone) setPhone(prefill.phone)
    if (prefill?.email) setEmail(prefill.email)
  }, [prefill])
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])
  const shareMessage = t('ce.shareMessage', { name: contractorName, code: inviteResult?.invite_code || '', link: inviteResult?.invite_link || '' })

  return (
    <div className="fixed inset-0 z-dialog flex items-center justify-center p-4 sm:p-6">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <motion.aside
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', stiffness: 340, damping: 34 }}
        className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">{t('ce.inviteEngineer')}</p>
            <h3 className="truncate font-display text-base font-extrabold text-slate-950">{t('ce.inviteSubtitle')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ce.closeInvitePanel')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {!inviteResult ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault()
                onGenerate({ phone, email })
              }}
            >
              <div>
                <p className="mb-1 text-xs font-extrabold uppercase tracking-wide text-slate-400">{t('ps.phone')}</p>
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5">
                  <Phone className="h-4 w-4 shrink-0 text-brand-600" />
                  <input value={phone} onChange={(event) => setPhone(event.target.value.replace(/\D/g, '').slice(-10))} placeholder={t('ce.phonePlaceholder')} className="h-10 w-full bg-transparent text-sm font-bold text-slate-800 outline-none placeholder:font-semibold placeholder:text-slate-400" />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-px flex-1 bg-slate-100" />
                <span className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">{t('ce.or')}</span>
                <span className="h-px flex-1 bg-slate-100" />
              </div>
              <div>
                <p className="mb-1 text-xs font-extrabold uppercase tracking-wide text-slate-400">{t('ps.email')}</p>
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5">
                  <Mail className="h-4 w-4 shrink-0 text-brand-600" />
                  <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder={t('ce.emailPlaceholder')} className="h-10 w-full bg-transparent text-sm font-bold text-slate-800 outline-none placeholder:font-semibold placeholder:text-slate-400" />
                </div>
              </div>
              {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-bold text-rose-700">{error}</p>}
              <button
                type="submit"
                disabled={busy || (!phone && !email)}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand-600 text-sm font-extrabold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
              >
                {busy ? t('ce.generating') : t('ce.generateInvitation')}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center">
                <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-600" />
                <p className="mt-2 text-sm font-extrabold text-emerald-800">{t('ce.invitationGenerated')}</p>
                <p className="mt-0.5 text-xs font-medium text-emerald-700">{t('ce.shareCode')}</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">{t('ce.teamCode')}</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tracking-widest text-brand-800">{inviteResult.invite_code}</p>
                <p className="mt-2 truncate text-xs font-medium text-slate-500">{inviteResult.invite_link}</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <CopyButton text={inviteResult.invite_code} label={t('ce.copyCode')} />
                <CopyButton text={inviteResult.invite_link} label={t('ce.copyLink')} />
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(shareMessage)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 text-xs font-extrabold text-white transition hover:bg-emerald-700"
                >
                  <MessageCircle className="h-4 w-4" /> {t('ce.whatsapp')}
                </a>
                <a
                  href={`sms:?body=${encodeURIComponent(shareMessage)}`}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white text-xs font-extrabold text-slate-700 transition hover:border-brand-300 hover:bg-brand-50 hover:text-brand-800"
                >
                  <Send className="h-4 w-4" /> {t('ui.contractor.sms')}
                </a>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <p className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">{t('ce.invitationMessage')}</p>
                <p className="mt-1 whitespace-pre-line text-xs font-medium leading-relaxed text-slate-600">{shareMessage}</p>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={onClose} className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-200 bg-white px-5 text-sm font-extrabold text-slate-600 transition hover:bg-slate-50">
                  {t('ce.done')}
                </button>
              </div>
            </div>
          )}
        </div>
      </motion.aside>
    </div>
  )
}

export function AssignProjectDrawer({ engineer, projectList, onClose, onAssign, busy, successProject, error, assignedByProject }) {
  const { t, td } = useLanguage()
  const [selectedProject, setSelectedProject] = useState(null)
  const engineerName = td(engineer?.name) || t('ce.thisEngineer')
  // One running project per Site Engineer: while they are on one, none of
  // these projects can be given to them (the server refuses it too).
  const engineerBusy = Boolean(engineer?.working_on_project)

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-dialog">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
        onClick={onClose}
      />
      {/* A centred window, as the engineer profile opens, rather than a
          panel sliding in from the right. */}
      <motion.aside
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 16 }}
        transition={{ duration: 0.2 }}
        role="dialog"
        aria-modal="true"
        className="relative flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">{t('ce.assignProject')}</p>
            <h3 className="truncate font-display text-base font-extrabold text-slate-950">{engineerName}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ce.closeAssignPanel')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {successProject ? (
            <div className="flex h-full flex-col items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 p-8 text-center">
              <span className="grid h-14 w-14 place-items-center rounded-full bg-white text-emerald-600">
                <CheckCircle2 className="h-8 w-8" />
              </span>
              <h3 className="mt-4 font-display text-xl font-extrabold text-slate-950">{t('ce.projectAssigned')}</h3>
              <p className="mt-2 text-sm font-medium leading-relaxed text-slate-500">
                {t('ui.contractor.projectAssignedTo', { project: td(successProject.title), name: engineerName })}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-6 inline-flex h-10 items-center justify-center rounded-lg bg-brand-600 px-7 text-sm font-extrabold text-white transition hover:bg-brand-700"
              >
                {t('ce.done')}
              </button>
            </div>
          ) : !selectedProject ? (
            <>
              <p className="text-xs font-bold text-slate-600">{t('ui.contractor.chooseProjectToAssign', { name: engineerName })}</p>
              {engineerBusy && (
                <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-extrabold text-amber-700">
                  {t('ce.workingOnAnotherProject')}
                </p>
              )}
              {projectList.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-sm font-semibold text-slate-400">
                  {t('ce.noProjectsYet')}
                </p>
              ) : (
                <div className="space-y-2">
                  {projectList.map((project) => {
                    const assignedTo = assignedByProject?.[project.id]
                    return (
                      <div
                        key={project.id}
                        className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 transition ${
                          assignedTo
                            ? 'border-slate-200 bg-slate-50/60'
                            : 'border-slate-200 bg-slate-50 hover:border-brand-200 hover:bg-white'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-extrabold text-slate-950">{td(project.title)}</p>
                          {assignedTo ? (
                            <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" /> {t('ui.contractor.assignedToName', { name: td(assignedTo) })}
                            </p>
                          ) : (
                            <p className="text-xs font-medium text-slate-500">{t('ui.contractor.pincodeStatus', { pincode: project.pincode || '—', status: projectStatusText(project.status || 'active', t) })}</p>
                          )}
                        </div>
                        {assignedTo ? (
                          <span className="inline-flex h-9 shrink-0 items-center rounded-lg border border-slate-200 bg-white px-4 text-xs font-extrabold text-slate-400">
                            {t('ce.taken')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={engineerBusy}
                            onClick={() => setSelectedProject(project)}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-xs font-extrabold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
                          >
                            {t('ce.assign')}
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-4">
                <p className="text-sm font-extrabold text-slate-950">{t('ui.contractor.assignProjectConfirm', { name: engineerName })}</p>
                <div className="mt-3 space-y-2">
                  <p className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                    <span className="text-slate-500">{t('se.project')}</span>
                    <span className="truncate font-extrabold text-slate-950">{td(selectedProject.title)}</span>
                  </p>
                  <p className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                    <span className="text-slate-500">{t('role.engineer')}</span>
                    <span className="truncate font-extrabold text-slate-950">{engineerName}</span>
                  </p>
                </div>
              </div>
              {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-bold text-rose-700">{error}</p>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedProject(null)}
                  disabled={busy}
                  className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-200 bg-white px-5 text-sm font-extrabold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('ce.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => onAssign(selectedProject)}
                  disabled={busy}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand-600 px-6 text-sm font-extrabold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" /> {t('ce.confirmAssignment')}
                </button>
              </div>
            </>
          )}
        </div>
      </motion.aside>
    </div>
  )
}

export function UnassignProjectDrawer({ engineer, onClose, onUnassign, busy, successProject, error }) {
  const { t, td } = useLanguage()
  const engineerName = td(engineer?.name) || t('ce.thisEngineer')
  const assignedProjects = engineer?.assigned_projects || []
  // With a single assigned project there is nothing to choose, so the box
  // opens straight on the confirmation. With several, the list comes first,
  // exactly as before.
  const onlyProject = assignedProjects.length === 1 ? assignedProjects[0] : null
  const [pendingProject, setPendingProject] = useState(onlyProject)

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    // A small centred confirmation box (it used to be a panel on the right).
    <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <motion.aside
        role="dialog"
        aria-modal="true"
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: 0.16 }}
        className="relative flex max-h-[85vh] w-full max-w-sm flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-wide text-slate-400">{t('ce.unassignEngineer')}</p>
            <h3 className="truncate font-display text-base font-extrabold text-slate-950">{engineerName}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ce.closeUnassignPanel')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {successProject ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center">
              <span className="grid h-14 w-14 place-items-center rounded-full bg-white text-emerald-600">
                <CheckCircle2 className="h-8 w-8" />
              </span>
              <h3 className="mt-4 font-display text-xl font-extrabold text-slate-950">{t('ce.engineerUnassigned')}</h3>
              <p className="mt-2 text-sm font-medium leading-relaxed text-slate-500">
                {t('ui.contractor.unassignedFrom', { name: engineerName, project: td(successProject.title) })}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-6 inline-flex h-10 items-center justify-center rounded-lg bg-brand-600 px-7 text-sm font-extrabold text-white transition hover:bg-brand-700"
              >
                {t('ce.done')}
              </button>
            </div>
          ) : !pendingProject ? (
            <>
              <p className="text-xs font-bold text-slate-600">{t('ui.contractor.chooseProjectToRemove', { name: engineerName })}</p>
              {assignedProjects.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-sm font-semibold text-slate-400">
                  {t('ce.noAssignedProjects')}
                </p>
              ) : (
                <div className="space-y-2">
                  {assignedProjects.map((project) => (
                    <div key={project.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 transition hover:border-rose-200 hover:bg-white">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-extrabold text-slate-950">{td(project.title)}</p>
                        <p className="text-xs font-medium text-slate-500">{t('ce.assignedProject')}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPendingProject(project)}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-4 text-xs font-extrabold text-rose-600 transition hover:bg-rose-50"
                      >
                        <X className="h-3.5 w-3.5" /> {t('ce.unassign')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-4">
                <p className="text-sm font-extrabold text-slate-950">{t('ui.contractor.unassignFromProjectConfirm', { name: engineerName })}</p>
                <div className="mt-3 space-y-2">
                  <p className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                    <span className="text-slate-500">{t('se.project')}</span>
                    <span className="truncate font-extrabold text-slate-950">{td(pendingProject.title)}</span>
                  </p>
                  <p className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                    <span className="text-slate-500">{t('role.engineer')}</span>
                    <span className="truncate font-extrabold text-slate-950">{engineerName}</span>
                  </p>
                </div>
              </div>
              {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-bold text-rose-700">{error}</p>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => (onlyProject ? onClose() : setPendingProject(null))}
                  disabled={busy}
                  className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-200 bg-white px-5 text-sm font-extrabold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('ce.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => onUnassign(pendingProject)}
                  disabled={busy}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-rose-600 px-6 text-sm font-extrabold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <X className="h-4 w-4" /> {t('ce.confirmUnassign')}
                </button>
              </div>
            </>
          )}
        </div>
      </motion.aside>
    </div>
  )
}

export function ContractorEngineerProfileDrawer({ engineer, onClose, onSendRequest, teamStatus, requestSent }) {
  const { t, td } = useLanguage()
  const data = engineer || {}
  const showSendRequest = Boolean(onSendRequest) && !teamStatus && !requestSent

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-dialog grid place-items-center p-3 sm:p-6">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm"
        onClick={onClose}
      />
      {/* The application's one details window, with the dashboard dimmed
          around it. */}
      <motion.aside
        role="dialog"
        aria-modal="true"
        aria-label={td(data.name) || t('ce.engineerFallback')}
        data-detail-dialog=""
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 16 }}
        transition={{ duration: 0.2 }}
        className={`detail-dialog relative flex ${DETAIL_DIALOG_SIZE} flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl`}
      >
        {/* Header: small label and title. */}
        <div className="shrink-0 border-b border-slate-100">
        <div className="flex w-full items-start justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{t('ps.eng.title')}</p>
            <h3 className="truncate font-display text-base font-extrabold text-slate-950">{td(data.name) || t('ce.engineerFallback')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ce.closeProfile')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        </div>

        {/* Body: grey and scrolling, its sections white cards. */}
        <div data-detail-dialog-body="" className="dash-scroll min-h-0 flex-1 overflow-y-auto bg-slate-50/50">
        <div className="w-full space-y-3 p-3 sm:p-5">
          <div className="flex items-center gap-5 rounded-xl border border-oc-line bg-white p-3 sm:p-4">
            <SmartImage src={userAvatarSrc(data, 'ENGINEER')} alt={data.name} className="h-24 w-24 shrink-0 rounded-full object-cover ring-1 ring-slate-200" />
            <div className="min-w-0">
              <h3 className="truncate font-display text-2xl font-extrabold text-slate-950">{td(data.name)}</h3>
              {teamStatus === 'active' && (
                <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 ring-1 ring-emerald-100">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {t('ce.activeTeamMember')}
                </span>
              )}
              {teamStatus === 'pending' && (
                <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-extrabold text-brand-700 ring-1 ring-brand-100">
                  <span className="h-1.5 w-1.5 rounded-full bg-brand-500" /> {t('ce.joinRequestPending')}
                </span>
              )}
              <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <MapPin className="h-3.5 w-3.5 text-brand-700" /> {td(data.address || '')} · {data.pincode || ''}
              </p>
              {data.specialization && <p className="mt-0.5 text-xs font-bold text-brand-700">{optionLabel(t, ENGINEER_CATEGORY_LABEL_KEYS, data.specialization)}</p>}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 max-[374px]:gap-1.5 text-center">
            <div className="rounded-xl border border-slate-200 bg-white px-2 py-4 max-[374px]:px-0.5">
              <p className="text-base font-extrabold text-slate-900">{Number(data.experience_years) > 0 ? t('ui.contractor.yearsShort', { years: data.experience_years }) : experienceText(data.experience_years, t)}</p>
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 max-[374px]:text-[8.5px] max-[374px]:tracking-normal">{t('ce.experience')}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2 py-4 max-[374px]:px-0.5">
              <p className="text-base font-extrabold text-slate-900">{td(data.qualification) || '—'}</p>
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 max-[374px]:text-[8.5px] max-[374px]:tracking-normal">{t('ps.eng.qualification')}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2 py-4 max-[374px]:px-0.5">
              <p className="text-base font-extrabold text-slate-900">{data.project_count || 0}</p>
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400 max-[374px]:text-[8.5px] max-[374px]:tracking-normal">{t('ui.projects')}</p>
            </div>
          </div>
          {(data.email || data.phone) && (
            <div className="grid gap-3 md:grid-cols-2">
              {data.email && (
                <p className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
                  <Mail className="h-4 w-4 shrink-0 text-brand-700" />
                  <span className="shrink-0 text-slate-500">{t('ps.email')}</span>
                  <span className="ml-auto min-w-0 truncate font-bold text-slate-800">{data.email}</span>
                </p>
              )}
              {data.phone && (
                <p className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
                  <Phone className="h-4 w-4 shrink-0 text-brand-700" />
                  <span className="shrink-0 text-slate-500">{t('ps.phoneShort')}</span>
                  <span className="ml-auto min-w-0 truncate font-bold text-slate-800">{data.phone}</span>
                </p>
              )}
            </div>
          )}
          {data.about && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm font-medium leading-relaxed text-slate-600">{td(data.about)}</p>}
          <div className="flex justify-end gap-2 [&>*]:max-w-[14rem]">
            <button type="button" onClick={onClose} className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-extrabold text-slate-600 transition hover:bg-slate-50">
              {t('ce.close')}
            </button>
            {showSendRequest && (
              <button type="button" onClick={() => onSendRequest(data)} className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-brand-600 text-sm font-extrabold text-white transition hover:bg-brand-700">
                <UserRound className="h-4 w-4" /> {t('ce.sendRequest')}
              </button>
            )}
            {requestSent && (
              <span className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-ocbrand-50 text-sm font-extrabold text-ocbrand-700 ring-1 ring-ocbrand-100">
                {t('ce.requestSent')}
              </span>
            )}
          </div>
        </div>
        </div>
      </motion.aside>
    </div>
  )
}
