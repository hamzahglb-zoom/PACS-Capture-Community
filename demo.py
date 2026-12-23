"""Synthetic viewer for local tests. Serves only generated, nonclinical data."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib.parse import urlsplit, parse_qs
from pydicom import Dataset, FileMetaDataset, dcmwrite
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian

STUDY = "2.25.90001"
SERIES = "2.25.90002"
OBJECTS = ["2.25." + str(91000+i) for i in range(1, 4)]


def make_image(sop, patient="Synthetic^Test"):
    ds = Dataset()
    ds.file_meta = FileMetaDataset()
    ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds.StudyInstanceUID, ds.SeriesInstanceUID = STUDY, SERIES
    ds.SOPInstanceUID, ds.SOPClassUID = sop, CTImageStorage
    ds.Modality, ds.StudyDate = "CT", "20000101"
    ds.SeriesNumber, ds.InstanceNumber = 1, int(sop.split(".")[-1]) % 1000
    ds.PatientName, ds.PatientID = patient, "SYNTHETIC"
    ds.Rows, ds.Columns = 8, 8
    ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, "MONOCHROME2"
    ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
    ds.PixelData = bytes(range(128))
    stream = BytesIO()
    dcmwrite(stream, ds, enforce_file_format=True)
    return stream.getvalue()


def path_for(sop):
    return (f"/wado?requestType=WADO&studyUID={STUDY}&seriesUID={SERIES}"
            f"&objectUID={sop}&contentType=application/dicom")


class Demo(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlsplit(self.path)
        if path.path == "/":
            urls = [path_for(x) for x in OBJECTS]
            data = f"""<!doctype html><meta charset=utf-8><title>Local PACS demo</title>
            <style>body{{background:#101b2b;color:white;font:18px system-ui;max-width:620px;margin:12vh auto}}
            button{{padding:14px 22px;background:#5de6c8;border:0;border-radius:8px;font:inherit}}</style>
            <p> PACS CAPTURE COMMUNITY / LOCAL DEMO </p><h1>One study, three synthetic images</h1>
            <p>Approve this local site in Manage sites. Start capture, then load the images.</p>
            <button onclick="loadImages()">Load three images</button><p id="result"></p>
            <script>async function loadImages(){{for(const url of {urls})await (await fetch(url)).arrayBuffer();
            document.getElementById('result').textContent='Three requests sent. Open PACS Capture Community.'}}</script>"""
            data, mime = data.encode(), "text/html"
        elif path.path == "/wado" and (sop := parse_qs(path.query).get("objectUID", [""])[0]) in OBJECTS:
            data, mime = make_image(sop), "application/dicom"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 8765), Demo) as server:
        print(f"Open http://127.0.0.1:8765/?studyUID={STUDY} in Chrome. Ctrl+C stops the demo.")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
