"""Persistence for Agent-managed AWIM batches."""
from contextlib import contextmanager
import json

from db import DBfunctions


@contextmanager
def transaction():
    with DBfunctions.connect() as connection:
        try:
            with connection.cursor(dictionary=True) as cursor:
                yield cursor
            connection.commit()
        except BaseException:
            connection.rollback()
            raise


def get_shoot(cursor, owner, slug, lock=False):
    cursor.execute("""
SELECT g.*, g.group_id AS GroupID, g.GroupSlug AS ShootSlug
FROM photos_groups g
WHERE g.GroupType = 'batch' AND g.OwnerKey = ? AND g.GroupSlug = ?
""" + (" FOR UPDATE" if lock else ""), (owner, slug))
    return cursor.fetchone()


def create_shoot(cursor, owner, slug, name, prefix, digits, suffix, bracket_size, clock_settings):
    cursor.execute("""
INSERT INTO photos_groups
    (GroupName, GroupType, GroupSlug, OwnerKey, FilenamePrefix, FrameDigits, FilenameSuffix,
     DefaultBracketSize, CamTimeError, TZOffset)
VALUES (?, 'batch', ?, ?, ?, ?, ?, ?, ?, ?)
""", (name, slug, owner, prefix, digits, suffix, bracket_size,
      clock_settings["CamTimeError"], clock_settings["TZOffset"]))
    return get_shoot(cursor, owner, slug)


def update_shoot_settings(cursor, group_id, settings):
    if settings:
        assignments = ", ".join(f"{column} = ?" for column in settings)
        cursor.execute(f"UPDATE photos_groups SET {assignments} WHERE group_id = ?", (*settings.values(), group_id))


def save_missing_filename_formats(cursor, group_id, filename_format):
    cursor.execute("""
UPDATE photos_awim p
JOIN photos_groups_join pg ON pg.PhotoID = p.photo_id
SET p.CameraReference = JSON_COMPACT(JSON_SET(p.CameraReference, '$.filenameFormat', JSON_EXTRACT(?, '$')))
WHERE pg.GroupID = ? AND p.CaptureRequestID IS NOT NULL AND NULLIF(p.Basename, '') IS NULL
AND JSON_CONTAINS_PATH(p.CameraReference, 'one', '$.filenameFormat') = 0
""", (json.dumps(filename_format, ensure_ascii=False), group_id))


ORIGINAL_IMAGES_SELECT = """
(SELECT JSON_ARRAYAGG(JSON_OBJECT('originalId', oi.original_id, 'filename', oi.Filename) ORDER BY oi.original_id)
 FROM photo_original_images oi WHERE oi.PhotoID = p.photo_id) AS OriginalImages
"""


def photos(cursor, group_id, measurement_fields):
    # Keep the source image archive out of batch reads. Measurement names
    # come from the server-owned Measurements model.
    measurements = ", ".join(f"p.`{field}`" for field in measurement_fields)
    cursor.execute(f"""
SELECT p.photo_id, p.CaptureRequestID, p.MomentPhoneRecorded, p.CameraReference, p.Basename,
       p.UploadedFilename, p.CameraCalibrationID, p.LocationID, p.DistanceFromCenter,
       {ORIGINAL_IMAGES_SELECT}, {measurements}
FROM photos_groups_join pg
JOIN photos_awim p ON p.photo_id = pg.PhotoID
WHERE pg.GroupID = ? AND p.CaptureRequestID IS NOT NULL ORDER BY p.photo_id
""", (group_id,))
    return cursor.fetchall()


def insert_photo(cursor, group_id, request_id, recorded_at, reference, fields):
    # Field names come from the server-side PhotoMeasurements model.
    columns = ", ".join(fields)
    parameters = (request_id, recorded_at, json.dumps(reference), *fields.values())
    placeholders = ", ".join("?" for _ in parameters)
    cursor.execute(f"""
INSERT INTO photos_awim (CaptureRequestID, MomentPhoneRecorded, CameraReference, {columns})
VALUES ({placeholders})
""", parameters)
    photo_id = cursor.lastrowid
    cursor.execute("INSERT INTO photos_groups_join (GroupID, PhotoID) VALUES (?, ?)", (group_id, photo_id))
    return photo_id


def photo_for_tagging(cursor, group_id, photo_id):
    cursor.execute(f"""
SELECT p.*, {ORIGINAL_IMAGES_SELECT} FROM photos_awim p
JOIN photos_groups_join pg ON pg.PhotoID = p.photo_id
WHERE pg.GroupID = ? AND p.photo_id = ?
FOR UPDATE
""", (group_id, photo_id))
    return cursor.fetchone()


def list_shoots(cursor, owner):
    cursor.execute("""
SELECT GroupSlug AS slug, GroupName AS name FROM photos_groups
WHERE GroupType = 'batch' AND OwnerKey = ? ORDER BY group_id DESC
""", (owner,))
    return cursor.fetchall()


def update_measurements(cursor, photo_id, fields):
    if fields:
        assignments = ", ".join(f"{column} = ?" for column in fields)
        cursor.execute(f"UPDATE photos_awim SET {assignments} WHERE photo_id = ?", (*fields.values(), photo_id))


def town_squares(cursor):
    cursor.execute("""
SELECT loc_id, LocationName, CenterLatitude, CenterLongitude
FROM locations
WHERE LocationType = 'town_square' AND CenterLatitude IS NOT NULL AND CenterLongitude IS NOT NULL
ORDER BY LocationName, loc_id
""")
    return cursor.fetchall()


def location_center(cursor, location_id):
    cursor.execute("""
SELECT loc_id, LocationName, LocationType, CenterLatitude, CenterLongitude
FROM locations WHERE loc_id = ?
""", (location_id,))
    return cursor.fetchone()


def photos_for_bulk_edit(cursor, group_id):
    cursor.execute("""
SELECT p.photo_id, p.Latitude, p.Longitude
FROM photos_groups_join pg JOIN photos_awim p ON p.photo_id = pg.PhotoID
WHERE pg.GroupID = ? ORDER BY p.photo_id FOR UPDATE
""", (group_id,))
    return cursor.fetchall()


def set_selected_image(cursor, photo_id, selection):
    cursor.execute("""
UPDATE photos_awim
SET CameraReference = JSON_COMPACT(JSON_SET(CameraReference, '$.selectedImage', JSON_EXTRACT(?, '$')))
WHERE photo_id = ?
""", (json.dumps(selection, ensure_ascii=False), photo_id))


def clear_selected_image(cursor, photo_id):
    cursor.execute("""
UPDATE photos_awim
SET CameraReference = JSON_COMPACT(JSON_REMOVE(CameraReference, '$.selectedImage'))
WHERE photo_id = ?
""", (photo_id,))


def original_image(cursor, photo_id, original_id):
    cursor.execute("SELECT * FROM photo_original_images WHERE PhotoID = ? AND original_id = ?", (photo_id, original_id))
    return cursor.fetchone()


def matching_original_image(cursor, photo_id, digest):
    cursor.execute("SELECT * FROM photo_original_images WHERE PhotoID = ? AND ContentSha256 = ?", (photo_id, digest))
    return cursor.fetchone()


def insert_original_image(cursor, photo_id, filename, bucket, storage_key, digest):
    cursor.execute("""
INSERT INTO photo_original_images (PhotoID, Filename, R2Bucket, StorageKey, ContentSha256)
VALUES (?, ?, ?, ?, ?)
""", (photo_id, filename, bucket, storage_key, digest))
    return cursor.lastrowid


def set_original_storage(cursor, photo_id, original_id, bucket, storage_key):
    cursor.execute("UPDATE photo_original_images SET R2Bucket = ?, StorageKey = ? WHERE PhotoID = ? AND original_id = ?",
                   (bucket, storage_key, photo_id, original_id))


def clear_original_image(cursor, photo_id, original_id):
    cursor.execute("DELETE FROM photo_original_images WHERE PhotoID = ? AND original_id = ?", (photo_id, original_id))


def save_source_image_metadata(cursor, photo_id, metadata):
    cursor.execute("UPDATE photos_awim SET SourceImageMetadata = ? WHERE photo_id = ?", (metadata, photo_id))


def set_clock_image(cursor, photo_id, key):
    cursor.execute("UPDATE photos_awim SET ClockImageObjectKey = ? WHERE photo_id = ?", (key, photo_id))


def agent_file_in_use(cursor, file_id):
    cursor.execute("""
SELECT EXISTS(SELECT 1 FROM photos_awim WHERE JSON_VALUE(CameraReference, '$.selectedImage.fileId') = ?)
    OR EXISTS(SELECT 1 FROM camera_calibrations WHERE AgentFileID = ?) AS in_use
""", (file_id, file_id))
    return cursor.fetchone()["in_use"]
