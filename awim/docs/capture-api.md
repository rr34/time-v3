# AWIM capture API for Time V3 Agent

Apply migrations through 0005 with the [production runbook](../../README.md#production-updates).
Restart AWIM and the Node clock API after verification. Use the
[AWIM and Clock Admin settings](../../api/CLOCK_ADMIN.md#access-for-one-agent-person).
Agent calls AWIM directly with `AWIM_ADMIN_TOKEN` and sends the authenticated
`people.person_id` as `X-AWIM-Owner`. The phone and browser use their normal
Agent authentication.

AWIM owns the database writes. Keep these capture calls on the regular
Agent web/mobile backend. The Clock MCP is a separate consumer interface.

## Capture during a shoot

1. Use `GET /v1/shoots` to list the person's shoots. Create a new one with
   `PUT /v1/shoots/{slug}`. Include the camera clock settings if known.
   A retry with the same settings returns the existing shoot.
2. Use `GET /v1/shoots/{slug}` to reopen a shoot and see saved photos and the
   saved clock defaults and suggested `nextLastFrameId`. Show the literal
   filename preview in the UI.
   A shoot is a `photos_groups` row of type `batch`, with photos linked through
   `photos_groups_join`.
3. On **Record photo**, generate a UUID and capture an ISO 8601 phone timestamp.
   POST them with the last frame ID. Reuse the UUID on network retries. AWIM
   saves a photo and its batch membership together. Show the saved frame range
   and advance the suggested frame only after the server acknowledges the save.

Example shoot settings for `PUT /v1/shoots/december-test`:

```json
{
  "slug": "december-test",
  "name": "December test",
  "filenamePrefix": "_NL16",
  "frameDigits": 3,
  "filenameSuffix": "-HDR",
  "defaultBracketSize": 5,
  "CamTimeError": 3,
  "TZOffset": -5.5
}
```

Call `GET /v1/locations` to list selectable town squares. To apply settings
to all photos currently in a shoot, send the fields to change to
`PATCH /v1/shoots/{slug}`, for example:

```json
{"CamTimeError": 3, "TZOffset": -5.5, "locationId": 12}
```

The same PATCH accepts any changed `name`, `filenamePrefix`, `frameDigits`,
`filenameSuffix`, or `defaultBracketSize`. It returns the same shoot details
as GET. The slug stays fixed. Previously recorded photos keep their original
filename format for matching, and new photos use the updated format.

Use `PATCH /v1/shoots/{slug}` with `{"calibrationId": 42}` to select one of the
person's saved camera calibrations for the batch. Use `null` to clear the
selection. The batch returns its current calibration ID, and finalized photos
return the ID that generated their own AWIM tags.

`CamTimeError` is in seconds and is positive when the camera runs ahead.
`TZOffset` is signed hours east of UTC. New photos inherit the saved shoot
clock defaults for fields omitted from `measurements`. Supply a value or
explicit `null` there to override a default for one photo.

The bulk request updates the supplied clock defaults on the shoot and copies
them to its current photos. `locationId` is applied to the current photos
only. The UI can supply it at the top level when it creates another photo.
Omitted fields in the bulk request leave their values alone. Explicit `null`
clears the field. Each photo returns `locationId` and `distanceFromCenter` in
meters. A town square on a managed shoot photo survives automatic clustering.
Clear `locationId` to allow reassignment. Existing AWIM tags keep the
calculated values from when they were generated.

Example body for `POST /v1/shoots/december-test/photos`:

```json
{
  "requestId": "1848bd58-406b-4374-a24f-ccbb062847ab",
  "recordedAtUtc": "2026-12-18T21:04:12.531Z",
  "lastFrameId": "385",
  "measurements": {
    "SiteName": "Clock site",
    "Latitude": 40.229,
    "Longitude": -83.2092,
    "ArtSource": "direct from user",
    "Artifae": 9.2,
    "AzSource": "offset from reference object",
    "AzRefObj_Shape": "rectangle",
    "AzRefObj_OneSideActualAz": 352,
    "AzRefObj_GuessAz": 350,
    "RefTripodDirectionMoved": "right",
    "RefTripod1": 0,
    "RefTripod2": 14
  }
}
```

That record covers `381` through `385`. The returned `cameraReference`
contains the effective range, bracket size, and `candidateImageStems`. You
can supply explicit `candidateImageStems` when recording; large ranges can
be matched by frame number without materializing every stem. Frame IDs travel as strings.
Use `bracketSize: 1` for a single shot. Supply `firstFrameId` to override
the start of the range. `PATCH /v1/shoots/{slug}/photos/{photoId}` accepts
the measurement fields directly and edits an unfinished record. The public `/openapi.json` document describes the full request shapes.

## Upload and review

The **clock transparency** is the image AWIM previews and finalizes. Attach
one or more full-resolution original JPEGs for the same photo. AWIM stores
the JPEGs unchanged in the Time v3 R2 bucket under `originals/` and records
their bucket and object key in `awim.photo_original_images`. The transparency and all originals
share one flat `photos_awim.SourceImageMetadata` archive on that photo row.
Transparency fields use their existing keys, and original fields use keys such
as `originals.12.exif.Exif.Photo.DateTimeOriginal`.

Apply Time v3 migration `0012` and install the Python requirements before
restarting AWIM. AWIM can use the existing clock `R2_*` values in `api/.env`
if the service can read the file. Otherwise put the bucket, account ID or
endpoint, and bucket-scoped object read/write credentials in `awim/.env`.
Keep direct public bucket access disabled. The public clock Worker serves
`clock/<photo_id>/<hash>.png` keys. Agent downloads originals through the
authenticated AWIM API. Temporary working files are discarded after parsing.

On `/v1/shoots/{slug}/photos/{photoId}`, use multipart `PUT /original-image`
with an `image` part (`.jpg` or `.jpeg`, up to 100 MiB) to attach and
scan an original. Uploads of the same bytes to the same photo reuse the link.
Use GET or DELETE on `/original-images/{originalId}` to download or remove a
JPEG. POST JSON to `/original-images/{originalId}/metadata-scan` to re-scan it.
POST multipart `image` and `file_id` to `/metadata-scan` to re-scan the
transparency. Set `replaceSourceMetadata` (JSON) or
`replace_source_metadata` (multipart) to refresh that file's fields in the
shared archive. Finalization uses a reviewed time when supplied, then the
first original with a usable timestamp in attachment order, then the
transparency's time.

1. Keep the finished HDR image in Agent's upload storage and retain its
   original filename. For a filename suggestion, POST `{"filename":"_NL16381-HDR.png"}` to
   `/v1/shoots/{slug}/match`. AWIM parses the batch format and checks the
   frame range. Responses include `matched`, `ambiguous`, or `unmatched`
   and the candidate records. Route ambiguous and unmatched results to review.
2. When the user confirms an image, PUT `{"fileId":684,"filename":"_NL16381-HDR.png"}`
   to `/v1/shoots/{slug}/photos/{photoId}/image`. This saves `selectedImage` on
   the photo independently of the filename suggestion and calibration.
   Agent sends the original file to `PUT /v1/shoots/{slug}/photos/{photoId}/image-file`
   as multipart `image` and `file_id`. AWIM saves the selection and the flat
   `photos_awim.SourceImageMetadata` archive together. Use DELETE on
   that route to remove the selection while keeping the file in Agent.
3. Save a camera calibration for the batch and POST multipart form data to
   `/v1/shoots/{slug}/photos/{photoId}/finalize`. Send the stored file as
   `image` and include its `file_id` when the photo has a saved image selection.
   For older captures without a saved selection, send `confirm_match=true`
   after manual review if AWIM cannot match that photo uniquely. If the image lacks a usable camera timestamp,
   send the reviewed camera capture time as `camera_capture_utc`. Local camera
   timestamps without an embedded offset use the saved `TZOffset` before AWIM
   subtracts `CamTimeError`. The phone timestamp stays separate. Tagging
   searches EXIF, XMP, IPTC, and PNG text for fields identified as original
   capture or photo creation time. It also recognizes EXIF GPS date and time.
   File modification and export timestamps are retained as metadata.
4. AWIM loads the batch's saved calibration from the database and checks
   that the finished image matches its frame. Clients may send the batch's
   `calibration_id` to guard against concurrent changes. AWIM saves the photo's
   tag and calibration ID together and returns `photoId`, `basename`,
   `awimTag`, `calibrationId`, and `uploadedFilename`. It saves the full original filename
   in `UploadedFilename`, even when a manually confirmed upload has a different
   stem from the planned candidates.
   Finalization accepts PNG and JPEG up to 100 MiB and uses the image as
   supplied. It does not publish to a public clock or keep a copy of the image.

To inspect azimuth and artifae before finalizing, POST multipart
`image`, `file_id`, and `calibration_id` to
`/v1/shoots/{slug}/photos/{photoId}/preview-angles` after saving the image and
batch calibration. The preview uses the saved measurements and the same lens
and azimuth/artifae calculations as finalization. It returns `center` as
`[azimuth, artifae]` and a 7×7 `grid` of `{x, y, azArt}` samples. Image
positions are fractions measured from the top left. This operation does not
write a tag or require the capture timestamp.

Migration `0010` adds the private flat metadata archive. Namespaced keys
identify parsed fields, and numbered keys retain duplicate PNG chunks and
JPEG segments. Binary payloads are base64 text and original XMP packets are
also saved. The archive stays private in MariaDB. An image attachment saves
the archive even if the file has no usable capture time. Finalization can
refresh the archive for an existing selection and keeps it if tag generation
needs a reviewed time. The archive limit is 8 MiB, with an explicit error
for larger metadata.

If capture returns HTTP 503, check the server token configuration.

## Camera calibration

Apply migration 0008 before saving or listing calibrations. Agent keeps the JPG
in its private Files catalog and sends the same file to AWIM over loopback for
fitting. Calibration JPGs can be up to 100 MiB.
Migration 0009 adds batch calibration selection and the photo's calibration
reference. Existing photo tags remain usable for clock publication.

- `GET /v1/calibrations` lists the authenticated person's saved calibrations.
- `GET /v1/calibrations/{calibration_id}` returns the saved measurement JSON,
  AWIM tag, original filename, and private Agent file ID for review.
- `POST /v1/calibrations/fit` accepts multipart `image` (JPG), `file_id`
  (the Agent file ID), and `measurements` (the JSON downloaded from the editor).
- `PUT /v1/calibrations/{save_request_id}` accepts the same form and saves the
  fit. Use a client-generated UUID and reuse it when retrying the same save.
  AWIM assigns a separate numeric `calibrationId` for photo finalization.

The version 1 measurements include `cameraName`, `lensName`, `focalLengthMm`,
`distanceCm`, `quadrant`, `imageSize` as `[width, height]`, `targetPixel` for the
clicked board center, and `points` as `{boardCm, pixel}` pairs. Board X increases
rightward and board Y upward. Pixel X increases rightward and pixel Y downward
in the upright JPG. A skipped point has `pixel: null`. Both write routes return
`awimTag`, `calibrationId` (null during preview), and `projectedPoints` in the
same order as the submitted points.
