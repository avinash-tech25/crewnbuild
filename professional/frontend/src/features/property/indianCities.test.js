import { describe, expect, it } from 'vitest'
import { MAJOR_CITIES, canonicalCity, cityChoices, profileCity, sameCity } from './indianCities.js'

describe('Indian city names', () => {
  it('reads the usual other spellings as one city', () => {
    expect(canonicalCity('Bangalore')).toBe('Bengaluru')
    expect(canonicalCity(' vizag ')).toBe('Visakhapatnam')
    expect(canonicalCity('Vishakhapatnam')).toBe('Visakhapatnam')
    expect(canonicalCity('BOMBAY')).toBe('Mumbai')
    expect(canonicalCity('Gurgaon')).toBe('Gurugram')
    expect(canonicalCity('new  delhi')).toBe('Delhi')
    expect(canonicalCity('Tirupati')).toBe('Tirupati') // not listed: its own name
    expect(canonicalCity('')).toBe('')
    expect(sameCity('Bangalore', 'bengaluru')).toBe(true)
    expect(sameCity('Vizag', 'Hyderabad')).toBe(false)
    // India Post district and division names a listing's City may hold.
    for (const name of ['K.V.Rangareddy', 'K. V. Rangareddy', 'Rangareddy', 'Medchal', 'Hyderabad City']) {
      expect(canonicalCity(name)).toBe('Hyderabad')
    }
    expect(profileCity({ location: 'Gachibowli, K.V.Rangareddy, Telangana' })).toBe('Hyderabad')
    const areas = {
      'Bengaluru Urban': 'Bengaluru', 'Bangalore Rural': 'Bengaluru', 'Mumbai Suburban': 'Mumbai',
      'South West Delhi': 'Delhi', Shahdara: 'Delhi', 'Chennai City South': 'Chennai', Tambaram: 'Chennai',
      'Pune City East': 'Pune', 'Kolkata North': 'Kolkata', Ahmadabad: 'Ahmedabad', Gurgaon: 'Gurugram',
      Vizag: 'Visakhapatnam', NTR: 'Vijayawada', 'Vijayawada (Urban)': 'Vijayawada', Hanamkonda: 'Warangal',
    }
    for (const [name, city] of Object.entries(areas)) expect(canonicalCity(name)).toBe(city)
    for (const name of ['Thane', 'Navi Mumbai', 'Howrah', 'Krishna']) expect(canonicalCity(name)).toBe(name)
  })

  it('lists about forty major cities, A to Z, with no duplicates', () => {
    expect(MAJOR_CITIES.length).toBeGreaterThanOrEqual(40)
    for (const city of ['Hyderabad', 'Bengaluru', 'Mumbai', 'Delhi', 'Chennai', 'Pune', 'Kolkata', 'Ahmedabad',
      'Visakhapatnam', 'Vijayawada', 'Warangal', 'Karimnagar', 'Jaipur', 'Lucknow', 'Surat', 'Kochi']) {
      expect(MAJOR_CITIES).toContain(city)
    }
    const choices = cityChoices()
    expect(choices).toEqual([...choices].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })))
    expect(new Set(choices).size).toBe(choices.length)
  })

  it('adds listing cities under one name each, and puts the account city first', () => {
    const choices = cityChoices(['Bangalore', 'bengaluru', 'Tirupati', 'Vizag', ' tirupati '], 'Hyderabad')
    expect(choices[0]).toBe('Hyderabad')
    expect(choices.filter((city) => city === 'Hyderabad')).toHaveLength(1)
    expect(choices.filter((city) => /beng|bang/i.test(city))).toEqual(['Bengaluru'])
    expect(choices.filter((city) => /vizag|visakha/i.test(city))).toEqual(['Visakhapatnam'])
    expect(choices.filter((city) => /tirupati/i.test(city))).toEqual(['Tirupati'])
    expect(cityChoices([], 'Bangalore')[0]).toBe('Bengaluru')
  })

  it("finds the account's city in its saved location or address", () => {
    expect(profileCity({ location: 'Madhapur, Hyderabad, Telangana' })).toBe('Hyderabad')
    expect(profileCity({ location: 'Bangalore' })).toBe('Bengaluru')
    expect(profileCity({ address: '4-56, Lake Road, Vizag' })).toBe('Visakhapatnam')
    expect(profileCity({ location: 'Tirupati, Andhra Pradesh' }, ['Tirupati'])).toBe('Tirupati')
    expect(profileCity({ location: 'Somewhere Else' })).toBe('')
    expect(profileCity(null)).toBe('')
  })
})
