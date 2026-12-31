"""Batch selection controls generated tags and records photo provenance."""
from contextlib import ExitStack, nullcontext
from datetime import datetime, timezone
from io import BytesIO
from base64 import b64encode
from hashlib import md5, sha256
import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from botocore.exceptions import ClientError
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from shoot_api import (
    DBshoots, DBsqlstatements, SelectedImage, ShootPatch, calibrations_router, clear_photo_image, finalize_photo, original_images,
    match_candidates, patch_shoot, preview_photo_angles, router, select_photo_image, select_photo_image_file,
)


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
            'CameraReference': json.dumps({'firstFrameId': '0005', 'lastFrameId': '0005'}),
            'UploadedFilename': None, 'MomentPhoneRecorded': datetime(2025, 6, 1, 2),
            'CamTimeError': 0, 'TZOffset': None,
            'LocationID': None, 'DistanceFromCenter': None,
            'SiteName': 'Town', 'Latitude': 40, 'Longitude': -83, 'PhotoMSL': 200, 'PhotoAGL': 5,
            'TerrainElevation': 195, 'PhotoAGLDescription': None, 'AzSource': 'user_direct_entry',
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
        self.archive = self.patches.enter_context(patch.object(DBshoots, 'save_source_image_metadata'))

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

    def test_manual_selection_is_saved_before_calibration_and_used_for_finalization(self):
        selection = SelectedImage(fileId=684, filename='0001.jpg')
        self.assertEqual(match_candidates(self.shoot, [self.photo], selection.filename), [])

        def save_selection(cursor, photo_id, image):
            reference = json.loads(self.photo['CameraReference'])
            reference['selectedImage'] = image
            self.photo['CameraReference'] = json.dumps(reference)

        with patch.object(DBshoots, 'set_selected_image', side_effect=save_selection):
            result = select_photo_image('night-sky', 9, selection, '42')
        self.assertEqual(result['selectedImage'], selection.model_dump())
        self.assertEqual(result['cameraReference']['firstFrameId'], '0005')
        self.assertEqual(match_candidates(self.shoot, [self.photo], selection.filename), [result])
        with self.assertRaisesRegex(HTTPException, 'camera calibration'):
            finalize_photo('night-sky', 9, '42', self.image(300, 200), file_id=684)
        self.shoot['CameraCalibrationID'] = 21
        with self.assertRaisesRegex(HTTPException, 'save the image'):
            preview_photo_angles('night-sky', 9, '42', self.image(300, 200), calibration_id=21, file_id=685)
        preview = preview_photo_angles('night-sky', 9, '42', self.image(300, 200), calibration_id=21, file_id=684)
        self.assertEqual(preview['center'], [180, 10])
        self.assertEqual(len(preview['grid']), 49)
        self.assertEqual((preview['grid'][24]['x'], preview['grid'][24]['y']), (0.5, 0.5))
        self.assertLess(preview['grid'][0]['x'], 0.01)
        self.assertLess(preview['grid'][0]['y'], 0.01)
        self.assertGreater(preview['grid'][-1]['x'], 0.99)
        self.assertGreater(preview['grid'][-1]['y'], 0.99)
        self.cursor.execute.assert_not_called()
        with self.assertRaisesRegex(HTTPException, 'selected image changed'):
            finalize_photo('night-sky', 9, '42', self.image(300, 200), file_id=685)
        with patch('shoot_api.camera.astropytools.AzArts_to_RADecs', side_effect=lambda location, moment, grid: grid):
            tagged = finalize_photo(
                'night-sky', 9, '42', self.image(300, 200), file_id=684,
                camera_capture_utc=datetime(2025, 6, 1, 2, tzinfo=timezone.utc),
            )
        self.assertEqual(tagged['uploadedFilename'], selection.filename)
        self.assertEqual(preview['center'], tagged['awimTag']['awim Ref Pixel Azimuth Artifae'])
        self.assertEqual([point['azArt'] for point in preview['grid']], tagged['awimTag']['awim Grid Azimuth Artifae'])
        self.photo['Basename'] = tagged['basename']
        with self.assertRaisesRegex(HTTPException, 'already been finalized'):
            clear_photo_image('night-sky', 9, '42')

    def test_attachment_persists_flat_metadata_before_finalization(self):
        image = self.image(300, 200)
        with patch.object(DBshoots, 'set_selected_image'):
            select_photo_image_file('night-sky', 9, '42', image, 684)
        _, photo_id, archived = self.archive.call_args.args
        self.assertEqual(photo_id, 9)
        archive = json.loads(archived)
        self.assertEqual(archive['fileId'], 684)
        self.assertEqual(archive['filename'], '0001.jpg')
        self.assertIn('jpegSegments.0.marker', archive)
        self.assertIsNone(self.shoot['CameraCalibrationID'])
        self.cursor.execute.assert_not_called()

    def test_missing_time_keeps_the_extracted_archive(self):
        self.shoot['CameraCalibrationID'] = 21
        with self.assertRaisesRegex(HTTPException, 'no capture timestamp'):
            finalize_photo('night-sky', 9, '42', self.image(300, 200), confirm_match=True)
        _, _, archived = self.archive.call_args.args
        self.assertIn('jpegSegments.0.marker', json.loads(archived))
        self.cursor.execute.assert_not_called()

    def test_finalization_uses_embedded_png_time_for_momentcapture(self):
        self.shoot['CameraCalibrationID'] = 21
        info = PngImagePlugin.PngInfo()
        info.add_itxt('Original capture time', '2026-12-18T18:30:00-05:00')
        contents = BytesIO()
        Image.new('RGB', (300, 200)).save(contents, format='PNG', pnginfo=info)
        contents.seek(0)
        with patch('shoot_api.camera.astropytools.AzArts_to_RADecs', side_effect=lambda location, moment, grid: grid):
            result = finalize_photo('night-sky', 9, '42', UploadFile(contents, filename='hdr.png'), confirm_match=True)
        self.assertEqual(result['awimTag']['awim Capture Moment'], '2026-12-18T23:30:00Z')
        self.assertEqual(self.cursor.execute.call_args.args[1][1], '2026-12-18 23:30:00')
        self.assertIn('2026-12-18T18:30:00-05:00', json.loads(self.archive.call_args.args[2]).values())

    def test_original_jpeg_is_owned_by_awim_and_supplies_transparency_capture_time(self):
        originals = {}
        objects = {}
        bucket = 'time-v3-astronomical-clock'

        def put_object(*, Bucket, Key, Body, ContentLength, ContentType, ContentMD5, CacheControl, Metadata):
            data = Body.read()
            self.assertEqual(Bucket, bucket)
            self.assertRegex(Key, r'^originals/9/[0-9a-f]{32}\.jpg$')
            self.assertEqual(ContentLength, len(data))
            self.assertEqual(ContentType, 'image/jpeg')
            self.assertEqual(ContentMD5, b64encode(md5(data, usedforsecurity=False).digest()).decode('ascii'))
            self.assertEqual(Metadata['sha256'], sha256(data).hexdigest())
            self.assertEqual(CacheControl, 'private, no-store')
            objects[Key] = (data, Metadata)

        def head_object(*, Bucket, Key):
            self.assertEqual(Bucket, bucket)
            if Key not in objects:
                raise ClientError({'ResponseMetadata': {'HTTPStatusCode': 404}, 'Error': {'Code': '404'}}, 'HeadObject')
            data, metadata = objects[Key]
            return {'ContentLength': len(data), 'ContentType': 'image/jpeg', 'Metadata': metadata}

        def get_object(*, Bucket, Key):
            return {**head_object(Bucket=Bucket, Key=Key), 'Body': BytesIO(objects[Key][0])}

        def delete_object(*, Bucket, Key):
            self.assertEqual(Bucket, bucket)
            objects.pop(Key, None)

        r2 = Mock()
        r2.put_object.side_effect = put_object
        r2.head_object.side_effect = head_object
        r2.get_object.side_effect = get_object
        r2.delete_object.side_effect = delete_object
        self.patches.enter_context(patch.object(original_images, 'clock_r2', return_value=(bucket, r2)))
        self.photo['SourceImageMetadata'] = json.dumps({'filename': 'hdr.png', 'fileId': 685})

        def update_list():
            self.photo['OriginalImages'] = json.dumps([
                {'originalId': ident, 'filename': row['Filename']} for ident, row in originals.items()
            ])

        def store(cursor, photo_id, filename, bucket_name, key, digest):
            ident = len(originals) + 1
            originals[ident] = {
                'original_id': ident, 'Filename': filename, 'R2Bucket': bucket_name,
                'StorageKey': key, 'ContentSha256': digest,
            }
            update_list()
            return ident

        def remove(cursor, photo_id, original_id):
            del originals[original_id]
            update_list()

        def capture_archive(cursor, photo_id, archive):
            self.photo['SourceImageMetadata'] = archive

        app = FastAPI()
        app.include_router(router)
        self.patches.enter_context(patch.dict('os.environ', {'AWIM_ADMIN_TOKEN': 'A' * 48}))
        self.patches.enter_context(patch.object(DBshoots, 'matching_original_image', side_effect=lambda _, __, digest:
                                               next((row for row in originals.values() if row['ContentSha256'] == digest), None)))
        self.patches.enter_context(patch.object(DBshoots, 'original_image', side_effect=lambda _, __, ident: originals.get(ident)))
        self.patches.enter_context(patch.object(DBshoots, 'insert_original_image', side_effect=store))
        self.patches.enter_context(patch.object(DBshoots, 'clear_original_image', side_effect=remove))
        self.patches.enter_context(patch.object(DBshoots, 'get_shoot',
                                               side_effect=lambda cursor, owner, slug, lock=False: self.shoot if owner == '42' else None))
        self.archive.side_effect = capture_archive
        client = TestClient(app, headers={'Authorization': 'Bearer ' + 'A' * 48, 'X-AWIM-Owner': '42'})
        url = '/v1/shoots/night-sky/photos/9'

        def jpeg_at(capture_time):
            contents = BytesIO()
            exif = Image.Exif()
            exif[0x8769] = {0x9003: capture_time, 0x9011: '-05:00'}
            Image.new('RGB', (600, 400)).save(contents, format='JPEG', exif=exif)
            return contents.getvalue()

        jpeg = jpeg_at('2026:12:18 17:12:00')
        uploaded = client.put(f'{url}/original-image', files={'image': ('original.JPEG', jpeg, 'image/jpeg')})
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        self.assertEqual(uploaded.json()['originalImages'], [{'originalId': 1, 'filename': 'original.JPEG'}])
        self.assertEqual(uploaded.json()['metadataScan']['captureTime'], '2026-12-18T22:12:00Z')
        retry = client.put(f'{url}/original-image', files={'image': ('original.JPEG', jpeg, 'image/jpeg')})
        self.assertEqual(retry.json()['originalImages'], uploaded.json()['originalImages'])
        second = client.put(f'{url}/original-image', files={
            'image': ('second.jpg', jpeg_at('2026:12:18 17:13:00'), 'image/jpeg'),
        })
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(len(second.json()['originalImages']), 2)
        self.assertEqual(len(objects), 2)
        self.assertEqual(r2.put_object.call_count, 2)
        self.assertEqual(originals[1]['R2Bucket'], bucket)
        flat = json.loads(self.photo['SourceImageMetadata'])
        self.assertEqual(flat['filename'], 'hdr.png')
        self.assertEqual(flat['originals.1.filename'], 'original.JPEG')
        self.assertEqual(flat['originals.2.filename'], 'second.jpg')
        self.assertTrue(all(not isinstance(value, (list, dict)) for value in flat.values()))

        original_url = f'{url}/original-images/1'
        denied = client.get(original_url, headers={'X-AWIM-Owner': '43'})
        self.assertEqual(denied.status_code, 404)
        downloaded = client.get(original_url)
        self.assertEqual(downloaded.content, jpeg)
        self.assertIn('attachment;', downloaded.headers['content-disposition'])
        key = 'originals.1.exif.Exif.Photo.DateTimeOriginal'
        flat[key] = 'old scan'
        self.photo['SourceImageMetadata'] = json.dumps(flat)
        scan = client.post(f'{original_url}/metadata-scan', json={})
        self.assertEqual(scan.status_code, 200, scan.text)
        self.assertEqual(json.loads(self.photo['SourceImageMetadata'])[key], 'old scan')
        scan = client.post(f'{original_url}/metadata-scan', json={'replaceSourceMetadata': True})
        self.assertEqual(scan.status_code, 200, scan.text)
        self.assertEqual(json.loads(self.photo['SourceImageMetadata'])[key], '2026:12:18 17:12:00')

        self.shoot['CameraCalibrationID'] = 21
        exported = BytesIO()
        Image.new('RGB', (300, 200)).save(exported, format='PNG')
        exported.seek(0)
        with patch('shoot_api.camera.astropytools.AzArts_to_RADecs', side_effect=lambda location, moment, grid: grid):
            tagged = finalize_photo('night-sky', 9, '42', UploadFile(exported, filename='hdr.png'), confirm_match=True, file_id=685)
        self.assertEqual(tagged['uploadedFilename'], 'hdr.png')
        self.assertEqual(tagged['awimTag']['awim Capture Moment'], '2026-12-18T22:12:00Z')
        self.assertTrue(tagged['awimTag']['awim Capture Moment Source'].startswith('Original JPEG'))
        self.assertEqual(self.cursor.execute.call_args.args[1][1], '2026-12-18 22:12:00')

        clock_key = 'clock/9/' + 'a' * 64 + '.png'
        saved_tag = json.dumps(tagged['awimTag'])
        self.photo.update(Basename=tagged['basename'], UploadedFilename=tagged['uploadedFilename'],
                          awimTag=saved_tag, ClockImageObjectKey=clock_key)
        self.cursor.execute.reset_mock()
        late = client.put(f'{url}/original-image', files={
            'image': ('after-finalization.jpg', jpeg_at('2026:12:18 17:14:00'), 'image/jpeg'),
        })
        self.assertEqual(late.status_code, 200, late.text)
        self.assertEqual(late.json()['basename'], tagged['basename'])
        self.assertEqual(late.json()['originalImages'][-1], {'originalId': 3, 'filename': 'after-finalization.jpg'})
        self.assertEqual(self.photo['awimTag'], saved_tag)
        self.assertEqual(self.photo['ClockImageObjectKey'], clock_key)
        self.assertEqual(json.loads(self.photo['SourceImageMetadata'])['originals.3.filename'], 'after-finalization.jpg')
        self.cursor.execute.assert_not_called()

        removed = client.delete(original_url)
        self.assertEqual(removed.json()['originalImages'], [
            {'originalId': 2, 'filename': 'second.jpg'}, {'originalId': 3, 'filename': 'after-finalization.jpg'},
        ])
        flat = json.loads(self.photo['SourceImageMetadata'])
        self.assertNotIn('originals.1.filename', flat)
        self.assertEqual(flat['originals.2.filename'], 'second.jpg')
        self.assertEqual(flat['filename'], 'hdr.png')
        self.assertEqual(len(objects), 2)
        self.assertIn(originals[2]['StorageKey'], objects)

    def test_new_calibration_saves_awim_object_without_an_agent_file(self):
        app = FastAPI()
        app.include_router(calibrations_router)
        self.patches.enter_context(patch.dict('os.environ', {'AWIM_ADMIN_TOKEN': 'A' * 48}))
        client = TestClient(app, headers={'Authorization': 'Bearer ' + 'A' * 48, 'X-AWIM-Owner': '42'})
        asset = {'bucket': 'clock', 'storageKey': 'calibrations/42/' + 'a' * 64 + '.jpg',
                 'contentType': 'image/jpeg', 'byteSize': 5, 'sha256': 'a' * 64}
        saved = {'calibration_id': 3, 'AgentFileID': None, 'ImageStorage': json.dumps(asset),
                 'ImageFilename': '0001.jpg', 'ImageWidth': 300, 'ImageHeight': 200, 'CameraName': 'Camera',
                 'LensName': 'Lens', 'FocalLengthMm': 20, 'DistanceCm': 500, 'Quadrant': 'RB',
                 'Points': json.dumps({'version': 1, 'targetPixel': [150.0, 100.0], 'points': []}),
                 'awimTag': json.dumps(self.calibration)}
        writer = self.patches.enter_context(patch.object(DBsqlstatements, 'save_camera_calibration', return_value=saved))
        storage = self.patches.enter_context(patch.object(original_images, 'store_asset', return_value=asset))
        self.patches.enter_context(patch('shoot_api.camera.generate_camera_AWIM_from_json', return_value=(self.calibration, {})))
        measurements = {'version': 1, 'targetPixel': [150, 100], 'imageSize': [300, 200], 'points': [],
                        'cameraName': 'Camera', 'lensName': 'Lens', 'focalLengthMm': 20, 'distanceCm': 500, 'quadrant': 'RB'}
        image = self.image(300, 200).file.read()
        response = client.put('/v1/calibrations/4bf34cbd-5598-4bf9-ae95-f9a095067fb0',
                              files={'image': ('0001.jpg', image, 'image/jpeg')},
                              data={'measurements': json.dumps(measurements)})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['calibrationId'], 3)
        self.assertEqual(storage.call_args.args[1:], ('calibrations', 42, 'image/jpeg'))
        self.assertIsNone(writer.call_args.args[3])
        self.assertEqual(json.loads(writer.call_args.args[-1]), asset)

    def test_transparency_finalization_links_the_verified_clock_image(self):
        app = FastAPI()
        app.include_router(router)
        self.patches.enter_context(patch.dict('os.environ', {'AWIM_ADMIN_TOKEN': 'A' * 48}))
        client = TestClient(app, headers={'Authorization': 'Bearer ' + 'A' * 48, 'X-AWIM-Owner': '42'})
        url = '/v1/shoots/night-sky/photos/9'
        contents = BytesIO()
        Image.new('RGBA', (300, 200)).save(contents, format='PNG')
        png = contents.getvalue()
        filename = 'hdr.png'
        digest = sha256(png).hexdigest()
        seen = []
        r2 = Mock()
        objects = {}

        def put_object(**values):
            self.assertEqual(values['Body'].read(), png)
            objects[values['Key']] = {
                'ContentLength': values['ContentLength'], 'ContentType': values['ContentType'],
                'Metadata': values['Metadata'], 'ETag': 'example',
            }
            seen.append(values['Key'])

        def head_object(Bucket, Key):
            if Key not in objects:
                raise ClientError({'ResponseMetadata': {'HTTPStatusCode': 404}, 'Error': {'Code': '404'}}, 'HeadObject')
            return objects[Key]

        def copy_object(**values):
            self.assertEqual(values['CopySourceIfMatch'], 'example')
            objects[values['Key']] = dict(objects[values['CopySource']['Key']])
            seen.append(values['Key'])

        r2.put_object.side_effect = put_object
        r2.head_object.side_effect = head_object
        r2.copy_object.side_effect = copy_object
        r2.get_object.side_effect = lambda Bucket, Key: {**head_object(Bucket, Key), 'Body': BytesIO(png)}
        self.patches.enter_context(patch.object(original_images, 'clock_r2', return_value=('clock', r2)))

        def set_selected(cursor, photo_id, image):
            reference = json.loads(self.photo['CameraReference'])
            reference['selectedImage'] = image
            self.photo['CameraReference'] = json.dumps(reference)

        def set_clock_key(cursor, photo_id, key):
            self.photo['ClockImageObjectKey'] = key

        self.patches.enter_context(patch.object(DBshoots, 'set_selected_image', side_effect=set_selected))
        self.patches.enter_context(patch.object(DBshoots, 'set_clock_image', side_effect=set_clock_key))
        self.shoot['CameraCalibrationID'] = 21
        file = lambda: {'image': (filename, png, 'image/png')}
        upload = client.put(f'{url}/transparency', files=file())
        self.assertEqual(upload.status_code, 200, upload.text)
        self.assertEqual(upload.json()['selectedImage']['storageKey'], f'transparencies/9/{digest}.png')
        self.assertNotIn('fileId', upload.json()['selectedImage'])
        self.assertIsNone(self.photo.get('ClockImageObjectKey'))

        with patch('shoot_api.camera.astropytools.AzArts_to_RADecs', side_effect=lambda location, moment, grid: grid):
            finalized = client.post(f'{url}/transparency-finalize', json={
                'calibrationId': 21, 'cameraCaptureUtc': '2026-12-18T22:12:00Z',
            })
        self.assertEqual(finalized.status_code, 200, finalized.text)
        self.assertEqual(self.photo['ClockImageObjectKey'], f'clock/9/{digest}.png')
        self.assertEqual(seen, [f'transparencies/9/{digest}.png', f'clock/9/{digest}.png'])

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
