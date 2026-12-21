# AWIM capture API for Time V3 Agent

Apply migrations through 0005 with the [production runbook](../../README.md#production-updates).
Restart AWIM and the Node clock API after verification. Configure
`AWIM_CAPTURE_TOKEN` in AWIM and the same service credential in the Agent
backend. The Agent backend sends `Authorization: Bearer <token>` and
`X-AWIM-Owner: <stable authenticated Agent person ID>` on every request.
Derive the owner from the authenticated session or device on the backend.
The phone and browser use their normal Agent authentication.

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

1. Keep the finished HDR image in the Agent's upload storage and retain its
   original filename. POST `{"filename":"_NL16381-HDR.png"}` to
   `/v1/shoots/{slug}/match`. AWIM parses the batch format and checks the
   frame range. Responses include `matched`, `ambiguous`, or `unmatched`
   and the candidate records. Route ambiguous and unmatched results to review.
2. Once selected, POST multipart form data to
   `/v1/shoots/{slug}/photos/{photoId}/finalize`. Send the original file as
   `image`. Include `confirm_match=true` after manual review if AWIM cannot
   match that photo uniquely. If the image lacks a usable camera timestamp,
   send the reviewed camera capture time as `camera_capture_utc`. Local camera
   timestamps without an embedded offset use the saved `TZOffset` before AWIM
   subtracts `CamTimeError`. The phone
   timestamp stays separate and does not drive matching or calculations.
3. Optionally send `calibration_id` from the person's saved camera calibrations.
   Otherwise AWIM loads the bundled [Sony a7 III / Sony 20 mm calibration](../calibrations/sony-a7-iii-20mm.json).
   AWIM runs the tagger and returns `photoId`, `basename`, and
   `awimTag` plus `uploadedFilename`. AWIM saves the full original filename
   in `UploadedFilename`, even when a manually confirmed upload has a different
   stem from the planned candidates.
   Finalization accepts PNG and JPEG up to 100 MiB and uses the image as
   supplied. It does not publish to a public clock or keep a copy of the image.

If capture returns HTTP 503, check the server token configuration.
If only finalization returns 503, check that the bundled calibration file is
present in the deployed checkout and readable by the AWIM service.

## Camera calibration

Apply migration 0008 before saving or listing calibrations. Agent keeps the JPG
in its private Files catalog and sends the same file to AWIM for fitting.

- `GET /v1/calibrations` lists the authenticated person's saved calibrations.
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
