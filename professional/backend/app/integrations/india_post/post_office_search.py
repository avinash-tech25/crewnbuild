"""India Post post-office search by name (api.postalpincode.in/postoffice/{name}), the
same free directory as pincode_directory.py: no key, called only from the server.

    find_post_offices("madhapur")   [{name, district, division, state, pincode}, ...]
                                    or None when the directory could not be reached

Short timeout (TIMEOUT_SECONDS) and a small in-process cache (CACHE_SIZE answers kept
for CACHE_SECONDS; a failure is remembered for FAILURE_SECONDS so a slow directory is
not asked again on every keystroke). Only letters, spaces, dots and hyphens are sent; the
typed text is never logged.
"""

import re
import threading
import time
from collections import OrderedDict
from typing import Any
from urllib.parse import quote

import httpx

SEARCH_URL = "https://api.postalpincode.in/postoffice/{name}"
TIMEOUT_SECONDS = 2.5
CACHE_SIZE = 256
CACHE_SECONDS = 6 * 60 * 60
FAILURE_SECONDS = 60
MIN_QUERY_LENGTH = 3
MAX_QUERY_LENGTH = 40

NOT_A_NAME = re.compile(r"[^A-Za-z .\-]")
SPACES = re.compile(r"\s+")

PostOffice = dict[str, str]

_cache: "OrderedDict[str, tuple[float, list[PostOffice] | None]]" = OrderedDict()
_lock = threading.Lock()


def clean_query(text: str | None) -> str:
    """The part of the typed text India Post can search: letters, spaces, dots, hyphens."""
    return SPACES.sub(" ", NOT_A_NAME.sub(" ", text or "")).strip()[:MAX_QUERY_LENGTH]


def clear_cache() -> None:
    with _lock:
        _cache.clear()


def _cached(key: str, now: float) -> tuple[bool, list[PostOffice] | None]:
    with _lock:
        entry = _cache.get(key)
        if entry is None or entry[0] <= now:
            _cache.pop(key, None)
            return False, None
        _cache.move_to_end(key)
        return True, entry[1]


def _remember(key: str, value: list[PostOffice] | None, now: float) -> None:
    with _lock:
        _cache[key] = (now + (CACHE_SECONDS if value is not None else FAILURE_SECONDS), value)
        _cache.move_to_end(key)
        while len(_cache) > CACHE_SIZE:
            _cache.popitem(last=False)


def parse_post_offices(payload: Any) -> list[PostOffice]:
    """The usable rows of a directory answer ("Error" / no rows is an empty list)."""
    result = payload[0] if isinstance(payload, list) and payload else {}
    if not isinstance(result, dict) or result.get("Status") != "Success":
        return []
    offices: list[PostOffice] = []
    for item in result.get("PostOffice") or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("Name") or "").strip()
        state = str(item.get("State") or "").strip()
        pincode = str(item.get("Pincode") or "").strip()
        if not (name and state and re.fullmatch(r"\d{6}", pincode)):
            continue
        offices.append(
            {
                "name": name,
                "district": str(item.get("District") or "").strip(),
                "division": str(item.get("Division") or "").strip(),
                "state": state,
                "pincode": pincode,
            }
        )
    return offices


def find_post_offices(text: str | None, client: httpx.Client | None = None) -> list[PostOffice] | None:
    """Post offices whose name matches the text; [] when too short or none match, None
    when the directory is slow or down (the caller falls back)."""
    query = clean_query(text)
    if len(query) < MIN_QUERY_LENGTH:
        return []
    key = query.casefold()
    now = time.monotonic()
    found, value = _cached(key, now)
    if found:
        return value
    try:
        if client is None:
            with httpx.Client(timeout=TIMEOUT_SECONDS) as own_client:
                response = own_client.get(SEARCH_URL.format(name=quote(query)))
        else:
            response = client.get(SEARCH_URL.format(name=quote(query)), timeout=TIMEOUT_SECONDS)
        response.raise_for_status()
        offices: list[PostOffice] | None = parse_post_offices(response.json())
    except (httpx.HTTPError, ValueError):
        offices = None
    _remember(key, offices, now)
    return offices
