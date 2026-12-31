from contextlib import nullcontext
from unittest import TestCase
from unittest.mock import Mock, patch

from fastapi import HTTPException

from shoot_api import (
    DBshoots, DirectAzimuthReading, ReferenceAzimuthReading, ReferenceOffset,
    apply_reference_offset, capture_azimuth,
)


class ReferenceAzimuthTest(TestCase):
    def test_known_offset_resolves_snap_and_azimuth(self):
        fields = capture_azimuth(ReferenceAzimuthReading(kind="reference", bearing=357, offset=87, rotation=8.25))
        self.assertIsNone(fields["AzRefObj_GuessAz"])
        self.assertEqual(fields["AzRefObj_OneSideActualAz"], 87)
        self.assertEqual(fields["AzRefObj_SnappedAz"], 357)
        self.assertEqual(fields["Azimuth"], 5.25)

    def test_unknown_offset_keeps_compass_direction_and_signed_movement(self):
        fields = capture_azimuth(ReferenceAzimuthReading(kind="reference", bearing=315, offset=None, rotation=-14))
        self.assertEqual(fields["AzRefObj_GuessAz"], 315)
        self.assertEqual((fields["RefTripodDirectionPivoted"], fields["RefTripod_AfterPivot"]), ("left", 14))
        for field in ("AzRefObj_OneSideActualAz", "AzRefObj_SnappedAz", "Azimuth"):
            self.assertIsNone(fields[field])
        with self.assertRaisesRegex(HTTPException, "cardinal"):
            capture_azimuth(ReferenceAzimuthReading(kind="reference", bearing=317, offset=None, rotation=0))

    def test_direct_angle_retains_direct_source(self):
        fields = capture_azimuth(DirectAzimuthReading(kind="direct", angle=18))
        self.assertEqual(fields["AzSource"], "user_direct_entry")
        self.assertEqual(fields["Azimuth"], 18)
        self.assertIsNone(fields["AzRefObj_SnappedAz"])

    def test_offset_resolves_only_pending_matching_reference_photos_and_can_retry(self):
        cursor = Mock()
        fields = capture_azimuth(ReferenceAzimuthReading(kind="reference", bearing=0, offset=None, rotation=-9))
        first = dict(fields, photo_id=1, Basename=None, AzRefObj_Name="Library")
        second = dict(first, photo_id=2, AzRefObj_Shape="triangle", AzRefObj_GuessAz=135, RefTripodDirectionPivoted="right")
        other = dict(first, photo_id=3, AzRefObj_Name="Town Hall")
        finalized = dict(first, photo_id=4, Basename="0004")
        direct = dict(first, photo_id=5, AzSource="user_direct_entry")
        rows = [first, second, other, finalized, direct]
        def update(_, photo_id, values):
            rows[photo_id - 1].update(values)
        with (
            patch.object(DBshoots, "transaction", return_value=nullcontext(cursor)),
            patch("shoot_api.require_shoot", return_value={"GroupID": 8}) as require_shoot,
            patch("shoot_api.batch_photos", return_value=rows),
            patch("shoot_api.shoot_response"),
            patch.object(DBshoots, "update_measurements", side_effect=update) as write,
        ):
            result = apply_reference_offset("night", 1, ReferenceOffset(offset=3), "42")
            self.assertEqual(result["updatedCount"], 2)
            require_shoot.assert_called_once_with(cursor, "42", "night", lock=True)
            self.assertEqual((first["AzRefObj_SnappedAz"], first["Azimuth"]), (3, 354))
            self.assertEqual((second["AzRefObj_SnappedAz"], second["Azimuth"]), (123, 132))
            result = apply_reference_offset("night", 1, ReferenceOffset(offset=3), "42")
            self.assertEqual(result["updatedCount"], 0)
            self.assertEqual(write.call_count, 2)
