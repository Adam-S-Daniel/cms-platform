"""Scramble the identifying parts of a CloudFront log record.

What changes, and why the rest stays:

  c-ip          Replaced by a pseudonym: HMAC-SHA256 of the address under a
                secret salt, written as an IPv6 address in the private
                fd00::/8 range so any log tool still reads the field. The same
                address gets the same pseudonym under the same salt, so
                visitor counts still work; without the salt the address cannot
                be worked back out. The archive keeps one salt per UTC month
                and S3 deletes it after 40 days, after which nobody, the site
                owner included, can link a pseudonym to an address.
  cs(Referer)   Cut to scheme, host and path. A query string or fragment can
                carry search terms, session ids or e-mail addresses.
  other fields  Only the fields the delivery is set to write are kept
                (FIELDS); a field CloudFront might add later is dropped, not
                copied, until someone decides it is safe.

The user agent and the country stay: reports need them, and alone they do
not name anyone.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import urllib.parse

# The RecordFields of infrastructure/analytics/template.yaml, in its order.
FIELDS = (
    "date",
    "time",
    "c-ip",
    "cs-method",
    "cs-uri-stem",
    "sc-status",
    "cs(Referer)",
    "cs(User-Agent)",
    "x-host-header",
    "sc-content-type",
    "c-country",
)
SALT_BYTES = 32
_PRIVATE_PREFIX = b"\xfd"


def pseudonym(salt: bytes, ip: str) -> str:
    """An fd00::/8 IPv6 address standing in for `ip`; "-" stays "-"."""
    if not ip or ip == "-":
        return "-"
    digest = hmac.new(salt, ip.strip().lower().encode("utf-8"), hashlib.sha256).digest()
    return str(ipaddress.IPv6Address(_PRIVATE_PREFIX + digest[:15]))


def scrub_referrer(referrer: str) -> str:
    if not referrer or referrer == "-":
        return "-"
    try:
        parts = urllib.parse.urlsplit(referrer)
        host = parts.hostname or ""
        port = parts.port
    except ValueError:
        return "-"
    if not parts.scheme or not host:
        return "-"
    netloc = host if port is None else f"{host}:{port}"
    return urllib.parse.urlunsplit((parts.scheme, netloc, parts.path, "", ""))


def scrub(record: dict, salt: bytes) -> dict:
    """A new record: FIELDS only, every value a string, the IP and referrer scrambled."""
    out = {}
    for field in FIELDS:
        value = record.get(field)
        out[field] = value if isinstance(value, str) else "-"
    out["c-ip"] = pseudonym(salt, out["c-ip"])
    out["cs(Referer)"] = scrub_referrer(out["cs(Referer)"])
    return out
