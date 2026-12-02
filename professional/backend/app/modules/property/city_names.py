"""Indian city names for the Buy search: one name per city, the usual other spellings,
its state, and the India Post district names its post offices are filed under.

    city_spellings("Vizag")   ["visakhapatnam", "vizag", "vishakhapatnam", ...]
    canonical_city("Bangalore")  "Bengaluru"
    city_state("Hyderabad")   "Telangana"
    city_districts("Hyderabad")  {"hyderabad", "k.v.rangareddy", "rangareddy", ...}

The web app has the same alias table (src/features/property/indianCities.js); keep the
two the same.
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
    "Hyderabad": ("K.V.Rangareddy", "Rangareddy", "Ranga Reddy", "Medchal Malkajgiri", "Medchal-malkajgiri"),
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
    """Compared loosely: case, dots and extra spaces do not count."""
    return SPACES.sub(" ", (name or "").replace(".", "")).strip().casefold()


_CANONICAL: dict[str, str] = {}
for _city in CITY_STATES:
    _CANONICAL[city_key(_city)] = _city
for _city, _aliases in CITY_ALIASES.items():
    _CANONICAL[city_key(_city)] = _city
    for _alias in _aliases:
        _CANONICAL[city_key(_alias)] = _city


def canonical_city(name: str | None) -> str:
    """The city's one name; a city not listed keeps its own (trimmed)."""
    return _CANONICAL.get(city_key(name), SPACES.sub(" ", (name or "").strip()))


def city_spellings(name: str | None) -> list[str]:
    """Every lower-case spelling of the city, its one name first (for an SQL IN on
    lower(trim(city)))."""
    city = canonical_city(name)
    if not city:
        return []
    spellings = [city, *CITY_ALIASES.get(city, ())]
    if city_key(name) not in {city_key(item) for item in spellings}:
        spellings.append(SPACES.sub(" ", (name or "").strip()))
    seen: list[str] = []
    for spelling in spellings:
        lowered = spelling.lower()
        if lowered not in seen:
            seen.append(lowered)
    return seen


def city_state(name: str | None) -> str:
    return CITY_STATES.get(canonical_city(name), "")


def city_districts(name: str | None) -> set[str]:
    """India Post district names (loose keys) the city's localities are filed under."""
    city = canonical_city(name)
    if not city:
        return set()
    names = [city, *CITY_ALIASES.get(city, ()), *CITY_DISTRICTS.get(city, ())]
    return {city_key(item) for item in names}
