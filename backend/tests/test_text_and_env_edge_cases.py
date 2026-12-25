"""Q39: provider text, request bodies and settings that used to crash or be misread."""

import asyncio
import json
from collections.abc import AsyncIterator

import httpx
import pytest
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine

from app.api.ratelimit import RateLimitConfig
from app.config import ConfigError, env_bool
from app.db.migrate import alembic_config
from app.db.session import DEFAULT_DATABASE_URL, database_url, make_session_factory
from app.llm import DEFAULT_MAX_TOKENS, ChatMessage, LLMProvider, MockProvider
from app.llm.http_base import iter_sse_json
from app.main import create_app
from app.services import budget

# --- provider streams ----------------------------------------------------------


class Chunks(httpx.AsyncByteStream):
    """A response body delivered in exactly these network chunks."""

    def __init__(self, chunks: list[bytes]) -> None:
        self.chunks = chunks

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for chunk in self.chunks:
            yield chunk


def read_events(chunks: list[bytes]) -> list[dict]:
    async def run() -> list[dict]:
        return [e async for e in iter_sse_json(httpx.Response(200, stream=Chunks(chunks)))]

    return asyncio.run(run())


@pytest.mark.parametrize("sep", ["\u2028", "\u2029", "\x85"])
def test_unicode_line_separator_inside_a_token_does_not_split_the_event(sep: str) -> None:
    event = {"text": f"a{sep}b"}
    assert read_events([f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode()]) == [event]


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_events_survive_any_chunking_and_line_ending(newline: str) -> None:
    body = f'data: {{"t": "é🚀"}}{newline}{newline}data: {{"t": 2}}{newline}'.encode()
    expected = [{"t": "é🚀"}, {"t": 2}]
    assert read_events([body]) == expected
    assert read_events([bytes([b]) for b in body]) == expected  # splits CRLF and code points


def test_final_line_without_newline_is_read() -> None:
    assert read_events([b'data: {"t": 1}']) == [{"t": 1}]


class HalfEmojiProvider(LLMProvider):
    name = "half-emoji"

    async def stream(
        self, messages: list[ChatMessage], max_tokens: int = DEFAULT_MAX_TOKENS
    ) -> AsyncIterator[str]:
        yield "summary \ud83d"


def test_ancestor_summary_with_half_an_emoji_can_be_sent_upstream() -> None:
    """It is cached and put in the next prompt, so it broke every later reply on the branch."""
    budget.clear_summary_cache()
    turns = [ChatMessage("assistant" if i % 2 else "user", "x" * 400) for i in range(21)]
    prompt = asyncio.run(budget.fit_to_budget(turns, HalfEmojiProvider(), 300, 50))
    budget.clear_summary_cache()
    assert prompt[0].content.endswith("summary \ufffd")
    prompt[0].content.encode()  # raised UnicodeEncodeError


# --- request bodies ------------------------------------------------------------


@pytest.mark.parametrize("number", ["NaN", "Infinity", "-Infinity", "1e999"])
def test_non_finite_number_in_body_is_422(client: TestClient, number: str) -> None:
    response = client.post(
        "/api/conversations",
        content=f'{{"title": {number}}}',
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "title"]


# --- settings ------------------------------------------------------------------


def test_env_bool(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("Q39_B", raising=False)
    assert env_bool("Q39_B", True) is True
    for raw, value in {"1": True, " Yes ": True, "ON": True, "0": False, "no": False}.items():
        monkeypatch.setenv("Q39_B", raw)
        assert env_bool("Q39_B", not value) is value
    monkeypatch.setenv("Q39_B", "ture")
    with pytest.raises(ConfigError, match="Q39_B must be true or false"):
        env_bool("Q39_B", True)


def test_blank_flag_keeps_rate_limiting_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RATE_LIMIT_ENABLED", "")
    assert RateLimitConfig.from_env().enabled is True


def test_mistyped_flag_fails_startup(monkeypatch: pytest.MonkeyPatch, engine: Engine) -> None:
    monkeypatch.setenv("RATE_LIMIT_ENABLED", "ture")
    with pytest.raises(ConfigError, match="RATE_LIMIT_ENABLED"):
        create_app(make_session_factory(engine), MockProvider())


def test_429_detail_leaves_the_wait_to_retry_after(engine: Engine) -> None:
    """The UI appends "Try again in N s." itself; the detail repeated it."""
    config = RateLimitConfig(per_minute=1, burst=1)
    client = TestClient(create_app(make_session_factory(engine), MockProvider(), config))
    client.post("/api/messages/missing/reply", json={"content": "hi"})
    response = client.post("/api/messages/missing/reply", json={"content": "hi"})
    assert response.status_code == 429
    assert response.json() == {"detail": "Rate limit exceeded"}
    assert int(response.headers["retry-after"]) > 0


def test_blank_database_url_means_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", " ")
    assert database_url() == DEFAULT_DATABASE_URL


def test_percent_encoded_password_reaches_alembic_intact() -> None:
    url = "postgresql+psycopg://user:p%40ss@db/chat"
    config: Config = alembic_config(url)
    assert config.get_main_option("sqlalchemy.url") == url
