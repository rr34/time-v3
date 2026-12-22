"""Batch selection controls generated tags and records photo provenance."""
from contextlib import ExitStack, nullcontext
from datetime import datetime, timezone
from io import BytesIO
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException, UploadFile
from PIL import Image

from shoot_api import DBshoots, DBsqlstatements, ShootPatch, finalize_photo, patch_shoot


class BatchCalibrationTest(unittest.TestCase):
    def setUp(self):
        self.cursor = Mock()
        self.shoot = {
            'GroupID': 7, 'GroupName': 'Night sky', 'ShootSlug': 'night-sky', 'CameraCalibrationID': None,
            'FilenamePrefix': '', 'FrameDigits': 4, 'FilenameSuffix': '', 'DefaultBracketSize': 1,
            'CamTimeError': None, 'TZOffset': None,
        }
        self.photo = {
            'photo_id': 9, 'CaptureRequestID': 'request', 'Basename': None, 'CameraCalibrationID': None,
            'SiteName': 'Town', 'Latitude': 40, 'Longitude': -83, 'PhotoMSL': 200, 'PhotoAGL': 5,
            'TerrainElevation': 195, 'PhotoAGLDescription': None, 'AzSource': 'direct from user',
            'ArtSource': 'direct from user', 'Azimuth': 180, 'Artifae': 10,
        }
        fixture = Path(__file__).resolve().parents[1] / 'calibrations' / 'sony-a7-iii-20mm.json'
        self.calibration = json.loads(fixture.read_text(encoding='utf-8'))
        self.calibration['awim Ref Image Size in Pixels'] = [6000, 4000]
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(DBshoots, 'transaction', side_effect=lambda: nullcontext(self.cursor)))
        self.patches.enter_context(patch.object(DBshoots, 'get_shoot', return_value=self.shoot))
        self.patches.enter_context(patch.object(DBshoots, 'photos', return_value=[]))
        self.patches.enter_context(patch.object(DBshoots, 'photo_for_tagging', return_value=self.photo))
        self.lookup = self.patches.enter_context(patch.object(DBsqlstatements, 'get_camera_calibration', side_effect=self.load))

    def load(self, cursor, owner_id, calibration_id):
        return {'awimTag': json.dumps(self.calibration)} if (owner_id, calibration_id) == (42, 21) else None

    @staticmethod
    def image(width, height):
        contents = BytesIO()
        Image.new('RGB', (width, height)).save(contents, format='JPEG')
        contents.seek(0)
        return UploadFile(contents, filename='0001.jpg')

    def test_batch_setting_checks_owner_without_rewriting_photos(self):
        settings = self.patches.enter_context(patch.object(DBshoots, 'update_shoot_settings'))
        photos = self.patches.enter_context(patch.object(DBshoots, 'photos_for_bulk_edit'))
        result = patch_shoot('night-sky', ShootPatch(calibrationId=21), '42')
        self.assertEqual(result['calibrationId'], 21)
        settings.assert_called_once_with(self.cursor, 7, {'CameraCalibrationID': 21})
        photos.assert_not_called()
        with self.assertRaises(HTTPException) as rejected:
            patch_shoot('night-sky', ShootPatch(calibrationId=21), '43')
        self.assertEqual(rejected.exception.status_code, 404)

    def test_finalization_uses_batch_calibration_and_records_it_with_the_tag(self):
        reviewed_time = datetime(2025, 6, 1, 2, tzinfo=timezone.utc)
        with self.assertRaises(HTTPException) as missing:
            finalize_photo('night-sky', 9, '42', self.image(300, 200), confirm_match=True)
        self.assertEqual(missing.exception.status_code, 409)
        self.shoot['CameraCalibrationID'] = 21
        with self.assertRaises(HTTPException) as stale:
            finalize_photo('night-sky', 9, '42', self.image(300, 200), calibration_id=20)
        self.assertEqual(stale.exception.status_code, 409)
        with self.assertRaises(HTTPException) as frame:
            finalize_photo('night-sky', 9, '42', self.image(320, 180), confirm_match=True)
        self.assertEqual(frame.exception.status_code, 422)
        self.assertIn('aspect ratio', frame.exception.detail)
        self.cursor.execute.assert_not_called()
        with patch('shoot_api.camera.astropytools.AzArts_to_RADecs', side_effect=lambda location, moment, grid: grid):
            result = finalize_photo(
                'night-sky', 9, '42', self.image(300, 200), confirm_match=True,
                camera_capture_utc=reviewed_time, calibration_id=21,
            )
        self.lookup.assert_called_with(self.cursor, 42, 21)
        self.assertEqual(result['calibrationId'], 21)
        self.assertEqual(result['awimTag']['awim Ref Image Size in Pixels'], [6000, 4000])
        self.assertEqual(result['awimTag']['awim Pixels Model xpx_coeffs'], self.calibration['awim Pixels Model xpx_coeffs'])
        self.cursor.execute.assert_called_once()
        statement, params = self.cursor.execute.call_args.args
        self.assertIn('CameraCalibrationID = ?', statement)
        self.assertEqual(params[-2:], (21, 9))
        self.assertEqual(json.loads(params[-3]), result['awimTag'])

        self.shoot['CameraCalibrationID'] = 22
        self.photo.update(Basename=result['basename'], UploadedFilename='0001.jpg',
                          awimTag=json.dumps(result['awimTag']), CameraCalibrationID=21)
        retry = finalize_photo('night-sky', 9, '42', self.image(300, 200), calibration_id=22)
        self.assertEqual(retry, result)
        self.cursor.execute.assert_called_once()
