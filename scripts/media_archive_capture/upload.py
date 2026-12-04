"""Put a new PDF into the private archive without ever replacing one.

The capture role may only create objects: its policy denies any PutObject
without `If-None-Match` (infrastructure/bootstrap/template.yaml), and every put
here sends `If-None-Match: *`, so S3 answers 412 when the name is taken
instead of overwriting the only copy of an earlier capture. On a 412 the copy
goes in under `<slug>-<yyyymmdd>.pdf` instead.
"""

from __future__ import annotations

from datetime import date

PREFIX = "media-pdfs/"


def _code(exc) -> tuple[str, int]:
    response = getattr(exc, "response", None)
    if not isinstance(response, dict):
        return "", 0
    error = response.get("Error") or {}
    meta = response.get("ResponseMetadata") or {}
    try:
        status = int(meta.get("HTTPStatusCode") or 0)
    except (TypeError, ValueError):
        status = 0
    return str(error.get("Code") or ""), status


def put_new(client, bucket: str, name: str, body: bytes) -> str:
    """"saved", "taken" (412: the name exists) or "error". Never raises."""
    try:
        client.put_object(Bucket=bucket, Key=PREFIX + name, Body=body,
                          ContentType="application/pdf", IfNoneMatch="*")
        return "saved"
    except Exception as exc:  # noqa: BLE001 - only the code and status are read
        code, status = _code(exc)
        if code == "PreconditionFailed" or status == 412:
            return "taken"
        return "error"


def upload(client, bucket: str, base: str, today: date, body: bytes) -> str | None:
    """The file name the copy was saved under, or None."""
    for name in (f"{base}.pdf", f"{base}-{today:%Y%m%d}.pdf"):
        outcome = put_new(client, bucket, name, body)
        if outcome == "saved":
            return name
        if outcome == "error":
            return None
    return None


def s3_client(region: str):
    """A boto3 S3 client from the job's role credentials (imported here so the
    tests never need boto3)."""
    import boto3
    return boto3.client("s3", region_name=region)
