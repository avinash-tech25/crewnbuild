import { describe, expect, it } from 'vitest'
import { AREA_UNITS, formatArea, fromSqft, toSqft } from './areaUnits.js'

describe('area units', () => {
  it('reads square yards as nine square feet each, and square feet unchanged', () => {
    expect(toSqft(200, AREA_UNITS.SQYD)).toBe(1800)
    expect(toSqft('200', AREA_UNITS.SQYD)).toBe(toSqft('1800', AREA_UNITS.SQFT))
    expect(toSqft('1200', AREA_UNITS.SQFT)).toBe(1200)
    expect(toSqft('1234.5', AREA_UNITS.SQFT)).toBe(1234.5)
  })

  it('keeps float noise out of square feet', () => {
    expect(toSqft('133.33', AREA_UNITS.SQYD)).toBe(1199.97)
  })

  it('writes square feet in square yards', () => {
    expect(fromSqft(1800, AREA_UNITS.SQYD)).toBe(200)
    expect(fromSqft(1200, AREA_UNITS.SQYD)).toBe(133.33)
    expect(fromSqft(1200, AREA_UNITS.SQFT)).toBe(1200)
  })

  it('treats nothing and not-a-number as 0', () => {
    for (const value of ['', null, undefined, 'abc']) {
      expect(toSqft(value, AREA_UNITS.SQYD)).toBe(0)
      expect(fromSqft(value, AREA_UNITS.SQYD)).toBe(0)
    }
  })

  it('formats whole square feet and up to two decimals of square yards', () => {
    expect(formatArea(1800, AREA_UNITS.SQFT)).toBe('1,800')
    expect(formatArea(1199.97, AREA_UNITS.SQFT)).toBe('1,200')
    expect(formatArea(1800, AREA_UNITS.SQYD)).toBe('200')
    expect(formatArea(1200, AREA_UNITS.SQYD)).toBe('133.33')
  })
})
