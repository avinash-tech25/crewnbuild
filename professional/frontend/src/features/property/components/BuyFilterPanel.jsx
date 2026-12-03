/**
 * The Buy filters, beside the results on a wide screen and above them on a phone:
 * BHK (1, 2, 3, 4, 4+), a price range, property type, furnishing and facing, and Reset.
 * Only fields every listing already has are offered (there is no parking or
 * construction-status field on a listing, so there is no such filter).
 *
 * A choice applies at once (it is written to the address); a price applies when the
 * field is left or Enter is pressed, so typing a number does not search every digit.
 */
import { useEffect, useState } from 'react'
import { RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { codeLabel, facingLabel } from './PropertyCard.jsx'
import { BHK_CHOICES, FACING_TYPES, FURNISHING_TYPES, PROPERTY_TYPES } from '../useBuySearchState.js'

const FIELD = 'w-full rounded-xl border border-oc-line bg-white px-3 text-oc-ink outline-none transition focus:border-ocbrand-400 focus:ring-2 focus:ring-ocbrand-100'
const digitsOnly = (value) => String(value || '').replace(/\D/g, '').slice(0, 12)

// `compact`: the Buy & Sell dashboards' layout (House Owner and Builder) -- the same filters in less room (shorter fields and
// BHK buttons, tighter spacing). Without it the panel is unchanged.
const SIZES = {
  regular: { panel: 'p-4', head: 'mb-3', groups: 'space-y-3', group: 'pt-3', legend: 'mb-2', field: `h-10 text-sm ${FIELD}`, bhk: 'h-8 px-3', label: 'mb-1' },
  compact: { panel: 'p-3', head: 'mb-2', groups: 'space-y-2', group: 'pt-2', legend: 'mb-1', field: `h-8 text-xs ${FIELD}`, bhk: 'h-7 px-2.5', label: 'mb-0.5' },
}

function Group({ title, size, children }) {
  return (
    <fieldset className={`min-w-0 border-t border-oc-line ${size.group} first:border-t-0 first:pt-0`}>
      <legend className={`${size.legend} text-[11px] font-extrabold uppercase tracking-wide text-oc-muted`}>{title}</legend>
      {children}
    </fieldset>
  )
}

export default function BuyFilterPanel({ search, onChange, onReset, compact = false }) {
  const { t, td } = useLanguage()
  const size = compact ? SIZES.compact : SIZES.regular
  const SELECT = size.field
  const [minPrice, setMinPrice] = useState(search.minPrice)
  const [maxPrice, setMaxPrice] = useState(search.maxPrice)
  useEffect(() => setMinPrice(search.minPrice), [search.minPrice])
  useEffect(() => setMaxPrice(search.maxPrice), [search.maxPrice])

  const toggleBhk = (choice) => {
    const chosen = search.bhk.includes(choice) ? search.bhk.filter((item) => item !== choice) : [...search.bhk, choice]
    onChange({ bhk: BHK_CHOICES.filter((item) => chosen.includes(item)) })
  }
  const reversed = Boolean(minPrice && maxPrice && Number(minPrice) > Number(maxPrice))
  // A reversed range is not sent: the message under the fields says why.
  const applyPrices = () => {
    if (reversed) return
    if (minPrice !== search.minPrice || maxPrice !== search.maxPrice) onChange({ minPrice, maxPrice })
  }
  const priceKey = (event) => { if (event.key === 'Enter') { event.preventDefault(); applyPrices() } }
  const anyFilter = search.bhk.length || search.minPrice || search.maxPrice || search.propertyType || search.furnishing || search.facing

  return (
    <aside aria-label={t('property.buy.filters')} className={`rounded-2xl border border-oc-line bg-white ${size.panel} shadow-ocsoft`} data-testid="buy-filters">
      <div className={`${size.head} flex items-center justify-between gap-2`}>
        <h3 className="inline-flex items-center gap-2 text-sm font-extrabold text-oc-ink">
          <SlidersHorizontal className="h-4 w-4 text-oc-green" aria-hidden="true" />
          {t('property.buy.filters')}
        </h3>
        <button
          type="button"
          onClick={onReset}
          disabled={!anyFilter}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-extrabold text-oc-ink transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {t('property.buy.reset')}
        </button>
      </div>

      <div className={size.groups}>
        <Group size={size} title={t('property.buy.bhk')}>
          <div className="flex flex-wrap gap-1.5">
            {BHK_CHOICES.map((choice) => {
              const on = search.bhk.includes(choice)
              return (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleBhk(choice)}
                  className={`${size.bhk} rounded-full border text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green ${
                    on ? 'border-oc-green bg-oc-green text-white' : 'border-oc-line bg-white text-oc-ink hover:bg-oc-sunken'
                  }`}
                >
                  {choice === '4+' ? t('property.buy.bhkMore') : t('ui.owner.bhk', { count: choice })}
                </button>
              )
            })}
          </div>
        </Group>

        <Group size={size} title={t('property.buy.priceRange')}>
          <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0">
              <span className={`${size.label} block text-xs text-oc-muted`}>{t('property.buy.minPrice')}</span>
              <input
                inputMode="numeric"
                value={minPrice}
                onChange={(event) => setMinPrice(digitsOnly(event.target.value))}
                onBlur={applyPrices}
                onKeyDown={priceKey}
                placeholder="0"
                className={SELECT}
              />
            </label>
            <label className="min-w-0">
              <span className={`${size.label} block text-xs text-oc-muted`}>{t('property.buy.maxPrice')}</span>
              <input
                inputMode="numeric"
                value={maxPrice}
                onChange={(event) => setMaxPrice(digitsOnly(event.target.value))}
                onBlur={applyPrices}
                onKeyDown={priceKey}
                placeholder={t('property.buy.any')}
                className={SELECT}
              />
            </label>
          </div>
          {reversed && <p role="alert" className="mt-1 text-[11px] font-bold text-warm">{t('property.buy.priceReversed')}</p>}
        </Group>

        <Group size={size} title={t('property.type')}>
          <select value={search.propertyType} onChange={(event) => onChange({ propertyType: event.target.value })} className={SELECT} aria-label={t('property.type')}>
            <option value="">{t('property.filter.allTypes')}</option>
            {PROPERTY_TYPES.map((type) => <option key={type} value={type}>{codeLabel(t, 'property.type', type, td)}</option>)}
          </select>
        </Group>

        <Group size={size} title={t('property.furnishing')}>
          <select value={search.furnishing} onChange={(event) => onChange({ furnishing: event.target.value })} className={SELECT} aria-label={t('property.furnishing')}>
            <option value="">{t('property.buy.any')}</option>
            {FURNISHING_TYPES.map((type) => <option key={type} value={type}>{codeLabel(t, 'property.furnishing', type, td)}</option>)}
          </select>
        </Group>

        <Group size={size} title={t('property.facing')}>
          <select value={search.facing} onChange={(event) => onChange({ facing: event.target.value })} className={SELECT} aria-label={t('property.facing')}>
            <option value="">{t('property.buy.any')}</option>
            {FACING_TYPES.map((type) => <option key={type} value={type}>{facingLabel(t, type, td)}</option>)}
          </select>
        </Group>
      </div>
    </aside>
  )
}
