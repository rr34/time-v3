"""Run with PYTHONPATH=awim awim/.venv/bin/python -m unittest discover -s awim/tests."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd
from PIL import Image

from core import camera


EXAMPLE = Path(__file__).resolve().parents[1] / 'docs-example-files'
JPG = EXAMPLE / 'calimage-Sony-20mm.jpg'
XLSX = EXAMPLE / 'calspreadsheet-Sony-20mm.xlsx'


class CameraCalibrationTest(unittest.TestCase):
    def test_json_preserves_the_sony_fit(self):
        sheet = pd.read_excel(XLSX)
        points = {}
        for row in sheet[sheet['type'] == 'ref_point'].itertuples():
            if row.misc == 'image_center':
                continue
            board = (row.x_cm, row.y_cm)
            pixel = None if pd.isna(row.x_rec) else (row.x_rec, row.y_rec)
            if pixel is not None or board not in points:
                points[board] = pixel
        inputs = {
            'version': 1, 'cameraName': 'Sony a7 iii', 'lensName': 'Sony 20mm',
            'focalLengthMm': 20, 'distanceCm': 234, 'quadrant': 'LB',
            'imageSize': (6000, 3376), 'targetPixel': (2993, 1698),
            'points': [{'boardCm': board, 'pixel': pixel} for board, pixel in points.items()],
        }

        def remap(transform_pixel, transform_board, **overrides):
            return {
                **inputs, **overrides, 'targetPixel': transform_pixel(inputs['targetPixel']),
                'points': [{'boardCm': transform_board(board),
                            'pixel': transform_pixel(pixel) if pixel is not None else None}
                           for board, pixel in points.items()],
            }

        with patch.object(pd.DataFrame, 'to_csv'), np.errstate(invalid='ignore'):
            expected, _ = camera.generate_camera_AWIM_from_calibration(JPG, XLSX)
            actual, _ = camera.generate_camera_AWIM_from_json(JPG, inputs)
            self.assertEqual(actual, expected)

            for quadrant, mx, my in [('LT', 1, -1), ('RB', -1, 1), ('RT', -1, -1)]:
                with self.subTest(quadrant=quadrant):
                    mirrored = remap(
                        lambda px: (px[0] if mx == 1 else 5999 - px[0], px[1] if my == 1 else 3375 - px[1]),
                        lambda cm: (cm[0] * mx, cm[1] * my),
                        quadrant=quadrant,
                    )
                    tag, _ = camera.generate_camera_AWIM_from_json(JPG, mirrored)
                    self.assertEqual(tag, actual)

            with TemporaryDirectory() as directory:
                full_jpg = Path(directory) / 'full.jpg'
                Image.new('RGB', (6000, 4000)).save(full_jpg)
                full = remap(lambda px: (px[0], px[1] + 312), lambda cm: cm, imageSize=(6000, 4000))
                tag, _ = camera.generate_camera_AWIM_from_json(full_jpg, full)
                self.assertEqual(tag['awim Ref Image Size in Pixels'], [6000, 4000])
                self.assertEqual(tag['awim Ref Pixel'], [2999.5, 1999.5])
                for key in actual:
                    if key.endswith('_coeffs'):
                        np.testing.assert_allclose(tag[key], actual[key], rtol=1e-9, atol=1e-11)
