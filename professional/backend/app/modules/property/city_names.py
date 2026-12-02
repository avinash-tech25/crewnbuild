"""Indian city names for the Buy search: one name per city, the usual other spellings,
its state, and the India Post district names its post offices are filed under.

    city_keys("Vizag")        ["visakhapatnam", "vizag", "vishakhapatnam", ...]
    canonical_city("Bangalore")  "Bengaluru"
    canonical_city("K.V.Rangareddy")  "Hyderabad" (an India Post district name)
    city_state("Hyderabad")   "Telangana"
    city_districts("Hyderabad")  {"hyderabad", "k.v.rangareddy", "rangareddy", ...}

The web app has the same alias and area-name tables (src/features/property/indianCities.js);
keep the two the same.
"""

import re

# One name per city -> its other spellings.
CITY_ALIASES: dict[str, tuple[str, ...]] = {
    "Bengaluru": ("Bangalore", "Bengalooru"),
    "Mumbai": ("Bombay",),
    "Chennai": ("Madras",),
    "Kolkata": ("Calcutta",),
    "Delhi": ("New Delhi",),
    "Visakhapatnam": ("Vizag", "Vishakhapatnam", "Visakapatnam", "Vishakapatnam"),
    "Gurugram": ("Gurgaon",),
    "Kochi": ("Cochin",),
    "Mysuru": ("Mysore",),
    "Mangaluru": ("Mangalore",),
    "Thiruvananthapuram": ("Trivandrum",),
    "Pune": ("Poona",),
    "Vadodara": ("Baroda",),
    "Kozhikode": ("Calicut",),
    "Tiruchirappalli": ("Trichy", "Tiruchi"),
    "Varanasi": ("Banaras", "Benares"),
    "Prayagraj": ("Allahabad",),
    "Chhatrapati Sambhajinagar": ("Aurangabad",),
    "Vijayawada": ("Bezawada",),
    "Bhubaneswar": ("Bhubaneshwar",),
}

# India Post district and postal-division names that a listing's city field may hold
# (the sell form fills City from the pincode's division or district) and that mean
# this city. Read as the city everywhere: search, the city list, suggestions.
CITY_AREA_NAMES: dict[str, tuple[str, ...]] = {
    "Hyderabad": (
        "Hyderabad City", "Cyberabad", "K.V.Rangareddy", "Rangareddy", "Ranga Reddy",
        "Medchal", "Medchal Malkajgiri", "Medchal-Malkajgiri",
    ),
}  # fmt: skip

# The state of each major city (the web app's list), for India Post suggestions.
CITY_STATES: dict[str, str] = {
    "Agra": "Uttar Pradesh", "Ahmedabad": "Gujarat", "Amritsar": "Punjab", "Bengaluru": "Karnataka",
    "Bhopal": "Madhya Pradesh", "Bhubaneswar": "Odisha", "Chandigarh": "Chandigarh", "Chennai": "Tamil Nadu",
    "Chhatrapati Sambhajinagar": "Maharashtra", "Coimbatore": "Tamil Nadu", "Dehradun": "Uttarakhand",
    "Delhi": "Delhi", "Faridabad": "Haryana", "Ghaziabad": "Uttar Pradesh", "Gurugram": "Haryana",
    "Guwahati": "Assam", "Hyderabad": "Telangana", "Indore": "Madhya Pradesh", "Jaipur": "Rajasthan",
    "Jodhpur": "Rajasthan", "Kanpur": "Uttar Pradesh", "Karimnagar": "Telangana", "Kochi": "Kerala",
    "Kolkata": "West Bengal", "Kozhikode": "Kerala", "Lucknow": "Uttar Pradesh", "Ludhiana": "Punjab",
    "Madurai": "Tamil Nadu", "Mangaluru": "Karnataka", "Mumbai": "Maharashtra", "Mysuru": "Karnataka",
    "Nagpur": "Maharashtra", "Nashik": "Maharashtra", "Navi Mumbai": "Maharashtra", "Noida": "Uttar Pradesh",
    "Patna": "Bihar", "Prayagraj": "Uttar Pradesh", "Pune": "Maharashtra", "Raipur": "Chhattisgarh",
    "Rajkot": "Gujarat", "Ranchi": "Jharkhand", "Surat": "Gujarat", "Thane": "Maharashtra",
    "Thiruvananthapuram": "Kerala", "Tiruchirappalli": "Tamil Nadu", "Vadodara": "Gujarat",
    "Varanasi": "Uttar Pradesh", "Vijayawada": "Andhra Pradesh", "Visakhapatnam": "Andhra Pradesh",
    "Warangal": "Telangana",
}  # fmt: skip

# India Post districts a city's localities sit in, beyond the city's own spellings.
CITY_DISTRICTS: dict[str, tuple[str, ...]] = {
    "Bengaluru": ("Bangalore Urban", "Bengaluru Urban", "Bangalore Rural"),
    "Mumbai": ("Mumbai City", "Mumbai Suburban"),
    "Chennai": ("Kancheepuram", "Chengalpattu", "Tiruvallur"),
    "Kolkata": ("North 24 Parganas", "South 24 Parganas", "Howrah"),
    "Vijayawada": ("Krishna", "NTR"),
    "Warangal": ("Warangal Urban", "Hanumakonda", "Hanamkonda"),
    "Kochi": ("Ernakulam",),
    "Noida": ("Gautam Buddha Nagar",),
    "Navi Mumbai": ("Thane", "Raigad"),
}

SPACES = re.compile(r"\s+")


def city_key(name: str | None) -> str:
    """Compared loosely: case and extra spaces do not count, and a dot is a space
    ("K.V.Rangareddy" and "K. V. Rangareddy" are the same)."""
    return SPACES.sub(" ", (name or "").replace(".", " ")).strip().casefold()


_CANONICAL: dict[str, str] = {}
for _city in CITY_STATES:
    _CANONICAL[city_key(_city)] = _city
for _table in (CITY_ALIASES, CITY_AREA_NAMES):
    for _city, _aliases in _table.items():
        _CANONICAL[city_key(_city)] = _city
        for _alias in _aliases:
            _CANONICAL[city_key(_alias)] = _city


def city_names(city: str) -> list[str]:
    """A city's one name, its other spellings and its India Post area names."""
    return [city, *CITY_ALIASES.get(city, ()), *CITY_AREA_NAMES.get(city, ())]


def canonical_city(name: str | None) -> str:
    """The city's one name; a city not listed keeps its own (trimmed)."""
    return _CANONICAL.get(city_key(name), SPACES.sub(" ", (name or "").strip()))


def city_keys(name: str | None) -> list[str]:
    """The loose keys (see city_key) of every name the city goes by, its one name first,
    for an SQL IN on the listing city's own loose key."""
    city = canonical_city(name)
    if not city:
        return []
    keys: list[str] = []
    for item in [*city_names(city), name or ""]:
        key = city_key(item)
        if key and key not in keys:
            keys.append(key)
    return keys


def other_city_keys(name: str | None) -> list[str]:
    """Loose keys of every known city other than this one (sorted)."""
    own = set(city_keys(name))
    return sorted(key for key in _CANONICAL if key not in own)


def city_state(name: str | None) -> str:
    return CITY_STATES.get(canonical_city(name), "")


def city_districts(name: str | None) -> set[str]:
    """India Post district names (loose keys) the city's localities are filed under."""
    city = canonical_city(name)
    if not city:
        return set()
    return {city_key(item) for item in [*city_names(city), *CITY_DISTRICTS.get(city, ())]}
