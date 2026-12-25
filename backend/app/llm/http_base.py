"""Shared plumbing for providers that stream over HTTP (Ollama, Anthropic).

Both real providers speak Server-Sent Events: the response body is a series of
`data: <json>` lines. This module turns that byte stream into parsed JSON
events so each provider only has to know its own event schema.
"""

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

import httpx

# Connect fast, but allow long gaps between tokens (a local 8B model on a cold
# GPU can take a while to emit its first token).
DEFAULT_TIMEOUT = httpx.Timeout(connect=5.0, read=120.0, write=30.0, pool=5.0)


class ProviderError(RuntimeError):
    """The upstream model API returned an error or an unreadable stream."""


async def raise_for_status(response: httpx.Response, provider: str) -> None:
    """Raise `ProviderError` with the upstream body (truncated) on non-2xx."""
    if response.is_success:
        return
    body = (await response.aread()).decode("utf-8", errors="replace")[:500]
    raise ProviderError(f"{provider} returned HTTP {response.status_code}: {body}")


@dataclass
class StreamState:
    """What `iter_sse_json` saw, for callers that must tell "finished" from "cut off"."""

    saw_done: bool = False


async def iter_lines(response: httpx.Response) -> AsyncIterator[str]:
    """Yield the body's lines, split only where SSE does: LF, CRLF or CR.

    Not `response.aiter_lines()`: that uses `str.splitlines`, which also breaks
    on U+2028, U+2029 and U+0085. Those are legal unescaped inside a JSON
    string, so one in a reply cut its event in half ("Malformed stream event").
    `bytes.splitlines` knows only the three real line endings.
    """
    buffer = b""
    async for chunk in response.aiter_bytes():
        lines = (buffer + chunk).splitlines(keepends=True)
        # Hold back the last line unless it certainly ended. A final CR may be
        # the first half of a CRLF split across two chunks.
        buffer = lines.pop() if lines and not lines[-1].endswith(b"\n") else b""
        for line in lines:
            yield line.decode("utf-8", errors="replace")
    if buffer:
        yield buffer.decode("utf-8", errors="replace")


async def iter_sse_json(
    response: httpx.Response, state: StreamState | None = None
) -> AsyncIterator[dict[str, Any]]:
    """Yield each `data:` payload as a dict; stop at OpenAI's `[DONE]` sentinel.

    `event:` / `id:` / comment lines are ignored: both APIs repeat the event
    type inside the JSON, so the data line alone is enough. Non-object payloads
    (a bare string or list) carry nothing either API uses and are skipped.

    The iterator ends the same way whether `[DONE]` arrived or the server just
    closed the body, so pass a `state` to find out which (`state.saw_done`).
    """
    async for line in iter_lines(response):
        if not line.startswith("data:"):
            continue
        payload = line[len("data:") :].strip()
        if not payload:
            continue
        if payload == "[DONE]":
            if state is not None:
                state.saw_done = True
            return
        try:
            event = json.loads(payload)
        except json.JSONDecodeError as exc:
            raise ProviderError(f"Malformed stream event: {payload[:200]}") from exc
        if isinstance(event, dict):
            yield event
