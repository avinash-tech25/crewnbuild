/**
 * Square feet and square yards (gaj). Every stored area, API field and
 * calculation stays in square feet; square yards is only a way to type and
 * read an area, converted here on the way in and out. 1 sq yd = 9 sq ft.
 */
import { activeLocale } from './formatters.js'

export const AREA_UNITS = { SQFT: 'sqft', SQYD: 'sqyd' }

const SQFT_PER_SQYD = 9

// Two decimals is finer than any plot is measured, and it keeps float noise
// (133.33 × 9 = 1199.9699999999998) out of what is sent.
function round2(value) {
  return Math.round(value * 100) / 100
}

/** An area typed in `unit`, in square feet. Not a number → 0. */
export function toSqft(value, unit) {
  if (value === null || value === undefined || value === '') return 0
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 0
  return unit === AREA_UNITS.SQYD ? round2(numeric * SQFT_PER_SQYD) : numeric
}

/** An area in square feet, in `unit`. Not a number → 0. */
export function fromSqft(sqft, unit) {
  if (sqft === null || sqft === undefined || sqft === '') return 0
  const numeric = Number(sqft)
  if (!Number.isFinite(numeric)) return 0
  return unit === AREA_UNITS.SQYD ? round2(numeric / SQFT_PER_SQYD) : numeric
}

/** An area in square feet, written in `unit`: whole sq ft, up to two decimals of sq yd. */
export function formatArea(sqft, unit) {
  const value = fromSqft(sqft, unit)
  const options = unit === AREA_UNITS.SQYD ? { maximumFractionDigits: 2 } : { maximumFractionDigits: 0 }
  try {
    return value.toLocaleString(activeLocale(), options)
  } catch {
    return String(unit === AREA_UNITS.SQYD ? value : Math.round(value))
  }
}
