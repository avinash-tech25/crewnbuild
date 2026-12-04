import { useLanguage } from '../../i18n/LanguageContext.jsx'
import { AREA_UNITS, formatArea } from '../utils/areaUnits.js'

/**
 * The Sq. Ft / Sq. Yards choice placed after an area input (useAreaUnitEntry).
 * Sq. Ft is the default, so a form nobody switches behaves as it always has.
 */
export function AreaUnitSelect({ unit, onChange, className = '' }) {
  const { t } = useLanguage()
  return (
    <select
      value={unit}
      onChange={(event) => onChange(event.target.value)}
      aria-label={t('area.unitLabel')}
      data-testid="area-unit"
      className={`shrink-0 cursor-pointer bg-transparent px-2 text-xs font-bold text-oc-muted outline-none ${className}`}
    >
      <option value={AREA_UNITS.SQFT} title={t('area.squareFeet')}>{t('area.unitSqft')}</option>
      <option value={AREA_UNITS.SQYD} title={t('area.squareYards')}>{t('area.unitSqyd')}</option>
    </select>
  )
}

/** "≈ 1,800 sq ft" under an area typed in square yards; nothing in square feet. */
export function AreaUnitHint({ unit, sqft, className = '' }) {
  const { t } = useLanguage()
  if (unit !== AREA_UNITS.SQYD || !(Number(sqft) > 0)) return null
  return (
    <p aria-live="polite" data-testid="area-in-sqft" className={`mt-1 text-[11px] font-semibold text-oc-green ${className}`}>
      {t('site.estimate.areaConverted', { value: formatArea(sqft, AREA_UNITS.SQFT) })}
    </p>
  )
}

/** " (200 sq yd)" after an area already written in square feet; nothing for no area. */
export function sqydSuffix(t, sqft) {
  return Number(sqft) > 0 ? ` ${t('area.inSqyd', { value: formatArea(sqft, AREA_UNITS.SQYD) })}` : ''
}
