"""Typed exception hierarchy for the download engine."""


class EngineError(Exception):
    """Base exception for all engine errors."""
    pass


class ValidationError(EngineError):
    """Raised when input validation fails (HAR, WADO params, origins, UIDs)."""
    pass


class DicomValidationError(EngineError):
    """Raised when downloaded DICOM fails validation."""
    pass


class UIDMismatchError(DicomValidationError):
    """Raised when DICOM UIDs don't match WADO request."""
    pass


class DownloadError(EngineError):
    """Raised when a download fails (network, HTTP, timeout)."""
    def __init__(self, message: str, transient: bool = False, status_code: int = None):
        super().__init__(message)
        self.transient = transient
        self.status_code = status_code


class StorageError(EngineError):
    """Raised when file storage operations fail."""
    pass


class ConfigurationError(EngineError):
    """Raised when configuration is invalid."""
    pass
