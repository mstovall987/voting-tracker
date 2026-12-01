"""HTTP helpers: polite GET requests with retries, and downloads that skip unchanged files."""
from __future__ import annotations

import gzip
import hashlib
import http.client
import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

from .config import USER_AGENT


class FetchError(RuntimeError):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status  # HTTP status code, or None (no answer, or an answer that could not be used)


class NetworkError(FetchError):
    """No HTTP answer at all: the request timed out, the connection was refused or dropped, or the
    reply was not HTTP. Unlike an HTTP error status, this usually means the host is down or out of
    reach, and a host that accepts connections but never answers costs the full timeout on every
    attempt (bills.Outage stops asking GovInfo for the rest of the run)."""


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def http_time(value: str | None) -> str | None:
    """An HTTP date ('Thu, 01 Oct 2026 07:01:56 GMT') in utc_now()'s format, or None."""
    try:
        stamp = parsedate_to_datetime(value) if value else None
    except (TypeError, ValueError, IndexError):
        return None
    if stamp is None or stamp.tzinfo is None:
        return None
    return stamp.astimezone(timezone.utc).replace(microsecond=0).isoformat()


# Network trouble worth another try. http.client.HTTPException covers a connection that drops in the
# middle of a body (IncompleteRead) and garbled responses (BadStatusLine, LineTooLong), which are not
# OSErrors; after the last attempt they end as a NetworkError ("source down") like the others.
RETRIED = (urllib.error.URLError, TimeoutError, ConnectionError, OSError, http.client.HTTPException)


def _request(url: str, headers: dict | None = None, timeout: int = 60, retries: int = 3):
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    delay = 2.0
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as err:
            if err.code == 304:
                return 304, b"", err.headers
            if err.code in (400, 401, 403, 404, 410) or attempt == retries:
                raise FetchError(f"HTTP {err.code} for {url}", err.code) from err
        except RETRIED as err:
            if attempt == retries:
                reason = " ".join(str(err).split()) or type(err).__name__
                raise NetworkError(f"Network error for {url}: {reason}") from err
        time.sleep(delay)
        delay *= 2
    raise FetchError(f"Could not fetch {url}")


def get_bytes(url: str, accept: str | None = None, timeout: int = 60) -> bytes:
    _, body, _ = _request(url, {"Accept": accept} if accept else None, timeout)
    return body


def get_json(url: str, timeout: int = 60):
    # Listings are re-read on every run, so ask for them compressed (GovInfo's hr listing: 3.8 MB
    # as plain JSON, about 0.35 MB gzipped).
    _, body, headers = _request(url, {"Accept": "application/json", "Accept-Encoding": "gzip"}, timeout)
    if (headers.get("Content-Encoding") or "").lower() == "gzip":
        body = gzip.decompress(body)
    return json.loads(body)


def _meta_path(dest: Path) -> Path:
    return dest.with_name(dest.name + ".meta.json")


def file_meta(dest: Path) -> dict:
    try:
        return json.loads(_meta_path(dest).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def forget(dest: Path) -> None:
    """Delete a downloaded file and its meta, so the next download() fetches it in full."""
    for path in (_meta_path(dest), dest):  # the meta first: without it the file is fetched in full
        try:
            path.unlink()
        except OSError:  # already gone, or locked (e.g. by OneDrive): nothing more to do
            pass


def download(url: str, dest: Path, timeout: int = 300, retries: int = 3, validate=None) -> bool:
    """Save url to dest. Sends If-Modified-Since / If-None-Match so an unchanged file costs
    almost nothing. Returns True only when the file's contents actually changed.

    The new file is saved before any step has used it: the steps compare the files on disk with
    what their stored data was built from (state.Inputs), not with this return value. validate, if
    given, is called with the body first; when it raises, nothing is saved and FetchError is raised
    (an error page served in place of the file counts as the source being down)."""
    meta = file_meta(dest) if dest.exists() else {}
    headers = {}
    if meta.get("last_modified"):
        headers["If-Modified-Since"] = meta["last_modified"]
    if meta.get("etag"):
        headers["If-None-Match"] = meta["etag"]
    status, body, resp_headers = _request(url, headers, timeout, retries)
    if status == 304:
        return False
    if validate is not None:
        try:
            validate(body)
        except Exception as err:  # noqa: BLE001 - whatever the check found, keep the file we have
            raise FetchError(f"Unexpected content for {url}: {err!r}") from err
    digest = hashlib.sha256(body).hexdigest()
    changed = digest != meta.get("sha256") or not dest.exists()
    dest.parent.mkdir(parents=True, exist_ok=True)
    if changed:
        tmp = dest.with_name(dest.name + ".part")
        tmp.write_bytes(body)
        tmp.replace(dest)
    _meta_path(dest).write_text(json.dumps({
        "url": url,
        "last_modified": resp_headers.get("Last-Modified"),
        "etag": resp_headers.get("ETag"),
        "sha256": digest,
        "fetched_at": utc_now(),
    }, indent=1), encoding="utf-8")
    return changed


IMAGE_MAGIC = (bytes.fromhex("ffd8ff"), bytes.fromhex("89504e47"), b"GIF8", b"RIFF")  # JPEG PNG GIF WebP


def probe_image(url: str, timeout: int = 30, retries: int = 2) -> bool | None:
    """Does url serve an image? Asks for the first kilobyte only. True = yes, False = definitely
    not (missing, or not an image), None = could not tell (network trouble; try again later)."""
    try:
        status, body, headers = _request(url, {"Range": "bytes=0-1023"}, timeout, retries=retries)
    except FetchError as err:
        return False if err.status in (400, 401, 403, 404, 410) else None
    ctype = (headers.get("Content-Type") or "").lower()
    return status in (200, 206) and ctype.startswith("image/") and body.startswith(IMAGE_MAGIC)
