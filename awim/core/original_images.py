"""Time v3 R2 storage for full-resolution original JPEGs."""
from base64 import b64encode
from contextlib import closing, contextmanager
from functools import lru_cache
from hashlib import md5, sha256
import logging
import os
from pathlib import Path
import re
from shutil import copyfileobj
from tempfile import TemporaryDirectory
from uuid import uuid4

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from dotenv import dotenv_values


logger = logging.getLogger(__name__)
JPEG_CONTENT_TYPE = "image/jpeg"
MAX_IMAGE_BYTES = 100 * 1024 * 1024
STORAGE_ERRORS = (BotoCoreError, ClientError, OSError, ValueError)


@lru_cache(maxsize=1)
def clock_r2():
    api_env = Path(__file__).resolve().parents[2] / "api" / ".env"
    names = ("R2_BUCKET", "R2_ENDPOINT", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
    try:
        defaults = dotenv_values(api_env)
    except PermissionError:
        defaults = {}
    bucket, endpoint, account, access_key, secret = (os.environ.get(name) or defaults.get(name) for name in names)
    if not endpoint and account:
        endpoint = f"https://{account}.r2.cloudflarestorage.com"
    if not all((bucket, endpoint, access_key, secret)):
        raise ValueError("Configure the Time v3 R2 bucket, endpoint, and object read/write credentials.")
    return bucket, boto3.client(
        "s3", endpoint_url=endpoint, region_name="auto", aws_access_key_id=access_key,
        aws_secret_access_key=secret, config=Config(
            s3={"addressing_style": "path"}, connect_timeout=5, read_timeout=30,
            retries={"total_max_attempts": 2, "mode": "standard"},
            request_checksum_calculation="when_required", response_checksum_validation="when_required",
        ),
    )


def content_hashes(source):
    sha = sha256()
    integrity = md5(usedforsecurity=False)
    with source.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            sha.update(chunk)
            integrity.update(chunk)
    return sha.hexdigest(), b64encode(integrity.digest()).decode("ascii")


def object_parameters(original):
    bucket = original.get("R2Bucket")
    key = original["StorageKey"]
    if not bucket or not re.fullmatch(r"originals/[1-9][0-9]*/[0-9a-f]{32}\.jpg", key):
        raise ValueError("Original JPEG has no valid R2 object link.")
    return {"Bucket": bucket, "Key": key}


def exists(original):
    if not original.get("R2Bucket"):
        return False
    _, client = clock_r2()
    try:
        client.head_object(**object_parameters(original))
        return True
    except ClientError as error:
        if error.response.get("ResponseMetadata", {}).get("HTTPStatusCode") == 404:
            return False
        raise


def verify_object(client, object_ref, size, digest):
    remote = client.head_object(**object_ref)
    if checked_size(remote) != size or remote.get("Metadata", {}).get("sha256") != digest:
        raise ValueError("R2 original JPEG verification failed.")


def checked_size(remote):
    size = remote.get("ContentLength", 0)
    if not 0 < size <= MAX_IMAGE_BYTES or remote.get("ContentType") != JPEG_CONTENT_TYPE:
        raise ValueError("R2 returned an invalid original JPEG.")
    return size


def store(source, photo_id, digest, checksum):
    bucket, client = clock_r2()
    original = {"R2Bucket": bucket, "StorageKey": f"originals/{photo_id}/{uuid4().hex}.jpg"}
    object_ref = object_parameters(original)
    size = source.stat().st_size
    try:
        with source.open("rb") as stream:
            client.put_object(
                **object_ref, Body=stream, ContentLength=size, ContentType=JPEG_CONTENT_TYPE,
                ContentMD5=checksum, CacheControl="private, no-store", Metadata={"sha256": digest},
            )
        verify_object(client, object_ref, size, digest)
    except STORAGE_ERRORS:
        remove(original)
        raise
    return original


def open_original(original):
    _, client = clock_r2()
    remote = client.get_object(**object_parameters(original))
    stream = remote["Body"]
    try:
        return stream, checked_size(remote)
    except ValueError:
        stream.close()
        raise


@contextmanager
def local_copy(original):
    with TemporaryDirectory(prefix="awim-original-rescan-") as directory:
        path = Path(directory) / "original.jpg"
        stream, _ = open_original(original)
        with closing(stream), path.open("wb") as destination:
            copyfileobj(stream, destination, length=1024 * 1024)
        yield path


def remove(original):
    try:
        _, client = clock_r2()
        client.delete_object(**object_parameters(original))
    except STORAGE_ERRORS:
        logger.exception("Could not remove unlinked original JPEG %s", original.get("StorageKey"))


def asset_parameters(asset):
    bucket, key = asset["bucket"], asset["storageKey"]
    if not bucket or not re.fullmatch(r"(?:transparencies|calibrations|clock)/[1-9][0-9]*/[0-9a-f]{64}\.(?:png|jpg)", key):
        raise ValueError("Invalid AWIM media link.")
    return {"Bucket": bucket, "Key": key}


def verify_asset(asset):
    _, client = clock_r2()
    head = client.head_object(**asset_parameters(asset))
    if (head["ContentLength"] != asset["byteSize"] or head["ContentType"] != asset["contentType"]
            or head.get("Metadata", {}).get("sha256") != asset["sha256"]):
        raise ValueError("R2 did not verify the AWIM image.")
    return head


def store_asset(path, prefix, owner_id, content_type, *, dimensions=None):
    bucket, client = clock_r2()
    digest, checksum = content_hashes(path)
    extension = "png" if content_type == "image/png" else "jpg"
    asset = {"bucket": bucket, "storageKey": f"{prefix}/{owner_id}/{digest}.{extension}",
             "byteSize": path.stat().st_size, "sha256": digest, "contentType": content_type}
    metadata = {"sha256": digest}
    if dimensions:
        metadata.update(width=str(dimensions[0]), height=str(dimensions[1]))
    try:
        with path.open("rb") as stream:
            client.put_object(
                **asset_parameters(asset), IfNoneMatch="*", Body=stream, ContentLength=asset["byteSize"],
                ContentMD5=checksum, ContentType=content_type, CacheControl="private, no-store", Metadata=metadata,
            )
    except ClientError as error:
        if error.response.get("ResponseMetadata", {}).get("HTTPStatusCode") != 412:
            raise
    verify_asset(asset)
    return asset


def link_clock_asset(asset, photo_id):
    _, client = clock_r2()
    source = verify_asset(asset)
    clock = {**asset, "storageKey": f"clock/{photo_id}/{asset['sha256']}.png"}
    try:
        verify_asset(clock)
    except ClientError as error:
        if error.response.get("ResponseMetadata", {}).get("HTTPStatusCode") != 404:
            raise
        client.copy_object(
            **asset_parameters(clock), CopySource=asset_parameters(asset), CopySourceIfMatch=source["ETag"],
            MetadataDirective="REPLACE", Metadata=source["Metadata"], ContentType="image/png",
            CacheControl="public, max-age=31536000, immutable",
        )
        verify_asset(clock)
    return clock["storageKey"]


def open_asset(asset):
    _, client = clock_r2()
    remote = client.get_object(**asset_parameters(asset))
    size = remote["ContentLength"]
    if not 0 < size <= MAX_IMAGE_BYTES:
        remote["Body"].close()
        raise ValueError("Invalid AWIM image size.")
    return remote["Body"], size
