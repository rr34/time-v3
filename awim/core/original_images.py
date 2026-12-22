"""AWIM-owned storage for the full-resolution original JPEGs."""
from hashlib import sha256
import logging
import os
from pathlib import Path
import re
from shutil import copyfileobj
from uuid import uuid4


def storage_path(key):
    if not re.fullmatch(r"[0-9a-f]{32}\.jpg", key):
        raise ValueError("Invalid original JPEG storage key.")
    root = os.environ.get("AWIM_ORIGINAL_IMAGE_DIR")
    if not root or not Path(root).is_absolute():
        raise ValueError("Configure AWIM_ORIGINAL_IMAGE_DIR as an absolute directory.")
    return Path(root) / key


def content_sha256(source):
    digest = sha256()
    with source.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def store(source):
    key = f"{uuid4().hex}.jpg"
    destination = storage_path(key)
    with source.open("rb") as input_stream, destination.open("xb") as output_stream:
        try:
            os.fchmod(output_stream.fileno(), 0o600)
            copyfileobj(input_stream, output_stream)
            output_stream.flush()
            os.fsync(output_stream.fileno())
        except OSError:
            destination.unlink(missing_ok=True)
            raise
    return key


def remove(key):
    try:
        storage_path(key).unlink(missing_ok=True)
    except (ValueError, OSError):
        logging.getLogger(__name__).exception("Could not remove unlinked original JPEG %s", key)
