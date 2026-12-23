"""Entry point for the bundled host. Never write text to the native channel."""
import os
import sys
import msvcrt

from download_engine.native_host import run_host
from download_engine.register import probe


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        probe(sys.executable)
    elif sys.argv[1:] == ["--demo"]:
        from demo import Demo, ThreadingHTTPServer, STUDY
        import webbrowser
        with ThreadingHTTPServer(("127.0.0.1", 8765), Demo) as server:
            print("PACS Capture Community | Local synthetic study\n"
                  "Open http://127.0.0.1:8765 in Chrome. Close this window to stop.")
            webbrowser.open("http://127.0.0.1:8765/?studyUID=" + STUDY)
            server.serve_forever()
    else:
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
        run_host()
