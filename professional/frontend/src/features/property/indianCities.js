/**
 * The Buy tab's city list: major Indian cities, each under one name, with the other
 * spellings people (and older India Post data) use for it.
 *
 * `canonicalCity('Bangalore')` is 'Bengaluru'; a city not listed here keeps its own
 * name, and India Post's district names for a city ('K.V.Rangareddy') read as that city.
 * The backend search treats the same names as one city (app/modules/property/city_names.py);
 * keep the two alias and area-name tables the same.
 */
export const MAJOR_CITIES = [
  'Agra', 'Ahmedabad', 'Amritsar', 'Bengaluru', 'Bhopal', 'Bhubaneswar', 'Chandigarh', 'Chennai',
  'Chhatrapati Sambhajinagar', 'Coimbatore', 'Dehradun', 'Delhi', 'Faridabad', 'Ghaziabad', 'Gurugram',
  'Guwahati', 'Hyderabad', 'Indore', 'Jaipur', 'Jodhpur', 'Kanpur', 'Karimnagar', 'Kochi', 'Kolkata',
  'Kozhikode', 'Lucknow', 'Ludhiana', 'Madurai', 'Mangaluru', 'Mumbai', 'Mysuru', 'Nagpur', 'Nashik',
  'Navi Mumbai', 'Noida', 'Patna', 'Prayagraj', 'Pune', 'Raipur', 'Rajkot', 'Ranchi', 'Surat', 'Thane',
  'Thiruvananthapuram', 'Tiruchirappalli', 'Vadodara', 'Varanasi', 'Vijayawada', 'Visakhapatnam', 'Warangal',
]

/** Other spellings of a city, by its one name. */
export const CITY_ALIASES = {
  Bengaluru: ['Bangalore', 'Bengalooru'],
  Mumbai: ['Bombay'],
  Chennai: ['Madras'],
  Kolkata: ['Calcutta'],
  Delhi: ['New Delhi'],
  Visakhapatnam: ['Vizag', 'Vishakhapatnam', 'Visakapatnam', 'Vishakapatnam'],
  Gurugram: ['Gurgaon'],
  Kochi: ['Cochin'],
  Mysuru: ['Mysore'],
  Mangaluru: ['Mangalore'],
  Thiruvananthapuram: ['Trivandrum'],
  Pune: ['Poona'],
  Vadodara: ['Baroda'],
  Kozhikode: ['Calicut'],
  Tiruchirappalli: ['Trichy', 'Tiruchi'],
  Varanasi: ['Banaras', 'Benares'],
  Prayagraj: ['Allahabad'],
  'Chhatrapati Sambhajinagar': ['Aurangabad'],
  Vijayawada: ['Bezawada'],
  Bhubaneswar: ['Bhubaneshwar'],
}

/**
 * India Post district and postal-division names that a listing's City may hold (the sell
 * form fills City from the pincode's division or district) and that mean this city.
 */
export const CITY_AREA_NAMES = {
  Hyderabad: [
    'Hyderabad City', 'Cyberabad', 'K.V.Rangareddy', 'Rangareddy', 'Ranga Reddy', 'Medchal',
    'Medchal Malkajgiri', 'Medchal-Malkajgiri',
  ],
  Bengaluru: [
    'Bengaluru Urban', 'Bangalore Urban', 'Bengaluru Rural', 'Bangalore Rural', 'Bangalore East',
    'Bangalore West', 'Bangalore North', 'Bangalore South', 'Bangalore GPO',
  ],
  Mumbai: [
    'Mumbai City', 'Mumbai Suburban', 'Mumbai East', 'Mumbai West', 'Mumbai North', 'Mumbai North East',
    'Mumbai North West', 'Mumbai South', 'Mumbai Central', 'Mumbai GPO',
  ],
  Delhi: [
    'Central Delhi', 'East Delhi', 'North Delhi', 'North East Delhi', 'North West Delhi', 'South Delhi',
    'South East Delhi', 'South West Delhi', 'West Delhi', 'Shahdara', 'Delhi East', 'Delhi North',
    'Delhi South', 'Delhi South West', 'Delhi West', 'Delhi GPO', 'New Delhi Central', 'New Delhi South',
    'New Delhi West',
  ],
  Chennai: [
    'Chennai City Central', 'Chennai City North', 'Chennai City South', 'Chennai GPO', 'Tambaram',
  ],
  Pune: [
    'Pune City', 'Pune City East', 'Pune City West', 'Pune GPO',
  ],
  Kolkata: [
    'Kolkata North', 'Kolkata South', 'Kolkata Central', 'Kolkata GPO',
  ],
  Ahmedabad: [
    'Ahmadabad', 'Ahmedabad City', 'Ahmedabad GPO',
  ],
  Vijayawada: [
    'NTR', 'Vijayawada (Urban)', 'Vijayawada (Rural)',
  ],
  Warangal: [
    'Warangal Urban', 'Warangal Rural', 'Hanumakonda', 'Hanamkonda',
  ],
}

/** A city name compared loosely: case and extra spaces do not count, and a dot is a space. */
export const cityKey = (name) => String(name || '').toLowerCase().replace(/\./g, ' ').replace(/\s+/g, ' ').trim()

const CANONICAL = new Map()
for (const city of MAJOR_CITIES) CANONICAL.set(cityKey(city), city)
for (const table of [CITY_ALIASES, CITY_AREA_NAMES]) {
  for (const [city, aliases] of Object.entries(table)) {
    CANONICAL.set(cityKey(city), city)
    for (const alias of aliases) CANONICAL.set(cityKey(alias), city)
  }
}

/** The one name of a city ('Vizag' -> 'Visakhapatnam'); an unlisted city keeps its own, trimmed. */
export function canonicalCity(name) {
  const key = cityKey(name)
  if (!key) return ''
  return CANONICAL.get(key) || String(name).replace(/\s+/g, ' ').trim()
}

export const sameCity = (first, second) => Boolean(cityKey(first)) && cityKey(canonicalCity(first)) === cityKey(canonicalCity(second))

/**
 * The account's own city, when its saved location or address names one of the listed
 * cities (or a listing city): 'Madhapur, Hyderabad, Telangana' -> 'Hyderabad'.
 */
export function profileCity(account, extraCities = []) {
  const text = cityKey([account?.location, account?.address].filter(Boolean).join(', '))
  if (!text) return ''
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean)
  for (const part of parts) {
    const found = CANONICAL.get(part)
    if (found) return found
  }
  for (const city of extraCities) {
    const name = canonicalCity(city)
    if (name && parts.includes(cityKey(name))) return name
  }
  return ''
}

/**
 * The dropdown's cities: the listed cities and every listing city, one name each, A to Z,
 * with the account's own city first when known.
 */
export function cityChoices(listingCities = [], ownCity = '') {
  const byKey = new Map()
  for (const city of [...MAJOR_CITIES, ...listingCities]) {
    const name = canonicalCity(city)
    if (name && !byKey.has(cityKey(name))) byKey.set(cityKey(name), name)
  }
  const sorted = [...byKey.values()].sort((first, second) => first.localeCompare(second, 'en', { sensitivity: 'base' }))
  const own = canonicalCity(ownCity)
  if (!own) return sorted
  return [own, ...sorted.filter((city) => cityKey(city) !== cityKey(own))]
}
