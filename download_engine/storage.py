"""Basic image integrity checks for stored and incoming DICOM objects."""
from .exceptions import DicomValidationError

REQUIRED_DICOM_TAGS = [
    "SOPInstanceUID",
    "StudyInstanceUID",
    "SeriesInstanceUID",
    "SOPClassUID",
    "PatientName",
    "StudyDate",
]

# Transfer syntaxes that require pixel data validation
UNCOMPRESSED_TRANSFER_SYNTAXES = {
    '1.2.840.10008.1.2',       # Implicit VR Little Endian
    '1.2.840.10008.1.2.1',     # Explicit VR Little Endian
    '1.2.840.10008.1.2.2',     # Explicit VR Big Endian
    '1.2.840.10008.1.2.1.99',  # Deflated Explicit VR Little Endian
}

# SOP Classes that require pixel data (per DICOM standard)
SOP_CLASSES_REQUIRING_PIXEL_DATA = {
    '1.2.840.10008.5.1.4.1.1.2',   # CT Image Storage
    '1.2.840.10008.5.1.4.1.1.4',   # MR Image Storage
    '1.2.840.10008.5.1.4.1.1.128', # PET Image Storage
    '1.2.840.10008.5.1.4.1.1.20',  # Nuclear Medicine Image Storage
    '1.2.840.10008.5.1.4.1.1.481.1', # RT Image Storage
}


def validate_dataset(ds, required_tags=None, check_pixel_data=True):
    """
    Validate a DICOM dataset for required tags and pixel data integrity.

    This is the single validation function used for both incoming and existing files.
    """
    if required_tags is None:
        required_tags = REQUIRED_DICOM_TAGS

    # Verify required tags exist
    for tag in required_tags:
        if tag not in ds:
            raise DicomValidationError(f"Missing required tag: {tag}")

    # Verify pixel data for SOP Classes that require it (CT, MR, PET, etc.)
    if check_pixel_data:
        try:
            sop_class = ds.get('SOPClassUID')
            ts = ds.file_meta.TransferSyntaxUID if hasattr(ds, 'file_meta') else None
            # Only validate pixel data for uncompressed transfer syntaxes
            # and for SOP Classes that require pixel data
            if sop_class and str(sop_class) in SOP_CLASSES_REQUIRING_PIXEL_DATA:
                if ts and str(ts) in UNCOMPRESSED_TRANSFER_SYNTAXES:
                    if not hasattr(ds, 'PixelData'):
                        raise DicomValidationError("Missing PixelData for uncompressed transfer syntax")
                    rows = ds.get('Rows')
                    cols = ds.get('Columns')
                    bits_alloc = ds.get('BitsAllocated')
                    samples = ds.get('SamplesPerPixel', 1)
                    if rows and cols and bits_alloc:
                        expected_bytes = rows * cols * samples * (bits_alloc // 8)
                        actual_bytes = len(ds.PixelData)
                        if actual_bytes < expected_bytes:
                            raise DicomValidationError(
                                f"Truncated pixel data: expected {expected_bytes} bytes, got {actual_bytes}"
                            )
                elif ts and str(ts) not in UNCOMPRESSED_TRANSFER_SYNTAXES:
                    # Compressed transfer syntax - pixel data may be encoded differently
                    # We still check if PixelData exists for SOP classes requiring it
                    if not hasattr(ds, 'PixelData'):
                        raise DicomValidationError("Missing PixelData for compressed transfer syntax")
        except DicomValidationError:
            raise
        except Exception as exc:
            raise DicomValidationError("Invalid pixel metadata") from exc
