"""City names for the Buy search (app/modules/property/city_names.py): India Post district
and postal-division names read as their city, none claimed by two cities or hiding another
listed city, and the same tables as the web app's indianCities.js."""

import re
from pathlib import Path

import pytest

from app.modules.property.city_names import (
    CITY_ALIASES,
    CITY_AREA_NAMES,
    CITY_STATES,
    canonical_city,
    city_key,
    city_keys,
)

WEB_TABLE = Path(__file__).resolve().parents[3] / "frontend" / "src" / "features" / "property" / "indianCities.js"


@pytest.mark.parametrize(
    ("name", "city"),
    [
        ("K.V.Rangareddy", "Hyderabad"), ("Hyderabad City", "Hyderabad"),
        ("Bengaluru Urban", "Bengaluru"), ("Bangalore Rural", "Bengaluru"), ("Bangalore East", "Bengaluru"),
        ("Mumbai Suburban", "Mumbai"), ("Mumbai North West", "Mumbai"),
        ("South West Delhi", "Delhi"), ("Shahdara", "Delhi"), ("New Delhi Central", "Delhi"),
        ("Chennai City South", "Chennai"), ("Tambaram", "Chennai"),
        ("Pune City East", "Pune"), ("Kolkata North", "Kolkata"),
        ("Ahmadabad", "Ahmedabad"), ("Ahmedabad City", "Ahmedabad"), ("Gurgaon", "Gurugram"),
        ("Vizag", "Visakhapatnam"), ("NTR", "Vijayawada"), ("Vijayawada (Urban)", "Vijayawada"),
        ("Hanamkonda", "Warangal"), ("Warangal Rural", "Warangal"),
    ],
)  # fmt: skip
def test_an_india_post_area_name_reads_as_its_city(name: str, city: str) -> None:
    assert canonical_city(name) == city
    assert canonical_city(name.upper()) == city
    assert city_key(name) in city_keys(city)


def test_neighbouring_cities_and_wide_districts_keep_their_own_name() -> None:
    for name in ("Thane", "Navi Mumbai", "Noida", "Howrah", "Krishna", "Pimpri Chinchwad", "Gandhinagar"):
        assert canonical_city(name) == name


def test_no_area_name_belongs_to_two_cities_or_is_another_listed_city() -> None:
    owner: dict[str, str] = {}
    for table in (CITY_ALIASES, CITY_AREA_NAMES):
        for city, names in table.items():
            for name in names:
                key = city_key(name)
                assert owner.setdefault(key, city) == city, name
                assert key not in {city_key(other) for other in CITY_STATES if other != city}, name


def web_table(name: str) -> dict[str, list[str]]:
    source = WEB_TABLE.read_text(encoding="utf-8")
    block = re.search(rf"export const {name} = \{{(.*?)\n\}}", source, re.S)
    assert block, name
    table: dict[str, list[str]] = {}
    for city, names in re.findall(r"^\s*'?([A-Z][^:']*)'?: \[(.*?)\]", block.group(1), re.S | re.M):
        table[city] = re.findall(r"'([^']*)'", names)
    return table


@pytest.mark.skipif(not WEB_TABLE.exists(), reason="the web app is not checked out next to the backend")
def test_the_web_app_has_the_same_tables() -> None:
    assert web_table("CITY_ALIASES") == {city: list(names) for city, names in CITY_ALIASES.items()}
    assert web_table("CITY_AREA_NAMES") == {city: list(names) for city, names in CITY_AREA_NAMES.items()}
