"""Chrome Native Messaging host for Safe DICOM Download Engine."""
import sys
import json
import math
import struct
import threading
from dataclasses import dataclass
from typing import Dict, Any, Optional, Tuple

from .native_jobs import COMMANDS, NativeJobs

_jobs = NativeJobs()

# Constants
MAX_MESSAGE_SIZE = 1048576  # 1 MB Chrome Native Messaging limit
PROTOCOL_VERSION = "1.0.0"

_stdout_lock = threading.Lock()


class ProtocolError(Exception):
    """Raised on fatal transport protocol violations."""
    pass


@dataclass
class ReadResult:
    """Typed result from reading a native messaging frame."""
    message: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    fatal: bool = False


def read_exact(stream, n: int) -> bytes:
    """Read exactly n bytes from stream. Raises EOFError on clean EOF, ProtocolError on truncated."""
    data = bytearray()
    while len(data) < n:
        chunk = stream.read(n - len(data))
        if not chunk:
            if len(data) == 0:
                raise EOFError("Clean EOF")
            else:
                raise ProtocolError("Truncated frame")
        data.extend(chunk)
    return bytes(data)


def _strict_float(s: str) -> float:
    """Parse float and reject non-finite numbers (NaN, Infinity, -Infinity)."""
    val = float(s)
    if not math.isfinite(val):
        raise ValueError("Non-finite float values are forbidden")
    return val


def read_message(stream=None) -> ReadResult:
    """Read a 4-byte little-endian length-prefixed JSON message from binary stream."""
    if stream is None:
        stream = sys.stdin.buffer

    try:
        header = read_exact(stream, 4)
    except EOFError:
        return ReadResult(message=None, error=None, fatal=True)
    except ProtocolError:
        sys.stderr.write("Protocol error: Truncated frame header\n")
        return ReadResult(message=None, error="protocol_error", fatal=True)

    try:
        length = struct.unpack('<I', header)[0]
    except struct.error:
        sys.stderr.write("Protocol error: Unpacking frame length failed\n")
        return ReadResult(message=None, error="protocol_error", fatal=True)

    if length <= 0 or length > MAX_MESSAGE_SIZE:
        sys.stderr.write(f"Protocol error: Invalid frame length {length}\n")
        return ReadResult(message=None, error="protocol_error", fatal=True)

    try:
        data = read_exact(stream, length)
    except (EOFError, ProtocolError):
        sys.stderr.write("Protocol error: Truncated frame payload\n")
        return ReadResult(message=None, error="protocol_error", fatal=True)

    try:
        message_str = data.decode('utf-8')
    except UnicodeDecodeError:
        sys.stderr.write("Recoverable error: UTF-8 decode failed\n")
        return ReadResult(message=None, error="malformed_utf8", fatal=False)

    try:
        obj = json.loads(
            message_str,
            parse_float=_strict_float,
            parse_constant=_strict_float,
        )
    except (json.JSONDecodeError, ValueError, OverflowError):
        sys.stderr.write("Recoverable error: JSON parse failed or non-finite float detected\n")
        return ReadResult(message=None, error="malformed_json", fatal=False)

    if not isinstance(obj, dict):
        sys.stderr.write("Recoverable error: Non-object JSON message rejected\n")
        return ReadResult(message=None, error="invalid_message_format", fatal=False)

    # Strip/ignore reserved transport fields if supplied by client
    obj.pop("_transport_error", None)

    return ReadResult(message=obj, error=None, fatal=False)


def write_message(message: Dict[str, Any], stream=None) -> None:
    """Thread-safe write of a 4-byte little-endian length-prefixed JSON message."""
    if stream is None:
        stream = sys.stdout.buffer

    encoded = json.dumps(message, allow_nan=False).encode('utf-8')
    length = len(encoded)
    if length > MAX_MESSAGE_SIZE:
        raise ValueError(f"Outbound message exceeds maximum size: {length}")

    header = struct.pack('<I', length)
    with _stdout_lock:
        stream.write(header + encoded)
        stream.flush()


def handle_message(message: Dict[str, Any]) -> Dict[str, Any]:
    """Route and process incoming messages with strict validation."""
    if not isinstance(message, dict):
        return {"error": "invalid_message_format"}

    response = _dispatch_command(message)
    request_id = message.get("id")
    # Chrome uses a JavaScript integer counter. Exclude booleans and unsafe numbers.
    if type(request_id) is int and 0 <= request_id < 2**53:
        response["id"] = request_id
    return response


def _dispatch_command(message: Dict[str, Any]) -> Dict[str, Any]:
    command = message.get("command")
    if not isinstance(command, str) or not command.strip():
        return {"error": "missing_command"}

    cmd = command.strip()
    if cmd == "ping":
        return {"status": "pong"}
    elif cmd == "get_version":
        return {"version": PROTOCOL_VERSION, "protocol": "chrome-native-messaging"}
    elif cmd in ("get_sites","save_site","remove_site"):
        from .sites import manage
        return manage(_jobs.root, message)
    elif cmd == "disk_space":
        try:
            import shutil
            from .desktop_export import desktop_path
            return {"free": shutil.disk_usage(desktop_path()).free}
        except Exception:
            return {"error": "desktop_unavailable"}
    elif cmd in ("open_study","study_label","audit_study"):
        from .history import handle
        return handle(message)
    elif cmd in COMMANDS:
        return _jobs.handle(cmd, message)
    else:
        return {"error": "unknown_command"}


def run_host() -> None:
    """Main event loop for native messaging host."""
    sys.stderr.write("DICOM Native Host started.\n")
    try:
        while True:
            res = read_message()

            if res.fatal:
                if res.error:
                    # Write final fatal error response before terminating if stream is alive
                    try:
                        write_message({"error": res.error})
                    except Exception:
                        pass
                break  # Terminate on fatal framing error or clean EOF

            if res.error:
                # Recoverable frame error (e.g. malformed JSON/UTF-8)
                write_message({"error": res.error})
                continue

            if res.message is not None:
                response = handle_message(res.message)
                write_message(response)
    except Exception as e:
        sys.stderr.write(f"Fatal exception in host loop: {type(e).__name__}\n")
        raise
    finally:
        _jobs.close()
        sys.stderr.write("DICOM Native Host exiting.\n")


if __name__ == "__main__":
    run_host()
