import io
import json
from pathlib import Path
import tempfile
import unittest

from demo import make_image, path_for, STUDY, OBJECTS
from download_engine import native_host, sites
from download_engine.desktop_storage import DesktopStorage
from download_engine.exceptions import DicomValidationError, UIDMismatchError, ValidationError
from download_engine.parser import parse_captured_urls
from download_engine.register import manifest

VIEW = 'https://viewer.example.org'
SERVER = 'https://images.example.org:8443'
URL = SERVER + path_for(OBJECTS[0])


class HostTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_no_default_sites(self):
        self.assertEqual(sites.read_sites(self.root), {})
        self.assertIn('error', native_host.handle_message({'command': 'recognize_site'}))

    def test_save_and_remove(self):
        sites.manage(self.root, dict(command='save_site', viewer=VIEW, server=SERVER))
        self.assertEqual(sites.read_sites(self.root), {VIEW: SERVER})
        sites.manage(self.root, dict(command='remove_site', viewer=VIEW))
        self.assertEqual(sites.read_sites(self.root), {})

    def test_unsafe_site_settings(self):
        for v in ['http://viewer.example.org', VIEW+'/case', VIEW+'?n=1', 'https://user@example.org']:
            self.assertIn('error', sites.manage(self.root, dict(command='save_site', viewer=v, server=SERVER)))

    def test_reject_bad_urls(self):
        for bad in [URL+'&token=example', URL+'#fragment', URL.replace('8443','8444'),
                    URL.replace('/wado?', '/other?'), URL.replace('dicom','jpeg'),
                    URL.replace('https://','https://user@'), URL+'&studyUID='+STUDY]:
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                parse_captured_urls([bad], [SERVER])

    def test_deduplication(self):
        self.assertEqual(len(parse_captured_urls([URL, URL], [SERVER])), 1)

    def test_mixed_study(self):
        with self.assertRaises(ValidationError):
            parse_captured_urls([URL, (SERVER+path_for(OBJECTS[1])).replace(STUDY, '2.25.42')], [SERVER])

    def test_wrong_instance(self):
        req = parse_captured_urls([URL], [SERVER])[0]
        store = DesktopStorage(self.root, STUDY)
        with self.assertRaises(UIDMismatchError):
            store.write_dicom(req, make_image(OBJECTS[1]))
        self.assertEqual(store.count, 0)

    def test_invalid_data(self):
        req = parse_captured_urls([URL], [SERVER])[0]
        with self.assertRaises(DicomValidationError):
            DesktopStorage(self.root, STUDY).write_dicom(req, b'not an image')

    def test_identity_conflict(self):
        a, b = parse_captured_urls([URL, SERVER+path_for(OBJECTS[1])], [SERVER])
        store = DesktopStorage(self.root, STUDY)
        dest = store.write_dicom(a, make_image(OBJECTS[0]))
        self.assertNotIn('Synthetic', str(dest))
        with self.assertRaises(UIDMismatchError):
            store.write_dicom(b, make_image(OBJECTS[1], 'Different^Test'))

    def test_frame(self):
        stream = io.BytesIO()
        native_host.write_message({'id': 37, 'command':'ping'}, stream)
        stream.seek(0)
        self.assertEqual(native_host.handle_message(native_host.read_message(stream).message),
                         {'status': 'pong', 'id': 37})
        self.assertTrue(native_host.read_message(io.BytesIO(b'xx')).fatal)

    def test_registration(self):
        with self.assertRaises(ValueError):
            manifest('*', Path('host'))
        data = manifest('a'*32, Path('host'))
        self.assertEqual(data['allowed_origins'], ['chrome-extension://'+('a'*32)+'/'])

    def test_permissions(self):
        m = json.loads(Path('extension/manifest.json').read_text())
        self.assertFalse(m.get('host_permissions'))
        self.assertNotIn('downloads', m['permissions'])
        self.assertNotIn('key', m)
