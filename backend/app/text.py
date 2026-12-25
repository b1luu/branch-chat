"""Making text safe to store and to encode as UTF-8."""


def replace_lone_surrogates(value: str) -> str:
    """Replace unpaired UTF-16 surrogates (half an emoji) with U+FFFD.

    Round-trips through UTF-16: valid pairs are recombined into one code point,
    lone halves can't be decoded and become the replacement character.
    """
    return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace")


def clean_text(value: str) -> str:
    """Make a string storable: drop NUL characters and replace lone surrogates.

    Postgres `text` columns reject U+0000 outright (psycopg raises DataError,
    which surfaced as a 500 or an unsaved reply), and NUL is invisible and
    meaningless in chat text, so it is removed rather than rejected. Applied to
    every request string that gets stored and to provider output (replies,
    merge notes, ancestor summaries).
    """
    return replace_lone_surrogates(value.replace("\x00", ""))
