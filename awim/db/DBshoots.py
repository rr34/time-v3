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
SELECT s.*, g.GroupName, l.loc_id, l.LocationName, l.CenterLatitude, l.CenterLongitude
FROM awim_shoots s
JOIN photos_groups g ON g.group_id = s.GroupID AND g.GroupType = 'batch'
LEFT JOIN locations l ON l.loc_id = s.LocationID
WHERE s.OwnerKey = ? AND s.ShootSlug = ?
""" + (" FOR UPDATE" if lock else ""), (owner, slug))
    return cursor.fetchone()


def create_shoot(cursor, owner, slug, name, prefix, digits, suffix, bracket_size, camera_time_error, tz_offset):
    cursor.execute("INSERT INTO photos_groups (GroupName, GroupType) VALUES (?, 'batch')", (name,))
    group_id = cursor.lastrowid
    cursor.execute("""
INSERT INTO awim_shoots
    (GroupID, OwnerKey, ShootSlug, FilenamePrefix, FrameDigits, FilenameSuffix, DefaultBracketSize, CamTimeError, TZOffset)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
""", (group_id, owner, slug, prefix, digits, suffix, bracket_size, camera_time_error, tz_offset))
    return get_shoot(cursor, owner, slug)


def photos(cursor, group_id):
    cursor.execute("""
SELECT p.*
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
    cursor.execute("""
SELECT p.* FROM photos_awim p
JOIN photos_groups_join pg ON pg.PhotoID = p.photo_id
WHERE pg.GroupID = ? AND p.photo_id = ?
FOR UPDATE
""", (group_id, photo_id))
    return cursor.fetchone()


def list_shoots(cursor, owner):
    cursor.execute("""
SELECT s.ShootSlug AS slug, g.GroupName AS name FROM awim_shoots s
JOIN photos_groups g ON g.group_id = s.GroupID AND g.GroupType = 'batch'
WHERE s.OwnerKey = ? ORDER BY s.GroupID DESC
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


def set_shoot_location(cursor, group_id, location_id):
    cursor.execute("UPDATE awim_shoots SET LocationID = ? WHERE GroupID = ?", (location_id, group_id))
    cursor.execute("""
SELECT p.photo_id, p.Latitude, p.Longitude
FROM photos_groups_join pg JOIN photos_awim p ON p.photo_id = pg.PhotoID
WHERE pg.GroupID = ? ORDER BY p.photo_id FOR UPDATE
""", (group_id,))
    return cursor.fetchall()
