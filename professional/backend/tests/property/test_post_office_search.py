"""India Post post-office search (app/integrations/india_post/post_office_search.py), on a
mock transport: never the real directory. What is sent, what is kept from an answer, the
cache, and a slow or broken directory answering None (the caller falls back)."""

from collections.abc import Iterator

import httpx
import pytest

from app.integrations.india_post import post_office_search
from app.integrations.india_post.post_office_search import clean_query, find_post_offices, parse_post_offices

ANSWER = [
    {
        "Status": "Success",
        "PostOffice": [
            {"Name": "Madhapur", "District": "K.V.Rangareddy", "Division": "Cyberabad", "State": "Telangana",
             "Pincode": "500081"},
            {"Name": "Madhura Nagar", "District": "Hyderabad", "Division": "Hyderabad City", "State": "Telangana",
             "Pincode": "500038"},
            {"Name": "", "District": "Hyderabad", "State": "Telangana", "Pincode": "500001"},
            {"Name": "No Pincode", "District": "Hyderabad", "State": "Telangana", "Pincode": "50"},
        ],
    }
]  # fmt: skip


@pytest.fixture(autouse=True)
def empty_cache() -> Iterator[None]:
    post_office_search.clear_cache()
    yield
    post_office_search.clear_cache()


def client_answering(handler: object, asked: list[str]) -> httpx.Client:
    def respond(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        return handler(request)  # type: ignore[operator]

    return httpx.Client(transport=httpx.MockTransport(respond))


def test_it_keeps_only_named_offices_with_a_pincode_and_caches_the_answer() -> None:
    asked: list[str] = []
    client = client_answering(lambda request: httpx.Response(200, json=ANSWER), asked)
    found = find_post_offices("Madh", client=client)
    assert found == [
        {"name": "Madhapur", "district": "K.V.Rangareddy", "division": "Cyberabad", "state": "Telangana",
         "pincode": "500081"},
        {"name": "Madhura Nagar", "district": "Hyderabad", "division": "Hyderabad City", "state": "Telangana",
         "pincode": "500038"},
    ]  # fmt: skip
    assert asked == ["https://api.postalpincode.in/postoffice/Madh"]
    # The same text (any case) is answered from the cache.
    assert find_post_offices(" MADH ", client=client) == found
    assert len(asked) == 1


def test_only_a_name_is_sent_and_short_text_asks_nothing() -> None:
    asked: list[str] = []
    client = client_answering(
        lambda request: httpx.Response(200, json=[{"Status": "Error", "PostOffice": None}]), asked
    )
    assert clean_query("Flat 12B, Madhapur/../x?y") == "Flat B Madhapur .. x y"
    assert find_post_offices("12", client=client) == [] and find_post_offices("ab", client=client) == []
    assert asked == []
    assert find_post_offices("Madhu Vihar", client=client) == []  # "Error": nothing found
    assert asked == ["https://api.postalpincode.in/postoffice/Madhu%20Vihar"]


@pytest.mark.parametrize(
    "handler",
    [
        lambda request: httpx.Response(503, text="down"),
        lambda request: httpx.Response(200, text="not json"),
        lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("slow", request=request)),
        lambda request: (_ for _ in ()).throw(httpx.ConnectError("no route", request=request)),
    ],
)
def test_a_slow_or_broken_directory_answers_none_for_a_while(handler: object) -> None:
    asked: list[str] = []
    client = client_answering(handler, asked)
    assert find_post_offices("madhapur", client=client) is None
    # Remembered briefly, so each keystroke does not wait on it again.
    assert find_post_offices("madhapur", client=client) is None
    assert len(asked) == 1


def test_the_timeout_is_short() -> None:
    assert post_office_search.TIMEOUT_SECONDS <= 3


def test_parse_ignores_answers_of_the_wrong_shape() -> None:
    assert parse_post_offices(None) == [] and parse_post_offices({}) == [] and parse_post_offices([1]) == []
    assert parse_post_offices([{"Status": "Success", "PostOffice": ["x", None]}]) == []
