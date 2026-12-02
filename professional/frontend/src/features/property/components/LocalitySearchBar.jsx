/**
 * The Buy search bar: a city, up to three localities as removable chips, and Search.
 *
 * The locality box is a WAI-ARIA combobox. While the buyer types (two characters or
 * more, after a short pause) it asks /property-listings/localities for matching places
 * from the listings for sale, and lists them below the box: Arrow keys move, Enter or a
 * click adds the place as a chip, Escape closes the list, Backspace on an empty box
 * removes the last chip. Only the newest answer is shown, so a slow older one never
 * replaces it. At three chips the box is closed to more and says so.
 *
 * What is typed here stays a draft until Search: the address (and so the results)
 * changes only then.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Loader2, MapPin, Search, X } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { suggestPropertyLocalities } from '../propertyApi.js'
import { MAX_LOCALITIES } from '../useBuySearchState.js'

const FIELD = 'h-11 w-full rounded-xl border border-oc-line bg-white text-sm text-oc-ink outline-none transition placeholder:text-oc-faint focus:border-ocbrand-400 focus:ring-2 focus:ring-ocbrand-100 disabled:cursor-not-allowed disabled:bg-oc-sunken'
const SUGGEST_DELAY_MS = 250
const MIN_TYPED = 2

export default function LocalitySearchBar({ cities = [], city: savedCity = '', localities: savedLocalities = [], onSearch }) {
  const { t, td } = useLanguage()
  const listId = useId()
  const inputRef = useRef(null)
  const [city, setCity] = useState(savedCity)
  const [chips, setChips] = useState(savedLocalities)
  const [text, setText] = useState('')
  const [suggestions, setSuggestions] = useState([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [loading, setLoading] = useState(false)
  const requestRef = useRef(0)

  // Back / Forward changes the saved search: the draft follows it.
  const savedKey = `${savedCity}|${savedLocalities.join('|')}`
  useEffect(() => {
    setCity(savedCity)
    setChips(savedLocalities)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey])

  const full = chips.length >= MAX_LOCALITIES
  const typed = text.trim()

  useEffect(() => {
    if (full || typed.length < MIN_TYPED) {
      requestRef.current += 1
      setSuggestions([])
      setLoading(false)
      return undefined
    }
    const requestId = ++requestRef.current
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        const found = await suggestPropertyLocalities(typed, city)
        if (requestId !== requestRef.current) return
        const chosen = new Set(chips.map((chip) => chip.toLowerCase()))
        setSuggestions((Array.isArray(found) ? found : []).filter((item) => !chosen.has(String(item.locality).toLowerCase())))
        setActive(-1)
      } catch {
        if (requestId === requestRef.current) setSuggestions([])
      } finally {
        if (requestId === requestRef.current) setLoading(false)
      }
    }, SUGGEST_DELAY_MS)
    return () => clearTimeout(timer)
  }, [typed, city, chips, full])

  const showList = open && !full && typed.length >= MIN_TYPED

  const addChip = (suggestion) => {
    const locality = String(suggestion.locality || '').trim()
    if (!locality || full) return
    if (!chips.some((chip) => chip.toLowerCase() === locality.toLowerCase())) setChips([...chips, locality])
    // A place picked with no city chosen yet brings its city along.
    if (!city && suggestion.city) setCity(suggestion.city)
    setText('')
    setSuggestions([])
    setActive(-1)
    setOpen(false)
    inputRef.current?.focus()
  }

  const removeChip = (locality) => {
    setChips(chips.filter((chip) => chip !== locality))
    inputRef.current?.focus()
  }

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown' && suggestions.length) {
      event.preventDefault()
      setOpen(true)
      setActive((current) => (current + 1) % suggestions.length)
    } else if (event.key === 'ArrowUp' && suggestions.length) {
      event.preventDefault()
      setOpen(true)
      setActive((current) => (current <= 0 ? suggestions.length - 1 : current - 1))
    } else if (event.key === 'Enter' && showList && active >= 0 && suggestions[active]) {
      event.preventDefault()
      addChip(suggestions[active])
    } else if (event.key === 'Escape' && showList) {
      // Only the list closes; the key does not reach a dialog behind it.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setActive(-1)
    } else if (event.key === 'Backspace' && !text && chips.length) {
      setChips(chips.slice(0, -1))
    }
  }

  const submit = (event) => {
    event.preventDefault()
    setOpen(false)
    onSearch(city, chips)
  }

  const cityChoices = city && !cities.some((item) => item.toLowerCase() === city.toLowerCase()) ? [city, ...cities] : cities
  const optionId = (index) => `${listId}-option-${index}`

  return (
    <form
      onSubmit={submit}
      role="search"
      aria-label={t('property.buy.searchLabel')}
      className="rounded-2xl border border-oc-line bg-white p-3 shadow-ocsoft sm:p-4"
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-start">
        <label className="relative block md:w-56 md:shrink-0">
          <span className="sr-only">{t('property.buy.city')}</span>
          <MapPin className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-oc-green" aria-hidden="true" />
          <select
            value={city}
            onChange={(event) => setCity(event.target.value)}
            className={`${FIELD} appearance-none ps-9 pe-9 font-semibold`}
            data-testid="buy-city"
          >
            <option value="">{t('property.buy.allCities')}</option>
            {cityChoices.map((item) => <option key={item} value={item}>{td(item)}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        </label>

        <div className="relative min-w-0 flex-1">
          <div className={`flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border border-oc-line bg-white px-2 py-1 transition focus-within:border-ocbrand-400 focus-within:ring-2 focus-within:ring-ocbrand-100 ${full ? 'bg-oc-sunken' : ''}`}>
            <Search className="ms-1 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <ul className="contents" aria-label={t('property.buy.chosenLocalities')}>
              {chips.map((chip) => (
                <li key={chip} className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 py-0.5 ps-2.5 pe-1 text-xs font-bold text-emerald-800">
                  <span className="truncate" title={chip}>{td(chip)}</span>
                  <button
                    type="button"
                    onClick={() => removeChip(chip)}
                    aria-label={t('property.buy.removeLocality', { name: chip })}
                    className="grid h-5 w-5 place-items-center rounded-full text-emerald-800 transition hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showList}
              aria-controls={listId}
              aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
              aria-label={t('property.buy.searchPh')}
              aria-describedby={`${listId}-hint`}
              value={text}
              disabled={full}
              maxLength={60}
              onChange={(event) => { setText(event.target.value); setOpen(true) }}
              onFocus={() => setOpen(true)}
              onBlur={() => setTimeout(() => setOpen(false), 120)}
              onKeyDown={onKeyDown}
              placeholder={full ? t('property.buy.maxReached') : t('property.buy.searchPh')}
              className="h-9 min-w-[8rem] flex-1 border-0 bg-transparent px-1 text-sm text-oc-ink outline-none placeholder:text-oc-faint disabled:cursor-not-allowed"
            />
            {loading && <Loader2 className="me-1 h-4 w-4 shrink-0 animate-spin text-oc-muted motion-reduce:animate-none" aria-hidden="true" />}
          </div>

          {showList && (
            <ul
              id={listId}
              role="listbox"
              aria-label={t('property.buy.suggestions')}
              className="absolute inset-x-0 top-full z-dropdown mt-1 max-h-72 overflow-y-auto rounded-xl border border-oc-line bg-white p-1 shadow-xl"
            >
              {suggestions.length === 0 ? (
                <li role="presentation" className="px-3 py-2.5 text-xs text-oc-muted">
                  {loading ? t('property.buy.searching') : t('property.buy.noSuggestions')}
                </li>
              ) : suggestions.map((suggestion, index) => (
                <li
                  key={`${suggestion.locality}|${suggestion.city || ''}`}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  // Chosen on mouse down, before the box loses focus and closes the list.
                  onMouseDown={(event) => { event.preventDefault(); addChip(suggestion) }}
                  onMouseEnter={() => setActive(index)}
                  className={`flex cursor-pointer items-start gap-2 rounded-lg px-3 py-2 text-sm ${index === active ? 'bg-oc-mint text-oc-deep' : 'text-oc-ink'}`}
                >
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-oc-green" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block truncate font-bold">{td(suggestion.locality)}</span>
                    <span className="block truncate text-xs text-oc-muted">{td(suggestion.label)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <button
          type="submit"
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-oc-green px-6 text-sm font-bold text-white shadow-[0_11px_25px_rgba(18,107,69,.18)] transition hover:bg-oc-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green focus-visible:ring-offset-2"
        >
          <Search className="h-4 w-4" aria-hidden="true" />
          {t('property.buy.search')}
        </button>
      </div>
      <p id={`${listId}-hint`} className="mt-2 text-[11px] text-oc-muted" aria-live="polite">
        {full ? t('property.buy.maxReached') : t('property.buy.searchHint', { count: MAX_LOCALITIES })}
      </p>
    </form>
  )
}
