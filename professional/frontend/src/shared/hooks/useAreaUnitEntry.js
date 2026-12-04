import { useState } from 'react'
import { AREA_UNITS, fromSqft, toSqft } from '../utils/areaUnits.js'

/**
 * An area field that can be typed in square feet or square yards while the
 * form keeps square feet. `value` is the form's square-feet value (as stored
 * today); `onValueChange` receives square feet, as a string like an input's
 * own value. In square feet the input behaves exactly as before.
 *
 * Switching the unit keeps the typed number and reads it in the new unit, the
 * way the estimate's Sq. Feet / Sq. Meter switch does; the hint shows what it
 * comes to in square feet.
 */
export function useAreaUnitEntry(value, onValueChange) {
  const [unit, setUnit] = useState(AREA_UNITS.SQFT)
  // The text typed in square yards, so "12." or "133.33" stays as typed.
  const [typedYards, setTypedYards] = useState('')
  const isEmpty = value === '' || value === null || value === undefined

  let shown = value
  if (unit === AREA_UNITS.SQYD) {
    if (isEmpty) shown = ''
    // What was typed, while the form still holds it; otherwise (the form was
    // reset or loaded) the form's value in square yards.
    else if (typedYards !== '' && toSqft(typedYards, AREA_UNITS.SQYD) === Number(value)) shown = typedYards
    else shown = String(fromSqft(value, AREA_UNITS.SQYD))
  }

  const onInput = (raw) => {
    if (unit === AREA_UNITS.SQFT) return onValueChange(raw)
    setTypedYards(raw)
    return onValueChange(raw === '' ? '' : String(toSqft(raw, AREA_UNITS.SQYD)))
  }

  const changeUnit = (next) => {
    if (next === unit) return
    const number = shown === null || shown === undefined ? '' : String(shown)
    setUnit(next)
    if (next === AREA_UNITS.SQYD) {
      setTypedYards(number)
      onValueChange(number === '' ? '' : String(toSqft(number, AREA_UNITS.SQYD)))
    } else {
      onValueChange(number)
    }
  }

  return { unit, shown, onInput, changeUnit }
}
