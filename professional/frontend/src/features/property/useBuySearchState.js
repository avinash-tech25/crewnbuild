import { useCallback, useMemo } from 'react'
import useSearchParamsLatest from '../../shared/hooks/useSearchParamsLatest.js'

/**
 * The Buy search, kept in the address so Back / Forward, a refresh and a bookmark all
 * return to the same search:
 *
 *   ?tab=buy&searched=1&city=Hyderabad&loc=Madhapur%7C500081&loc=Kondapur&bhk=2&bhk=4%2B
 *     &min=3000000&max=9000000&type=APARTMENT&furnishing=...&facing=...&sort=price_asc&page=2
 *
 * Only place names, pincodes and fixed choices go in it: never a name, a phone number or
 * an id of a person. Values outside the fixed choices are read as "not chosen".
 *
 * A locality is `{ name, pincode }`; in the address and to the API it reads
 * "Madhapur|500081" (or just "Madhapur" when it came without a pincode).
 */
export const MAX_LOCALITIES = 3
export const BHK_CHOICES = ['1', '2', '3', '4', '4+']
export const SORTS = ['newest', 'price_asc', 'price_desc']
export const PROPERTY_TYPES = ['HOUSE', 'INDEPENDENT_HOUSE', 'VILLA', 'APARTMENT', 'PLOT', 'COMMERCIAL']
export const FURNISHING_TYPES = ['UNFURNISHED', 'SEMI_FURNISHED', 'FULLY_FURNISHED']
export const FACING_TYPES = ['EAST', 'WEST', 'NORTH', 'SOUTH', 'NORTH_EAST', 'NORTH_WEST', 'SOUTH_EAST', 'SOUTH_WEST']

// The filter words Reset clears; every other word on the address (tab, ...) is kept.
const FILTER_WORDS = ['bhk', 'min', 'max', 'type', 'furnishing', 'facing']

const oneOf = (value, allowed) => (allowed.includes(value) ? value : '')

/** "Madhapur|500081" -> { name: 'Madhapur', pincode: '500081' }; no pincode -> pincode ''. */
export function parseLocality(raw) {
  const text = String(raw || '')
  const bar = text.lastIndexOf('|')
  const code = bar >= 0 ? text.slice(bar + 1).trim() : ''
  const named = bar >= 0 && /^\d{6}$/.test(code)
  const name = (named ? text.slice(0, bar) : text).replace(/\s+/g, ' ').trim().slice(0, 80)
  return name ? { name, pincode: named ? code : '' } : null
}

export const localityText = (locality) => (locality.pincode ? `${locality.name}|${locality.pincode}` : locality.name)
export const sameLocality = (first, second) =>
  first.name.toLowerCase() === second.name.toLowerCase() && (first.pincode || '') === (second.pincode || '')
const amount = (value) => (/^\d{1,12}$/.test(value || '') ? value : '')

export function readBuySearch(params) {
  const localities = []
  for (const raw of params.getAll('loc')) {
    const locality = parseLocality(raw)
    if (locality && !localities.some((item) => sameLocality(item, locality))) localities.push(locality)
  }
  const page = Number.parseInt(params.get('page') || '1', 10)
  return {
    searched: params.get('searched') === '1',
    city: (params.get('city') || '').trim().slice(0, 120),
    localities: localities.slice(0, MAX_LOCALITIES),
    bhk: BHK_CHOICES.filter((choice) => params.getAll('bhk').includes(choice)),
    minPrice: amount(params.get('min')),
    maxPrice: amount(params.get('max')),
    propertyType: oneOf(params.get('type'), PROPERTY_TYPES),
    furnishing: oneOf(params.get('furnishing'), FURNISHING_TYPES),
    facing: oneOf(params.get('facing'), FACING_TYPES),
    sort: oneOf(params.get('sort'), SORTS) || 'newest',
    page: Number.isFinite(page) && page > 1 ? page : 1,
  }
}

/** The API's query for a search read from the address. */
export function toApiFilters(search) {
  return {
    city: search.city,
    localities: search.localities.map(localityText),
    bhk: search.bhk,
    min_price: search.minPrice,
    max_price: search.maxPrice,
    property_type: search.propertyType,
    furnishing: search.furnishing,
    facing: search.facing,
    sort: search.sort === 'newest' ? '' : search.sort,
    page: search.page > 1 ? search.page : '',
  }
}

const ADDRESS_WORDS = {
  city: 'city', localities: 'loc', bhk: 'bhk', minPrice: 'min', maxPrice: 'max', propertyType: 'type',
  furnishing: 'furnishing', facing: 'facing', sort: 'sort', page: 'page', searched: 'searched',
}

function write(params, changes) {
  for (const [key, value] of Object.entries(changes)) {
    const word = ADDRESS_WORDS[key]
    if (!word) continue
    params.delete(word)
    const list = Array.isArray(value) ? value : [value]
    for (const item of list) {
      if (item === undefined || item === null || item === '' || item === false) continue
      if (word === 'sort' && item === 'newest') continue
      if (word === 'page' && Number(item) <= 1) continue
      if (word === 'loc' && typeof item === 'object') { params.append(word, localityText(item)); continue }
      params.append(word, item === true ? '1' : String(item))
    }
  }
}

export default function useBuySearchState() {
  const [params, setParams] = useSearchParamsLatest()
  const search = useMemo(() => readBuySearch(params), [params])

  /** Change some values (a new history entry, so Back undoes it). A filter or place
      change goes back to page 1 unless a page is given. */
  const update = useCallback((changes) => {
    setParams((current) => {
      const next = new URLSearchParams(current)
      const resetsPage = !('page' in changes)
      write(next, resetsPage ? { ...changes, page: 1 } : changes)
      return next
    })
  }, [setParams])

  /** Run a search for this city and these localities (the filters are kept). */
  const runSearch = useCallback((city, localities) => update({ searched: true, city, localities }), [update])

  /** Clear the filters, keeping the city, the localities and the sort. */
  const resetFilters = useCallback(() => {
    setParams((current) => {
      const next = new URLSearchParams(current)
      for (const word of [...FILTER_WORDS, 'page']) next.delete(word)
      return next
    })
  }, [setParams])

  return { search, update, runSearch, resetFilters }
}
