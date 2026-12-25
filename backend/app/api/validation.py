"""422 responses that can always be encoded.

FastAPI's default `RequestValidationError` handler echoes each error's `input`
back to the client, and some rejected inputs can't be written as UTF-8 JSON, so
the 422 itself crashed into a 500:

* an unpaired UTF-16 surrogate (JSON `"\\ud83d"` with no low half, e.g. a
  client that cut a string mid-emoji);
* `NaN` / `Infinity` / `1e999`, which Python's JSON parser accepts but
  Starlette's `JSONResponse` refuses to emit (they aren't valid JSON).

This handler returns the same body with those values made printable.
"""

import math
from typing import Any

from fastapi import Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.text import replace_lone_surrogates


def scrub_unencodable(value: Any) -> Any:
    """Recursively replace what JSON can't carry: lone surrogates → U+FFFD, NaN/inf → text."""
    if isinstance(value, str):
        return replace_lone_surrogates(value)
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {scrub_unencodable(k): scrub_unencodable(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [scrub_unencodable(v) for v in value]
    return value


async def validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
    """Same shape as FastAPI's default 422 (`{"detail": [...]}`), but always encodable."""
    return JSONResponse(
        status_code=422, content={"detail": scrub_unencodable(jsonable_encoder(exc.errors()))}
    )
