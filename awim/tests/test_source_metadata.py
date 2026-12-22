import base64
from pathlib import Path
import json
import struct
from tempfile import TemporaryDirectory
import unittest

from PIL import Image, PngImagePlugin
from core import metadata_tools


class SourceMetadataTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'hdr.png'
        self.image = Image.new('RGB', (10, 10))

    def read(self, *, info=None, exif=None):
        options = {}
        if info is not None:
            options['pnginfo'] = info
        if exif is not None:
            options['exif'] = exif
        self.image.save(self.path, **options)
        return metadata_tools.read_source_metadata(self.path)

    def moment(self, source, **options):
        fields = metadata_tools.get_metadata(self.path, source=source)
        return metadata_tools.capture_moment_from_metadata(fields, source=source, **options)

    def test_png_exif_with_offset_and_non_adobe_xmp(self):
        exif = Image.Exif()
        exif[0x8769] = {0x9003: '2026:12:18 18:30:00', 0x9011: '-05:00'}
        source = self.read(exif=exif)
        moment, label = self.moment(source)
        self.assertEqual(moment, '2026-12-18T23:30:00Z')
        self.assertIn('DateTimeOriginal', label)
        archive = json.loads(metadata_tools.archive_source_metadata(source, 'hdr.png', 42))
        self.assertEqual(archive['fileId'], 42)
        self.assertEqual(archive['exif.Exif.Photo.DateTimeOriginal'], '2026:12:18 18:30:00')
        self.assertEqual(archive['pngChunks.0.chunk'], 'eXIf')
        self.assertTrue(base64.b64decode(archive['pngChunks.0.dataBase64']))
        self.assertTrue(all(not isinstance(value, (dict, list)) for value in archive.values()))

        packet = ('<root xmlns:camera="urn:camera"><item/><item>'
                  '<camera:DateTimeOriginal>2026-12-18T18:30:00.123-05:00</camera:DateTimeOriginal></item></root>')
        text = PngImagePlugin.PngInfo()
        text.add_itxt('Camera metadata packet', packet, zip=True)
        source = self.read(info=text)
        self.assertEqual(self.moment(source)[0], '2026-12-18T23:30:00Z')
        saved = json.loads(metadata_tools.archive_source_metadata(source, 'hdr.png'))
        self.assertEqual(saved['pngChunks.0.value'], packet)
        self.assertIn('2026-12-18T18:30:00.123-05:00', [value for key, value in saved.items() if '.xml.' in key])

    def test_original_png_text_and_duplicate_chunks_are_preserved(self):
        text = PngImagePlugin.PngInfo()
        text.add_text('Description', 'First')
        text.add_text('Description', 'Second', zip=True)
        text.add_text('Original capture time', '2026:12:18 18:30:00')
        text.add(b'tIME', struct.pack('>HBBBBB', 2026, 12, 20, 10, 0, 0))
        source = self.read(info=text)
        time, label = self.moment(source, tz_offset_hours=-5)
        self.assertEqual(time, '2026-12-18T23:30:00Z')
        self.assertIn('saved TZOffset', label)
        flat = json.loads(metadata_tools.archive_source_metadata(source, 'hdr.png'))
        self.assertEqual(flat['pngChunks.0.value'], 'First')
        self.assertEqual(flat['pngChunks.1.value'], 'Second')
        self.assertIn('tIME', flat.values())

    def test_export_dates_remain_metadata_and_iptc_capture_time_is_usable(self):
        info = PngImagePlugin.PngInfo()
        info.add_text('Creation Time', '2026-12-20T03:00:00Z')
        info.add_itxt('XML:com.adobe.xmp', '<root xmlns:xmp="urn:xmp" xmp:CreateDate="2026-12-20T03:00:00Z"/>')
        info.add(b'tIME', struct.pack('>HBBBBB', 2026, 12, 20, 3, 0, 0))
        source = self.read(info=info)
        self.assertEqual(self.moment(source), (False, False))
        self.assertIn('2026-12-20T03:00:00Z', json.loads(metadata_tools.archive_source_metadata(source, 'hdr.png')).values())
        source['iptc'] = {'Iptc.Application2.DateCreated': '2026-12-18', 'Iptc.Application2.TimeCreated': '18:30:00-05:00'}
        self.assertEqual(self.moment(source)[0], '2026-12-18T23:30:00Z')

    def test_png_json_is_flattened_and_duplicate_timestamps_are_checked(self):
        text = PngImagePlugin.PngInfo()
        text.add_text('Capture time', '2026-12-18T23:30:00Z')
        text.add_text('Capture time', 'invalid')
        source = self.read(info=text)
        self.assertEqual(self.moment(source)[0], '2026-12-18T23:30:00Z')
        json_text = PngImagePlugin.PngInfo()
        json_text.add_text('Camera packet', '{"camera":{"DateTaken":"2026-12-18T23:30:00Z","notes":["HDR"]}}')
        source = self.read(info=json_text)
        self.assertEqual(self.moment(source)[0], '2026-12-18T23:30:00Z')
        flat = json.loads(metadata_tools.archive_source_metadata(source, 'hdr.png'))
        self.assertEqual(flat['pngChunks.0.json.camera.notes.0'], 'HDR')

    def test_jpeg_segment_archive_and_exif(self):
        self.path = self.path.with_suffix('.jpg')
        exif = Image.Exif()
        exif[0x8769] = {0x9003: '2026:12:18 18:30:00', 0x9011: '-05:00'}
        source = self.read(exif=exif)
        self.assertTrue(any(item['marker'] == 'E1' for item in source['jpegSegments']))
        self.assertEqual(self.moment(source)[0], '2026-12-18T23:30:00Z')
