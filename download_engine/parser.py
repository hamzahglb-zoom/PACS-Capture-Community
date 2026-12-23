"""Exact-origin validation of unsigned WADO-URI requests."""
from typing import List
from urllib.parse import parse_qs, urlparse
import re

from .models import WadoRequest
from .exceptions import ValidationError


def _normalize_origin(origin: str) -> str:
    """Normalize origin to scheme://host[:port] format."""
    parsed = urlparse(origin)
    # Remove trailing slash if present
    netloc = parsed.netloc
    if netloc.endswith(':'):
        netloc = netloc[:-1]
    # Remove default ports
    if parsed.scheme == 'http' and netloc.endswith(':80'):
        netloc = netloc[:-3]
    elif parsed.scheme == 'https' and netloc.endswith(':443'):
        netloc = netloc[:-4]
    return f"{parsed.scheme}://{netloc}"


def _checked_origin(value, *, allow_path):
    if (not isinstance(value, str) or not value or
            re.search(r"[\x00-\x20\x7f\\#]|%(?![\da-fA-F]{2})", value)):
        raise ValueError
    parsed = urlparse(value)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname or
            parsed.username is not None or parsed.netloc.endswith(":") or
            parsed.port == 0 or "%" in parsed.netloc):
        raise ValueError
    if not allow_path and (parsed.path not in ("", "/") or parsed.params or "?" in value):
        raise ValueError
    return _normalize_origin(value).lower()


def parse_captured_urls(urls: List[str], allowed_origins: List[str]) -> List[WadoRequest]:
    """Validate a complete capture in memory. Reject the batch on any bad entry."""
    if not isinstance(urls, list) or not urls:
        raise ValidationError("Expected a nonempty URL list")
    if not isinstance(allowed_origins, list) or not allowed_origins:
        raise ValidationError("Expected a nonempty origin allowlist")
    try:
        origins = {_checked_origin(o, allow_path=False) for o in allowed_origins}
    except ValueError:
        raise ValidationError("Invalid allowed origin") from None
    requests = []
    study_uids = set()
    seen = {}
    for url in urls:
        try:
            origin = _checked_origin(url, allow_path=True)
            if origin not in origins:
                raise ValueError
            parsed = urlparse(url)
            if parsed.params or not re.fullmatch(r"/(?:[a-zA-Z0-9_.-]+/)*wado/?", parsed.path, re.I):
                raise ValueError
            params = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True, max_num_fields=5)
            if set(params) != {"studyUID", "seriesUID", "objectUID", "requestType", "contentType"}:
                raise ValueError
            req = WadoRequest.from_url(url)
        except (ValueError, KeyError):
            raise ValidationError("Invalid or unapproved WADO request") from None
        study_uids.add(req.study_uid)
        pair = (req.study_uid, req.series_uid)
        if req.object_uid in seen:
            if pair != seen[req.object_uid]:
                raise ValidationError("Conflicting study or series for one SOP instance")
            continue
        seen[req.object_uid] = pair
        requests.append(req)
    if len(study_uids) != 1:
        raise ValidationError("Mixed-study capture detected")
    return requests
