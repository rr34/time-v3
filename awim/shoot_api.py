"""Authenticated AWIM capture and review for the Time V3 Agent backend."""
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from decimal import Decimal
from hmac import compare_digest
import json
import logging
import os
from pathlib import Path
from shutil import copyfileobj
import re
from tempfile import TemporaryDirectory
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID

import mariadb
from PIL import Image
from PIL.Image import DecompressionBombError
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, field_validator

from starlette.background import BackgroundTask

from core import camera, formatters, metadata_tools, original_images
from core.geography import haversine_m
from db import DBshoots, DBsqlstatements

router = APIRouter(prefix="/v1/shoots", tags=["AWIM capture"])
locations_router = APIRouter(prefix="/v1/locations", tags=["AWIM capture"])
calibrations_router = APIRouter(prefix="/v1/calibrations", tags=["AWIM calibration"])
bearer = HTTPBearer(auto_error=False)
logger = logging.getLogger(__name__)
CalibrationId = Annotated[int, Field(gt=0, le=9007199254740991)]
Slug = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{0,99}$")]
Frame = Annotated[str, Field(pattern=r"^[0-9]{1,12}$")]
ShortText = Annotated[str, Field(max_length=100)]
ShootName = Annotated[str, Field(min_length=1, max_length=256)]
FilenamePart = Annotated[str, Field(max_length=100, pattern=r"^[^/\\]*$")]
FrameDigits = Annotated[int, Field(ge=1, le=12)]
BracketSize = Annotated[int, Field(ge=1, le=999)]
SHOOT_COLUMNS = {
    "name": "GroupName", "filenamePrefix": "FilenamePrefix", "frameDigits": "FrameDigits",
    "filenameSuffix": "FilenameSuffix", "defaultBracketSize": "DefaultBracketSize",
}


def agent_owner(
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    owner: Annotated[str | None, Header(alias="X-AWIM-Owner", max_length=100)] = None,
):
    token = os.getenv("AWIM_ADMIN_TOKEN", "")
    if not re.fullmatch(r"[A-Za-z0-9]{48,128}", token):
        raise HTTPException(503, "AWIM administration is disabled")
    if not auth or not compare_digest(auth.credentials.encode(), token.encode()):
        raise HTTPException(401, "Invalid service credential", headers={"WWW-Authenticate": "Bearer"})
    if not owner or not owner.strip():
        raise HTTPException(400, "X-AWIM-Owner is required")
    return owner


Owner = Annotated[str, Depends(agent_owner)]


def camera_calibration_owner(owner: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]{0,19}", owner) or int(owner) > 2**64 - 1:
        raise HTTPException(400, "Camera calibration requires a Time V3 person ID")
    return int(owner)


@calibrations_router.get("")
def list_calibrations(owner: Owner):
    with DBshoots.transaction() as cursor:
        return DBsqlstatements.list_camera_calibrations(cursor, camera_calibration_owner(owner))


@calibrations_router.get("/{calibration_id}")
def saved_calibration(owner: Owner, calibration_id: CalibrationId):
    owner_id = camera_calibration_owner(owner)
    with DBshoots.transaction() as cursor:
        saved = DBsqlstatements.get_camera_calibration(cursor, owner_id, calibration_id)
    if saved is None:
        raise HTTPException(404, "Camera calibration not found")

    return {
        "calibrationId": calibration_id,
        "fileId": saved["AgentFileID"],
        "storedInAwim": bool(saved["ImageStorage"]),
        "transferFileId": (json.loads(saved["ImageStorage"]).get("transferFileId") if saved["ImageStorage"] else None),
        "filename": saved["ImageFilename"],
        "measurements": {
            **json.loads(saved["Points"]),
            "cameraName": saved["CameraName"],
            "lensName": saved["LensName"],
            "focalLengthMm": saved["FocalLengthMm"],
            "distanceCm": saved["DistanceCm"],
            "quadrant": saved["Quadrant"],
            "imageSize": [saved["ImageWidth"], saved["ImageHeight"]],
        },
        "awimTag": json.loads(saved["awimTag"]),
    }


@calibrations_router.post("/fit")
def preview_calibration(
    owner: Owner, image: Annotated[UploadFile, File()], measurements: Annotated[str, Form()],
    file_id: Annotated[int | None, Form(gt=0, le=9007199254740991)] = None,
):
    return _fit_calibration(camera_calibration_owner(owner), image, measurements, file_id)


@calibrations_router.put("/{save_request_id}")
def save_calibration(
    owner: Owner, save_request_id: UUID, image: Annotated[UploadFile, File()],
    measurements: Annotated[str, Form()], file_id: Annotated[int | None, Form(gt=0, le=9007199254740991)] = None,
):
    return _fit_calibration(camera_calibration_owner(owner), image, measurements, file_id, save_request_id)


def _fit_calibration(owner_id, image, measurements, file_id, save_request_id=None):
    filename = image.filename or ""
    if len(filename) > 255 or not re.fullmatch(r"[^/\\\x00-\x1f\x7f]+\.jpe?g", filename, re.IGNORECASE):
        raise HTTPException(415, "Choose a JPG calibration photo")
    if len(measurements) > 1_000_000:
        raise HTTPException(413, "Calibration measurements are too large")
    try:
        inputs = camera.CalibrationMeasurements.model_validate_json(measurements)
    except ValidationError as error:
        raise HTTPException(422, error.errors(include_input=False, include_context=False, include_url=False)) from None
    if image.size is not None and image.size > 100 * 1024 * 1024:
        raise HTTPException(413, "Image exceeds 100 MiB")
    projected_points = [None] * len(inputs.points)
    with TemporaryDirectory(prefix="awim-calibration-") as directory:
        path = Path(directory) / "calibration.jpg"
        with path.open("wb") as output:
            size = 0
            while chunk := image.file.read(1024 * 1024):
                size += len(chunk)
                if size > 100 * 1024 * 1024:
                    raise HTTPException(413, "Image exceeds 100 MiB")
                output.write(chunk)
        try:
            tag, _ = camera.generate_camera_AWIM_from_json(path, inputs, projected_points=projected_points)
            serialized_tag = json.dumps(tag, allow_nan=False)
        except (ValueError, OSError, ArithmeticError, RuntimeError, DecompressionBombError) as error:
            raise HTTPException(422, f"Unable to calibrate image: {error}") from None
        asset = None
        if save_request_id is not None and file_id is None:
            try:
                asset = original_images.store_asset(path, "calibrations", owner_id, "image/jpeg")
            except original_images.STORAGE_ERRORS as error:
                raise media_storage_error("save calibration image", error) from None

    calibration_id = None
    if save_request_id is not None:
        request_id = str(save_request_id)
        points = json.dumps({
            "version": inputs.version, "targetPixel": inputs.targetPixel,
            "points": [point.model_dump(mode="json") for point in inputs.points],
        }, allow_nan=False)
        with DBshoots.transaction() as cursor:
            saved = DBsqlstatements.save_camera_calibration(
                cursor, owner_id, request_id, file_id, filename, inputs, points, serialized_tag,
                json.dumps(asset) if asset else None,
            )
            if (saved is None or saved["AgentFileID"] != file_id or json.loads(saved["ImageStorage"] or "null") != asset or saved["Points"] != points
                or saved["CameraName"] != inputs.cameraName or saved["LensName"] != inputs.lensName
                or saved["ImageFilename"] != filename or saved["FocalLengthMm"] != inputs.focalLengthMm
                or saved["DistanceCm"] != inputs.distanceCm or saved["Quadrant"] != inputs.quadrant
                or (saved["ImageWidth"], saved["ImageHeight"]) != inputs.imageSize):
                raise HTTPException(409, "This calibration save request ID was already used with different inputs")
            calibration_id = saved["calibration_id"]
            tag = json.loads(saved["awimTag"])
    return {"calibrationId": calibration_id, "awimTag": tag, "projectedPoints": projected_points}


@calibrations_router.get("/{calibration_id}/image")
def calibration_image(owner: Owner, calibration_id: CalibrationId):
    with DBshoots.transaction() as cursor:
        saved = DBsqlstatements.get_camera_calibration(cursor, camera_calibration_owner(owner), calibration_id)
        if not saved or not saved["ImageStorage"]:
            raise HTTPException(404, "No AWIM calibration image is attached.")
        return asset_response(json.loads(saved["ImageStorage"]))


def calibration_transfer_record(cursor, owner, calibration_id):
    cursor.execute("""
SELECT AgentFileID, ImageFilename, ImageStorage FROM camera_calibrations
WHERE OwnerPersonID = ? AND calibration_id = ? FOR UPDATE
""", (camera_calibration_owner(owner), calibration_id))
    saved = cursor.fetchone()
    if not saved:
        raise HTTPException(404, "Calibration not found.")
    return saved


@calibrations_router.put("/{calibration_id}/image-transfer")
def transfer_calibration_image(
    owner: Owner, calibration_id: CalibrationId, image: Annotated[UploadFile, File()],
    file_id: Annotated[int, Form(gt=0, le=9007199254740991)],
):
    filename = image.filename or ""
    image_stem(filename)
    with DBshoots.transaction() as cursor:
        saved = calibration_transfer_record(cursor, owner, calibration_id)
        if saved["AgentFileID"] != file_id or saved["ImageFilename"] != filename or saved["ImageStorage"]:
            raise HTTPException(409, "The calibration image changed. Reopen the calibration.")
        with local_capture_image(image) as path:
            try:
                with Image.open(path, formats=["JPEG"]) as jpeg:
                    jpeg.verify()
                asset = original_images.store_asset(path, "calibrations", camera_calibration_owner(owner), "image/jpeg")
            except original_images.STORAGE_ERRORS + (DecompressionBombError,) as error:
                raise media_storage_error("transfer calibration image", error) from None
        asset["transferFileId"] = file_id
        cursor.execute("UPDATE camera_calibrations SET ImageStorage = ?, AgentFileID = NULL WHERE calibration_id = ?",
                       (json.dumps(asset), calibration_id))
    return saved_calibration(owner, calibration_id)


@calibrations_router.get("/{calibration_id}/image-transfer")
def verify_calibration_transfer(owner: Owner, calibration_id: CalibrationId):
    with DBshoots.transaction() as cursor:
        saved = calibration_transfer_record(cursor, owner, calibration_id)
        asset = json.loads(saved["ImageStorage"] or "{}")
        file_id = asset.get("transferFileId")
        if not file_id:
            raise HTTPException(404, "No verified calibration transfer is pending.")
        try:
            original_images.verify_asset(asset)
        except original_images.STORAGE_ERRORS as error:
            raise media_storage_error("verify calibration transfer", error) from None
        return {"fileId": file_id, "sha256": asset["sha256"], "byteSize": asset["byteSize"],
                "canRemove": not DBshoots.agent_file_in_use(cursor, file_id)}


@calibrations_router.delete("/{calibration_id}/image-transfer")
def complete_calibration_transfer(owner: Owner, calibration_id: CalibrationId):
    with DBshoots.transaction() as cursor:
        saved = calibration_transfer_record(cursor, owner, calibration_id)
        asset = json.loads(saved["ImageStorage"] or "{}")
        if "transferFileId" in asset:
            asset.pop("transferFileId")
            cursor.execute("UPDATE camera_calibrations SET ImageStorage = ? WHERE calibration_id = ?",
                           (json.dumps(asset), calibration_id))
    return saved_calibration(owner, calibration_id)


class CaptureModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)


class ClockSettings(CaptureModel):
    CamTimeError: Annotated[int, Field(ge=-2147483648, le=2147483647)] | None = None
    TZOffset: Annotated[Decimal, Field(ge=-14, le=14, decimal_places=2)] | None = None


class Shoot(ClockSettings):
    slug: Slug
    name: ShootName
    filenamePrefix: FilenamePart = ""
    frameDigits: FrameDigits
    filenameSuffix: FilenamePart = ""
    defaultBracketSize: BracketSize = 1


class ShootPatch(ClockSettings):
    name: ShootName | None = None
    filenamePrefix: FilenamePart | None = None
    frameDigits: FrameDigits | None = None
    filenameSuffix: FilenamePart | None = None
    defaultBracketSize: BracketSize | None = None
    locationId: Annotated[int, Field(gt=0)] | None = None
    calibrationId: CalibrationId | None = None

    @field_validator(*SHOOT_COLUMNS)
    @classmethod
    def edits_cannot_be_null(cls, value):
        if value is None:
            raise ValueError("Omit unchanged shoot settings")
        return value


class Measurements(ClockSettings):
    SiteName: ShortText | None = None
    PointName: ShortText | None = None
    Description: Annotated[str, Field(max_length=10000)] | None = None
    Latitude: Annotated[float, Field(ge=-90, le=90)] | None = None
    Longitude: Annotated[float, Field(ge=-180, le=180)] | None = None
    PhotoMSL: Annotated[float, Field(ge=-12000, le=12000)] | None = None
    PhotoAGL: Annotated[float, Field(ge=-12000, le=12000)] | None = None
    TerrainElevation: Annotated[float, Field(ge=-12000, le=12000)] | None = None
    PhotoAGLDescription: Annotated[str, Field(max_length=10000)] | None = None
    AzSource: Literal["offset from reference object", "direct from user"] | None = None
    ArtSource: Literal["direct from user"] | None = None
    Azimuth: Annotated[float, Field(ge=0, lt=360)] | None = None
    Artifae: Annotated[float, Field(ge=-90, le=90)] | None = None
    AzRefObj_Name: ShortText | None = None
    AzRefObj_Shape: Literal["rectangle", "square", "line", "triangle", "pentagon", "lat long coordinates"] | None = None
    AzRefObj_GuessAz: Annotated[float, Field(ge=0, lt=360)] | None = None
    AzRefObj_OneSideActualAz: Annotated[float, Field(ge=0, lt=360)] | None = None
    AzRefObj_Pt1Latitude: Annotated[float, Field(ge=-90, le=90)] | None = None
    AzRefObj_Pt1Longitude: Annotated[float, Field(ge=-180, le=180)] | None = None
    AzRefObj_Pt2Latitude: Annotated[float, Field(ge=-90, le=90)] | None = None
    AzRefObj_Pt2Longitude: Annotated[float, Field(ge=-180, le=180)] | None = None
    RefTripodDirectionMoved: Literal["left", "right"] | None = None
    RefTripod1: Annotated[float, Field(ge=-9999999, le=9999999)] | None = None
    RefTripod2: Annotated[float, Field(ge=-9999999, le=9999999)] | None = None
    Orientation: Literal["landscape", "portrait", "square"] | None = None


def batch_photos(cursor, group_id):
    return DBshoots.photos(cursor, group_id, Measurements.model_fields)


class Capture(CaptureModel):
    requestId: UUID
    locationId: Annotated[int, Field(gt=0)] | None = None
    recordedAtUtc: AwareDatetime
    lastFrameId: Frame
    firstFrameId: Frame | None = None
    bracketSize: Annotated[int, Field(ge=1, le=999)] | None = None
    candidateImageStems: list[Annotated[str, Field(min_length=1, max_length=255, pattern=r"^[^/\\]+$")]] | None = Field(default=None, max_length=999)
    measurements: Measurements = Field(default_factory=Measurements)


class Match(CaptureModel):
    filename: Annotated[str, Field(min_length=1, max_length=255)]


class SelectedImage(Match):
    fileId: Annotated[int, Field(gt=0, le=9007199254740991)]


def require_shoot(cursor, owner, slug, lock=False):
    shoot = DBshoots.get_shoot(cursor, owner, slug, lock)
    if shoot is None:
        raise HTTPException(404, "Shoot not found")
    return shoot


def location_response(row):
    return dict(locationId=row["loc_id"], name=row["LocationName"],
                latitude=row["CenterLatitude"], longitude=row["CenterLongitude"])


def filename_format(shoot):
    return {"filenamePrefix": shoot["FilenamePrefix"], "frameDigits": shoot["FrameDigits"],
            "filenameSuffix": shoot["FilenameSuffix"]}


def shoot_response(shoot, rows):
    photos = [photo_response(row) for row in rows]
    digits = shoot["FrameDigits"]
    next_frame = None
    if photos:
        reference = photos[-1]["cameraReference"]
        next_frame_int = int(reference["lastFrameId"]) + shoot["DefaultBracketSize"]
        if next_frame_int < 10 ** digits:
            next_frame = str(next_frame_int).zfill(digits)
    return {
        "slug": shoot["ShootSlug"], "name": shoot["GroupName"],
        "filenamePrefix": shoot["FilenamePrefix"], "frameDigits": digits,
        "filenameSuffix": shoot["FilenameSuffix"], "defaultBracketSize": shoot["DefaultBracketSize"],
        "CamTimeError": shoot["CamTimeError"], "TZOffset": shoot["TZOffset"],
        "calibrationId": shoot["CameraCalibrationID"],
        "nextLastFrameId": next_frame, "photos": photos,
    }


def photo_response(row):
    timestamp = row["MomentPhoneRecorded"].replace(tzinfo=timezone.utc)
    reference = json.loads(row["CameraReference"])
    selected_image = reference.pop("selectedImage", None)
    originals = json.loads(row.get("OriginalImages") or "[]")
    return {
        "photoId": row["photo_id"], "requestId": row["CaptureRequestID"],
        "recordedAtUtc": timestamp, "cameraReference": reference, "selectedImage": selected_image,
        "originalImages": originals,
        "basename": row["Basename"], "uploadedFilename": row["UploadedFilename"],
        "calibrationId": row["CameraCalibrationID"],
        "measurements": {field: row.get(field) for field in Measurements.model_fields},
        "locationId": row["LocationID"], "distanceFromCenter": row["DistanceFromCenter"],
    }


@router.put("/{slug}")
def put_shoot(slug: Slug, payload: Shoot, owner: Owner):
    if slug != payload.slug:
        raise HTTPException(422, "Path and body shoot slugs must match")
    try:
        with DBshoots.transaction() as cursor:
            shoot = DBshoots.get_shoot(cursor, owner, slug)
            if shoot is None:
                shoot = DBshoots.create_shoot(
                    cursor, owner, slug, payload.name, payload.filenamePrefix,
                    payload.frameDigits, payload.filenameSuffix, payload.defaultBracketSize,
                    {"CamTimeError": payload.CamTimeError, "TZOffset": payload.TZOffset},
                )
            return checked_shoot_response(shoot, payload, batch_photos(cursor, shoot["GroupID"]))
    except mariadb.IntegrityError:
        with DBshoots.transaction() as cursor:
            shoot = require_shoot(cursor, owner, slug)
            return checked_shoot_response(shoot, payload, batch_photos(cursor, shoot["GroupID"]))


def checked_shoot_response(shoot, payload, rows):
    result = shoot_response(shoot, rows)
    if any(result[key] != value for key, value in payload.model_dump().items()):
        raise HTTPException(409, "Shoot exists with different settings")
    return result


@router.get("")
def list_shoots(owner: Owner):
    with DBshoots.transaction() as cursor:
        return DBshoots.list_shoots(cursor, owner)


@router.get("/{slug}")
def get_shoot(slug: Slug, owner: Owner):
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug)
        return shoot_response(shoot, batch_photos(cursor, shoot["GroupID"]))


@locations_router.get("")
def list_locations(owner: Owner):
    with DBshoots.transaction() as cursor:
        return [location_response(row) for row in DBshoots.town_squares(cursor)]


def assign_photo_location(cursor, photo, center):
    distance = None
    if center and all(value is not None for value in (
        photo["Latitude"], photo["Longitude"], center["CenterLatitude"], center["CenterLongitude"],
    )):
        distance = float(haversine_m(
            float(photo["Latitude"]), float(photo["Longitude"]),
            float(center["CenterLatitude"]), float(center["CenterLongitude"]),
        ))
    DBshoots.update_measurements(cursor, photo["photo_id"], {
        "LocationID": center["loc_id"] if center else None,
        "DistanceFromCenter": distance,
    })


def require_town_square(cursor, location_id):
    if location_id is None:
        return None
    center = DBshoots.location_center(cursor, location_id)
    if (not center or center["LocationType"] != "town_square"
            or center["CenterLatitude"] is None or center["CenterLongitude"] is None):
        raise HTTPException(422, "Choose a town square with center coordinates")
    return center


@router.patch("/{slug}")
def patch_shoot(slug: Slug, payload: ShootPatch, owner: Owner):
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        raise HTTPException(422, "Provide at least one photo setting")
    change_location = "locationId" in updates
    location_id = updates.pop("locationId", None)
    change_calibration = "calibrationId" in updates
    calibration_id = updates.pop("calibrationId", None)
    group_settings = {column: updates.pop(field) for field, column in SHOOT_COLUMNS.items() if field in updates}
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug, lock=True)
        if change_calibration:
            if calibration_id is not None and DBsqlstatements.get_camera_calibration(
                cursor, camera_calibration_owner(owner), calibration_id,
            ) is None:
                raise HTTPException(404, "Camera calibration not found")
            group_settings["CameraCalibrationID"] = calibration_id
        center = require_town_square(cursor, location_id)
        group_id = shoot["GroupID"]
        updated_shoot = {**shoot, **group_settings, **updates}
        old_format = filename_format(shoot)
        if filename_format(updated_shoot) != old_format:
            try:
                DBshoots.save_missing_filename_formats(cursor, group_id, old_format)
            except mariadb.DataError as error:
                if error.errno != 1406:
                    raise
                raise HTTPException(409, "An existing camera reference is too large to save its original filename format") from None
        DBshoots.update_shoot_settings(cursor, group_id, {**group_settings, **updates})
        if updates or change_location:
            for photo in DBshoots.photos_for_bulk_edit(cursor, group_id):
                DBshoots.update_measurements(cursor, photo["photo_id"], updates)
                if change_location:
                    assign_photo_location(cursor, photo, center)
        return shoot_response(updated_shoot, batch_photos(cursor, group_id))


@router.post("/{slug}/photos")
def record_photo(slug: Slug, payload: Capture, owner: Owner):
    try:
        with DBshoots.transaction() as cursor:
            shoot = require_shoot(cursor, owner, slug, lock=True)
            group_id = shoot["GroupID"]
            rows = batch_photos(cursor, group_id)
            request_id = str(payload.requestId)
            recorded_at = payload.recordedAtUtc.astimezone(timezone.utc).replace(tzinfo=None)
            recorded_at = recorded_at.replace(microsecond=recorded_at.microsecond // 1000 * 1000)
            for row in rows:
                if row["CaptureRequestID"] == request_id:
                    return photo_response(row)
            digits = shoot["FrameDigits"]
            last = int(payload.lastFrameId)
            size = payload.bracketSize or shoot["DefaultBracketSize"]
            first = int(payload.firstFrameId) if payload.firstFrameId is not None else last - size + 1
            if not 0 <= first <= last < 10 ** digits or any(
                value is not None and len(value) > digits for value in (payload.firstFrameId, payload.lastFrameId)
            ):
                raise HTTPException(422, "Frame range must fit the shoot filename format")
            candidate_stems = payload.candidateImageStems
            recorded_format = filename_format(shoot)
            if candidate_stems is None:
                prefix, suffix = shoot["FilenamePrefix"], shoot["FilenameSuffix"]
                size = last - first + 1
                estimated_bytes = size * (len(json.dumps(prefix + suffix)) + digits + 2) + len(json.dumps(recorded_format))
                candidate_stems = [
                    f"{prefix}{frame:0{digits}d}{suffix}" for frame in range(first, last + 1)
                ] if estimated_bytes < 65000 else []
            reference = {
                "firstFrameId": str(first).zfill(digits), "lastFrameId": str(last).zfill(digits),
                "bracketSize": last - first + 1,
                "candidateImageStems": list(dict.fromkeys(candidate_stems)),
                "filenameFormat": recorded_format,
            }
            if len(json.dumps(reference).encode("utf-8")) > 65535:
                raise HTTPException(422, "Camera reference exceeds 65535 bytes")
            center = require_town_square(cursor, payload.locationId)
            measurements = payload.measurements.model_dump()
            for field in ("CamTimeError", "TZOffset"):
                if field not in payload.measurements.model_fields_set:
                    measurements[field] = shoot[field]
            photo_id = DBshoots.insert_photo(
                cursor, group_id, request_id, recorded_at, reference, measurements,
            )
            photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
            if center:
                assign_photo_location(cursor, photo, center)
                photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
            return photo_response(photo)
    except mariadb.IntegrityError:
        raise HTTPException(409, "Capture request ID is already in use") from None


@router.patch("/{slug}/photos/{photo_id}")
def edit_photo(slug: Slug, photo_id: int, payload: Measurements, owner: Owner):
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug, lock=True)
        photo = DBshoots.photo_for_tagging(cursor, shoot["GroupID"], photo_id)
        if photo is None or not photo["CaptureRequestID"]:
            raise HTTPException(404, "Captured photo not found")
        if photo["Basename"]:
            raise HTTPException(409, "Photo has already been finalized")
        changes = payload.model_dump(exclude_unset=True)
        DBshoots.update_measurements(cursor, photo_id, changes)
        group_id = shoot["GroupID"]
        photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
        if changes.keys() & {"Latitude", "Longitude"}:
            location_id = photo["LocationID"]
            center = DBshoots.location_center(cursor, location_id) if location_id is not None else None
            assign_photo_location(cursor, photo, center)
            photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
        return photo_response(photo)


def image_stem(filename):
    path = Path(filename)
    if len(filename) > 255 or path.name != filename or "\\" in filename or "\x00" in filename or path.suffix.lower() not in {".png", ".jpg", ".jpeg"}:
        raise HTTPException(422, "Use a PNG or JPEG filename without a directory")
    return path.stem


def match_candidates(shoot, rows, filename):
    stem = image_stem(filename)
    current_format = filename_format(shoot)
    photos = [photo_response(row) for row in rows]
    uploaded = [photo for photo in photos if photo["uploadedFilename"] == filename
                or (photo["selectedImage"] or {}).get("filename") == filename]
    if uploaded:
        return uploaded
    candidates = []
    for photo in photos:
        if photo["basename"]:
            continue
        reference = photo["cameraReference"]
        photo_format = reference.get("filenameFormat", current_format)
        prefix = re.escape(photo_format["filenamePrefix"])
        digits = photo_format["frameDigits"]
        suffix = re.escape(photo_format["filenameSuffix"])
        parsed = re.fullmatch(f"{prefix}([0-9]{{{digits}}}){suffix}", stem)
        frame = int(parsed[1]) if parsed else None
        if stem in reference.get("candidateImageStems", []) or (
            frame is not None and int(reference["firstFrameId"]) <= frame <= int(reference["lastFrameId"])
        ):
            candidates.append(photo)
    return candidates


@router.post("/{slug}/match")
def match_upload(slug: Slug, payload: Match, owner: Owner):
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug)
        candidates = match_candidates(shoot, batch_photos(cursor, shoot["GroupID"]), payload.filename)
    status = "matched" if len(candidates) == 1 else "ambiguous" if candidates else "unmatched"
    return {"status": status, "candidates": candidates}


def require_available_image(rows, photo_id, filename, file_id):
    for row in rows:
        if row["photo_id"] == photo_id:
            continue
        selected = json.loads(row["CameraReference"]).get("selectedImage")
        if row["UploadedFilename"] == filename or (selected and (
            selected["filename"] == filename or (file_id is not None and selected.get("fileId") == file_id)
        )):
            raise HTTPException(409, "Image already assigned to another photo in this batch")


def stored_transparency(photo):
    selection = json.loads(photo["CameraReference"]).get("selectedImage") or {}
    return selection if selection.get("storageKey") else None


def photo_from_shoot(cursor, slug, owner, photo_id):
    group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
    return require_recorded_photo(cursor, group_id, photo_id)


def verify_clock_frame(tag, dimensions):
    width, height = dimensions
    ref_width, ref_height = tag["awim Ref Image Size in Pixels"]
    if abs(width * ref_height - height * ref_width) > max(width, height, ref_width, ref_height):
        raise HTTPException(422, "The transparency must match the calibrated frame.")


def clock_image_for_asset(photo, asset):
    expected = f"clock/{photo['photo_id']}/{asset['sha256']}.png"
    if photo.get("ClockImageObjectKey") not in (None, expected):
        raise HTTPException(409, "This photo already has a different clock image.")
    try:
        return original_images.link_clock_asset(asset, photo["photo_id"])
    except original_images.STORAGE_ERRORS as error:
        raise media_storage_error("link clock transparency", error) from None


@router.put("/{slug}/photos/{photo_id}/transparency")
def attach_transparency(
    slug: Slug, photo_id: int, owner: Owner, image: Annotated[UploadFile, File()],
    file_id: Annotated[int | None, Form(gt=0, le=9007199254740991)] = None,
    transfer: Annotated[bool, Form()] = False,
):
    filename = image.filename or ""
    image_stem(filename)
    if Path(filename).suffix.lower() != ".png":
        raise HTTPException(415, "Choose a PNG clock transparency.")
    with local_capture_image(image) as path:
        try:
            with Image.open(path, formats=["PNG"]) as png:
                dimensions = png.size
                png.verify()
            width, height = dimensions
            if width > 12000 or height > 12000 or width * height > 100_000_000:
                raise ValueError("PNG exceeds the clock image size limits.")
            source = metadata_tools.read_source_metadata(path)
            archive = metadata_tools.archive_source_metadata(source, filename)
        except (ValueError, TypeError, OSError, DecompressionBombError) as error:
            raise HTTPException(422, f"Unable to read the clock transparency: {error}") from None
        with DBshoots.transaction() as cursor:
            group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
            photo = require_recorded_photo(cursor, group_id, photo_id)
            current = json.loads(photo["CameraReference"]).get("selectedImage") or {}
            if current.get("transferFileId") is not None:
                raise HTTPException(409, "Finish transferring the previous Agent file first.")
            if transfer and (file_id is None or current.get("fileId") != file_id or current.get("filename") != filename):
                raise HTTPException(409, "The attached Agent file changed. Reload the capture.")
            if photo["Basename"] and (not transfer or photo["UploadedFilename"] != filename):
                raise HTTPException(409, "The finalized photo requires its existing transparency.")
            require_available_image(batch_photos(cursor, group_id), photo_id, filename, file_id)
            if photo["Basename"]:
                verify_clock_frame(json.loads(photo["awimTag"]), dimensions)
            save_metadata_layer(cursor, photo, archive)
            try:
                asset = original_images.store_asset(path, "transparencies", photo_id, "image/png", dimensions=dimensions)
            except original_images.STORAGE_ERRORS as error:
                raise media_storage_error("store clock transparency", error) from None
            asset["filename"] = filename
            if transfer:
                asset["transferFileId"] = file_id
            if photo["Basename"]:
                DBshoots.set_clock_image(cursor, photo_id, clock_image_for_asset(photo, asset))
            DBshoots.set_selected_image(cursor, photo_id, asset)
            return photo_response(require_recorded_photo(cursor, group_id, photo_id))


@router.get("/{slug}/photos/{photo_id}/transparency")
def download_transparency(slug: Slug, photo_id: int, owner: Owner):
    with DBshoots.transaction() as cursor:
        asset = stored_transparency(photo_from_shoot(cursor, slug, owner, photo_id))
        if not asset:
            raise HTTPException(404, "No AWIM transparency is attached.")
        return asset_response(asset)


def asset_response(asset):
    try:
        stream, size = original_images.open_asset(asset)
    except original_images.STORAGE_ERRORS as error:
        raise media_storage_error("read image", error) from None
    return StreamingResponse(
        iter(lambda: stream.read(1024 * 1024), b""), media_type=asset["contentType"],
        background=BackgroundTask(stream.close),
        headers={"Content-Length": str(size), "Cache-Control": "private, no-store"},
    )


@router.get("/{slug}/photos/{photo_id}/transparency-transfer")
def verify_transparency_transfer(slug: Slug, photo_id: int, owner: Owner):
    with DBshoots.transaction() as cursor:
        photo = photo_from_shoot(cursor, slug, owner, photo_id)
        asset = stored_transparency(photo)
        if not asset or asset.get("transferFileId") is None:
            raise HTTPException(404, "No verified transparency transfer is pending.")
        try:
            original_images.verify_asset(asset)
            if photo["Basename"]:
                expected = f"clock/{photo_id}/{asset['sha256']}.png"
                if photo.get("ClockImageObjectKey") != expected:
                    raise ValueError("The clock image link has changed.")
                original_images.verify_asset({**asset, "storageKey": expected})
        except original_images.STORAGE_ERRORS as error:
            raise media_storage_error("verify transfer", error) from None
        return {"fileId": asset["transferFileId"], "sha256": asset["sha256"], "byteSize": asset["byteSize"],
                "canRemove": not DBshoots.agent_file_in_use(cursor, asset["transferFileId"])}


@router.delete("/{slug}/photos/{photo_id}/transparency-transfer")
def complete_transparency_transfer(slug: Slug, photo_id: int, owner: Owner):
    with DBshoots.transaction() as cursor:
        photo = photo_from_shoot(cursor, slug, owner, photo_id)
        asset = stored_transparency(photo)
        if asset and "transferFileId" in asset:
            asset.pop("transferFileId")
            DBshoots.set_selected_image(cursor, photo_id, asset)
        return photo_response(photo_from_shoot(cursor, slug, owner, photo_id))


@contextmanager
def materialize_transparency(asset):
    if not asset:
        raise HTTPException(404, "No AWIM transparency is attached.")
    try:
        with TemporaryDirectory(prefix="awim-transparency-") as directory:
            path = Path(directory) / "transparency.png"
            stream, _ = original_images.open_asset(asset)
            with closing(stream), path.open("wb") as output:
                copyfileobj(stream, output, 1024 * 1024)
            yield path
    except original_images.STORAGE_ERRORS as error:
        raise media_storage_error("read clock transparency", error) from None


class StoredTransparencyReview(BaseModel):
    calibrationId: int | None = None
    cameraCaptureUtc: AwareDatetime | None = None
    replaceSourceMetadata: bool = False


@router.post("/{slug}/photos/{photo_id}/transparency-angles")
def stored_transparency_angles(slug: Slug, photo_id: int, owner: Owner, payload: StoredTransparencyReview):
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug, lock=True)
        photo = require_recorded_photo(cursor, shoot["GroupID"], photo_id)
        _, calibration = require_batch_calibration(cursor, shoot, owner, payload.calibrationId)
    with materialize_transparency(stored_transparency(photo)) as path:
        try:
            preview = camera.preview_photo_angles(path, json.loads(calibration["awimTag"]), photo)
            json.dumps(preview, allow_nan=False)
        except (ValueError, TypeError, KeyError, OSError, DecompressionBombError) as error:
            raise HTTPException(422, f"Unable to preview photo angles: {error}") from None
    return preview


@router.post("/{slug}/photos/{photo_id}/transparency-scan")
def stored_transparency_scan(slug: Slug, photo_id: int, owner: Owner, payload: StoredTransparencyReview):
    with DBshoots.transaction() as cursor:
        photo = photo_from_shoot(cursor, slug, owner, photo_id)
        asset = stored_transparency(photo)
        with materialize_transparency(asset) as path:
            try:
                source = metadata_tools.read_source_metadata(path)
                archive = metadata_tools.archive_source_metadata(source, asset["filename"])
            except (ValueError, TypeError, OSError) as error:
                raise HTTPException(422, f"Unable to read image metadata: {error}") from None
        if payload.replaceSourceMetadata or not metadata_tools.source_archive_has_image(photo.get("SourceImageMetadata")):
            save_metadata_layer(cursor, photo, archive)
        return metadata_scan_response(photo, source, replaced=payload.replaceSourceMetadata)


@router.post("/{slug}/photos/{photo_id}/transparency-finalize")
def finalize_stored_transparency(slug: Slug, photo_id: int, owner: Owner, payload: StoredTransparencyReview):
    with DBshoots.transaction() as cursor:
        asset = stored_transparency(photo_from_shoot(cursor, slug, owner, photo_id))
    with materialize_transparency(asset) as path, path.open("rb") as stream:
        return finalize_capture_image(
            slug, photo_id, owner, UploadFile(stream, filename=asset["filename"]), False,
            payload.cameraCaptureUtc, payload.calibrationId, None, asset=asset,
        )


@router.put("/{slug}/photos/{photo_id}/image")
def select_photo_image(slug: Slug, photo_id: int, payload: SelectedImage, owner: Owner):
    image_stem(payload.filename)
    return save_photo_selection(slug, photo_id, owner, payload)


@router.delete("/{slug}/photos/{photo_id}/image")
def clear_photo_image(slug: Slug, photo_id: int, owner: Owner):
    return save_photo_selection(slug, photo_id, owner, None)


def save_photo_selection(slug, photo_id, owner, payload, *, metadata=None):
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug, lock=True)
        group_id = shoot["GroupID"]
        photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
        if photo is None or not photo["CaptureRequestID"]:
            raise HTTPException(404, "Captured photo not found")
        if photo["Basename"]:
            raise HTTPException(409, "Photo has already been finalized")
        existing = json.loads(photo["CameraReference"]).get("selectedImage") or {}
        if existing.get("transferFileId") is not None:
            raise HTTPException(409, "Finish transferring the Agent file first.")
        if payload is None:
            DBshoots.clear_selected_image(cursor, photo_id)
            save_metadata_layer(cursor, photo, None)
        else:
            require_available_image(batch_photos(cursor, group_id), photo_id, payload.filename, payload.fileId)
            selection = payload.model_dump()
            previous = json.loads(photo["CameraReference"]).get("selectedImage")
            DBshoots.set_selected_image(cursor, photo_id, selection)
            if metadata is not None or previous != selection:
                save_metadata_layer(cursor, photo, metadata)
        return photo_response(DBshoots.photo_for_tagging(cursor, group_id, photo_id))


@contextmanager
def local_capture_image(image):
    if image.size is not None and image.size > 100 * 1024 * 1024:
        raise HTTPException(413, "Image exceeds 100 MiB")
    with TemporaryDirectory(prefix="awim-capture-") as directory:
        path = Path(directory) / ("upload" + Path(image.filename).suffix.lower())
        with path.open("wb") as output:
            size = 0
            while chunk := image.file.read(1024 * 1024):
                size += len(chunk)
                if size > 100 * 1024 * 1024:
                    raise HTTPException(413, "Image exceeds 100 MiB")
                output.write(chunk)
        yield path


def save_metadata_layer(cursor, photo, archive, *, original_id=None):
    existing = photo.get("SourceImageMetadata")
    try:
        combined = metadata_tools.replace_source_archive(existing, archive, original_id=original_id)
    except metadata_tools.MetadataLimitError as error:
        raise HTTPException(422, f"Unable to update the photo metadata: {error}") from None
    if combined != existing:
        DBshoots.save_source_image_metadata(cursor, photo["photo_id"], combined)
    return combined


def scan_capture_image(image):
    with local_capture_image(image) as path:
        try:
            return metadata_tools.read_source_metadata(path)
        except (ValueError, TypeError, OSError) as error:
            raise HTTPException(422, f"Unable to read image metadata: {error}") from None


def capture_metadata_archive(source, selection):
    try:
        return metadata_tools.archive_source_metadata(source, selection.filename, selection.fileId)
    except (ValueError, TypeError) as error:
        raise HTTPException(422, f"Unable to archive image metadata: {error}") from None


def metadata_scan_response(photo, source, *, replaced=False):
    moment, time_source = metadata_tools.capture_moment_from_metadata({}, tz_offset_hours=photo.get("TZOffset"), source=source)
    has_utc_offset = bool(moment and "probably not UTC" not in time_source)
    capture_time = (moment if has_utc_offset else moment.removesuffix("Z")) if moment else None
    return {
        **photo_response(photo),
        "metadataScan": {
            "captureTime": capture_time,
            "hasUtcOffset": has_utc_offset,
            "replacedSourceMetadata": replaced,
        },
    }


@router.put("/{slug}/photos/{photo_id}/image-file")
def select_photo_image_file(
    slug: Slug, photo_id: int, owner: Owner, image: Annotated[UploadFile, File()],
    file_id: Annotated[int, Form(gt=0, le=9007199254740991)],
):
    filename = image.filename or ""
    image_stem(filename)
    selection = SelectedImage(filename=filename, fileId=file_id)
    archive = capture_metadata_archive(scan_capture_image(image), selection)
    return save_photo_selection(slug, photo_id, owner, selection, metadata=archive)


@router.put("/{slug}/photos/{photo_id}/original-image")
def select_original_image(slug: Slug, photo_id: int, owner: Owner, image: Annotated[UploadFile, File()]):
    filename = image.filename or ""
    image_stem(filename)
    if Path(filename).suffix.lower() not in {".jpg", ".jpeg"}:
        raise HTTPException(415, "The original photo must be a JPEG")
    with local_capture_image(image) as path:
        try:
            with Image.open(path, formats=["JPEG"]) as jpeg:
                jpeg.verify()
            source = metadata_tools.read_source_metadata(path)
            digest, checksum = original_images.content_hashes(path)
        except (ValueError, TypeError, OSError, DecompressionBombError) as error:
            raise HTTPException(422, f"Unable to read the original JPEG: {error}") from None
        with DBshoots.transaction() as cursor:
            group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
            photo = require_recorded_photo(cursor, group_id, photo_id)
            previous = DBshoots.matching_original_image(cursor, photo_id, digest)
            filename = previous["Filename"] if previous else filename
            try:
                archive = metadata_tools.archive_source_metadata(source, filename)
            except (ValueError, TypeError) as error:
                raise HTTPException(422, f"Unable to archive image metadata: {error}") from None
            stored = None
            try:
                if not previous or not original_images.exists(previous):
                    stored = original_images.store(path, photo_id, digest, checksum)
            except original_images.STORAGE_ERRORS as error:
                raise media_storage_error("upload", error) from None
            try:
                if previous:
                    original_id = previous["original_id"]
                    if stored:
                        DBshoots.set_original_storage(cursor, photo_id, original_id, stored["R2Bucket"], stored["StorageKey"])
                else:
                    original_id = DBshoots.insert_original_image(
                        cursor, photo_id, filename, stored["R2Bucket"], stored["StorageKey"], digest,
                    )
                save_metadata_layer(cursor, photo, archive, original_id=original_id)
                return metadata_scan_response(require_recorded_photo(cursor, group_id, photo_id), source)
            except Exception:
                if stored:
                    original_images.remove(stored)
                raise

@router.get("/{slug}/photos/{photo_id}/original-images/{original_id}")
def download_original_image(slug: Slug, photo_id: int, original_id: int, owner: Owner):
    with DBshoots.transaction() as cursor:
        group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
        require_recorded_photo(cursor, group_id, photo_id)
        original = require_original_image(cursor, photo_id, original_id)
        try:
            stream, size = original_images.open_original(original)
        except original_images.STORAGE_ERRORS as error:
            raise media_storage_error("download", error) from None
    return StreamingResponse(
        iter(lambda: stream.read(1024 * 1024), b""), media_type="image/jpeg", background=BackgroundTask(stream.close),
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(original['Filename'], safe='')}",
                 "Content-Length": str(size), "Cache-Control": "private, no-store"},
    )


@router.delete("/{slug}/photos/{photo_id}/original-images/{original_id}")
def clear_original_image(slug: Slug, photo_id: int, original_id: int, owner: Owner):
    with DBshoots.transaction() as cursor:
        group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
        photo = require_recorded_photo(cursor, group_id, photo_id)
        original = DBshoots.original_image(cursor, photo_id, original_id)
        if original:
            DBshoots.clear_original_image(cursor, photo_id, original_id)
            save_metadata_layer(cursor, photo, None, original_id=original_id)
        result = photo_response(require_recorded_photo(cursor, group_id, photo_id))
    if original and original.get("R2Bucket"):
        original_images.remove(original)
    return result


def require_original_image(cursor, photo_id, original_id):
    original = DBshoots.original_image(cursor, photo_id, original_id)
    if original is None:
        raise HTTPException(404, "No original JPEG is attached")
    return original


def media_storage_error(operation, error):
    reason = str(error) if isinstance(error, ValueError) else type(error).__name__
    logger.warning("AWIM media %s failed: %s", operation, reason)
    return HTTPException(503, "AWIM media storage is unavailable")


class OriginalMetadataScan(BaseModel):
    replaceSourceMetadata: bool = False


@router.post("/{slug}/photos/{photo_id}/original-images/{original_id}/metadata-scan")
def rescan_original_metadata(slug: Slug, photo_id: int, original_id: int, owner: Owner, payload: OriginalMetadataScan):
    with DBshoots.transaction() as cursor:
        group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
        photo = require_recorded_photo(cursor, group_id, photo_id)
        original = require_original_image(cursor, photo_id, original_id)
        try:
            with original_images.local_copy(original) as path:
                try:
                    source = metadata_tools.read_source_metadata(path)
                    archive = metadata_tools.archive_source_metadata(source, original["Filename"])
                except (ValueError, TypeError, OSError) as error:
                    raise HTTPException(422, f"Unable to re-scan the original JPEG: {error}") from None
        except original_images.STORAGE_ERRORS as error:
            raise media_storage_error("re-scan", error) from None
        if payload.replaceSourceMetadata or not metadata_tools.source_archive_has_image(
            photo.get("SourceImageMetadata"), original_id=original_id,
        ):
            save_metadata_layer(cursor, photo, archive, original_id=original_id)
        return metadata_scan_response(photo, source, replaced=payload.replaceSourceMetadata)


def require_recorded_photo(cursor, group_id, photo_id):
    photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
    if photo is None or not photo["CaptureRequestID"]:
        raise HTTPException(404, "Captured photo not found")
    return photo


@router.post("/{slug}/photos/{photo_id}/metadata-scan")
def rescan_photo_metadata(
    slug: Slug, photo_id: int, owner: Owner, image: Annotated[UploadFile, File()],
    file_id: Annotated[int, Form(gt=0, le=9007199254740991)],
    replace_source_metadata: Annotated[bool, Form()] = False,
):
    filename = image.filename or ""
    image_stem(filename)
    selection = SelectedImage(filename=filename, fileId=file_id)
    source = scan_capture_image(image)
    archive = capture_metadata_archive(source, selection)
    with DBshoots.transaction() as cursor:
        group_id = require_shoot(cursor, owner, slug, lock=True)["GroupID"]
        photo = require_recorded_photo(cursor, group_id, photo_id)
        if json.loads(photo["CameraReference"]).get("selectedImage") != selection.model_dump():
            raise HTTPException(409, "The attachment changed. Reopen the capture and scan again.")
        if replace_source_metadata or not metadata_tools.source_archive_has_image(photo.get("SourceImageMetadata")):
            save_metadata_layer(cursor, photo, archive)
        return metadata_scan_response(photo, source, replaced=replace_source_metadata)


def require_batch_calibration(cursor, shoot, owner, calibration_id):
    batch_calibration_id = shoot["CameraCalibrationID"]
    if batch_calibration_id is None:
        raise HTTPException(409, "Select and save a camera calibration for this batch before reviewing angles or finalizing")
    if calibration_id is not None and calibration_id != batch_calibration_id:
        raise HTTPException(409, "The batch calibration changed. Reopen the batch to review it before reviewing angles or finalizing.")
    saved = DBsqlstatements.get_camera_calibration(cursor, camera_calibration_owner(owner), batch_calibration_id)
    if saved is None:
        raise HTTPException(404, "Camera calibration not found")
    return batch_calibration_id, saved


@router.post("/{slug}/photos/{photo_id}/preview-angles")
def preview_photo_angles(
    slug: Slug, photo_id: int, owner: Owner, image: Annotated[UploadFile, File()],
    calibration_id: Annotated[int, Form(gt=0, le=9007199254740991)],
    file_id: Annotated[int, Form(gt=0, le=9007199254740991)],
):
    filename = image.filename or ""
    image_stem(filename)
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug, lock=True)
        photo = DBshoots.photo_for_tagging(cursor, shoot["GroupID"], photo_id)
        if photo is None or not photo["CaptureRequestID"]:
            raise HTTPException(404, "Captured photo not found")
        selection = json.loads(photo["CameraReference"]).get("selectedImage")
        if selection != {"fileId": file_id, "filename": filename}:
            raise HTTPException(409, "Choose and save the image for this capture before reviewing angles.")
        if photo["Basename"]:
            raise HTTPException(409, "Photo has already been finalized")
        _, calibration = require_batch_calibration(cursor, shoot, owner, calibration_id)
    with local_capture_image(image) as path:
        try:
            preview = camera.preview_photo_angles(path, json.loads(calibration["awimTag"]), photo)
            json.dumps(preview, allow_nan=False)
        except (ValueError, TypeError, KeyError, OSError, DecompressionBombError) as error:
            raise HTTPException(422, f"Unable to preview photo angles: {error}") from None
    return preview


@router.post("/{slug}/photos/{photo_id}/finalize")
def finalize_photo(
    slug: Slug, photo_id: int, owner: Owner, image: Annotated[UploadFile, File()],
    confirm_match: Annotated[bool, Form()] = False,
    camera_capture_utc: Annotated[AwareDatetime | None, Form()] = None,
    calibration_id: Annotated[int | None, Form(gt=0, le=9007199254740991)] = None,
    file_id: Annotated[int | None, Form(gt=0, le=9007199254740991)] = None,
):
    return finalize_capture_image(slug, photo_id, owner, image, confirm_match, camera_capture_utc, calibration_id, file_id)


def finalize_capture_image(slug, photo_id, owner, image, confirm_match, camera_capture_utc, calibration_id, file_id, *, asset=None):
    filename = image.filename or ""
    stem = image_stem(filename)
    failure = None
    with DBshoots.transaction() as cursor:
        shoot = require_shoot(cursor, owner, slug, lock=True)
        group_id = shoot["GroupID"]
        photo = DBshoots.photo_for_tagging(cursor, group_id, photo_id)
        if photo is None or not photo["CaptureRequestID"]:
            raise HTTPException(404, "Captured photo not found")
        selection = json.loads(photo["CameraReference"]).get("selectedImage")
        expected = asset if asset else {"fileId": file_id, "filename": filename}
        if (selection and selection != expected) or (asset and not selection):
            raise HTTPException(409, "The selected image changed. Reopen the batch to review it.")
        if photo["Basename"]:
            if photo["UploadedFilename"] == filename:
                return {
                    "photoId": photo_id, "basename": photo["Basename"], "uploadedFilename": filename,
                    "awimTag": json.loads(photo["awimTag"]), "calibrationId": photo["CameraCalibrationID"],
                }
            raise HTTPException(409, "Photo already finalized using another image")
        batch_calibration_id, saved = require_batch_calibration(cursor, shoot, owner, calibration_id)
        rows = batch_photos(cursor, group_id)
        require_available_image(rows, photo_id, filename, file_id)
        if not selection and not confirm_match:
            candidates = match_candidates(shoot, rows, filename)
            if [candidate["photoId"] for candidate in candidates] != [photo_id]:
                raise HTTPException(409, "Review the match and explicitly confirm the photo")
        with local_capture_image(image) as path:
            try:
                source = metadata_tools.read_source_metadata(path)
                archive = metadata_tools.archive_source_metadata(source, filename, file_id)
            except (ValueError, TypeError, OSError) as error:
                raise HTTPException(422, f"Unable to read image metadata: {error}") from None
            combined_archive = save_metadata_layer(cursor, photo, archive)
            reviewed_time = camera_capture_utc.astimezone(timezone.utc).isoformat(timespec="seconds").replace(
                "+00:00", "Z") if camera_capture_utc else None
            try:
                if not photo["SiteName"]:
                    raise ValueError("SiteName is needed to generate the basename")
                tag, derived = camera.generate_tag_from_exif_plus_misc(
                    str(path), json.loads(saved["awimTag"]), photo, reviewed_time, require_capture_utc=True,
                    require_matching_frame=True, source_metadata=source,
                    original_metadata=metadata_tools.archived_original_metadata(combined_archive),
                )
                capture = formatters.format_datetime(tag["awim Capture Moment"], "to string for filename")
                basename = photo["SiteName"].replace(" ", "") + "-" + capture + "-" + stem.replace(" ", "").replace("_", "")
                if len(basename) > 100 or "/" in basename or "\\" in basename:
                    raise ValueError("Generated basename is invalid or exceeds 100 characters")
                derived.update(Basename=basename, awimTag=json.dumps(tag, allow_nan=False))
            except (ValueError, TypeError, KeyError, OSError) as error:
                failure = HTTPException(422, f"Unable to tag photo: {error}")
        if failure is None:
            if asset:
                DBshoots.set_clock_image(cursor, photo_id, clock_image_for_asset(photo, asset))
            DBsqlstatements.update_scratchpad(tag, derived, filename, cursor=cursor, calibration_id=batch_calibration_id)
            return {"photoId": photo_id, "basename": basename, "uploadedFilename": filename,
                    "awimTag": tag, "calibrationId": batch_calibration_id}
    # Keep the archive when a valid image still needs a reviewed capture time
    # or another tagging input. Other failures roll the transaction back.
    raise failure
