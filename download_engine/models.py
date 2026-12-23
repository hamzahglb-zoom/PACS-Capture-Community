"""Data models for the download engine."""
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse, parse_qs

import pydicom.uid
from pydicom.valuerep import validate_value


def _normalize_origin_from_url(url: str) -> str:
    """Normalize origin from request URL to scheme://host[:port] format."""
    parsed = urlparse(url)
    netloc = parsed.netloc
    if parsed.scheme == 'http' and netloc.endswith(':80'):
        netloc = netloc[:-3]
    elif parsed.scheme == 'https' and netloc.endswith(':443'):
        netloc = netloc[:-4]
    return f"{parsed.scheme}://{netloc}"


def validate_uid(uid: str, field_name: str) -> str:
    """Validate a DICOM UID format using pydicom strict validation."""
    if not uid:
        raise ValueError(f"Invalid {field_name}: empty UID")
    try:
        # Use pydicom's strict validation (RAISE mode = 2)
        validate_value('UI', uid, 2)
    except Exception as e:
        raise ValueError(f"Invalid {field_name}: {e}")
    return uid


@dataclass(frozen=True)
class WadoRequest:
    """One WADO-URI instance request."""
    url: str
    study_uid: str
    series_uid: str
    object_uid: str
    content_type: str
    origin: str

    @classmethod
    def from_url(cls, url: str) -> "WadoRequest":
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)

        # Extract required WADO parameters
        study_uid = qs.get("studyUID", [None])[0]
        series_uid = qs.get("seriesUID", [None])[0]
        object_uid = qs.get("objectUID", [None])[0]
        content_type = qs.get("contentType", [None])[0]
        request_type = qs.get("requestType", [None])[0]

        if request_type != "WADO":
            raise ValueError("Not a WADO request")

        if not all([study_uid, series_uid, object_uid, content_type]):
            raise ValueError("Missing required WADO parameters")

        if content_type != "application/dicom":
            raise ValueError(f"Unsupported contentType: {content_type}")

        # Validate UID formats using pydicom
        validate_uid(study_uid, "studyUID")
        validate_uid(series_uid, "seriesUID")
        validate_uid(object_uid, "objectUID")

        request_origin = _normalize_origin_from_url(url)

        return cls(
            url=url,
            study_uid=study_uid,
            series_uid=series_uid,
            object_uid=object_uid,
            content_type=content_type,
            origin=request_origin,
        )


@dataclass
class DownloadResult:
    """Result of a single instance download."""
    object_uid: str
    status: str  # "success", "failed", "skipped"
    error: Optional[str] = None
    study_uid: Optional[str] = None
    series_uid: Optional[str] = None
    file_path: Optional[str] = None
    bytes_written: int = 0


@dataclass
class SummaryResult:
    """Final summary of a download session."""
    total: int
    success: int
    failed: int
    skipped: int
    duration_sec: float
    study_uid: Optional[str] = None
