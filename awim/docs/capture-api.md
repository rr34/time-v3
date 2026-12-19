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
   `PUT /v1/shoots/{slug}`. The initial filename format and defaults are fixed
   on create. A retry with the same settings returns the existing shoot.
2. Use `GET /v1/shoots/{slug}` to reopen a shoot and see saved photos, clock
   defaults, the selected `locationId` and `location`, and the suggested `nextLastFrameId`.
   Show the literal filename preview in the UI.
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
  "TZOffset": -5
}
```

`CamTimeError` is seconds, positive when the camera clock is ahead. `TZOffset`
is signed hours east of UTC and accepts fractional hours such as `-3.5`.
Omitted photo clock settings inherit the shoot defaults. Explicit photo values,
including `null`, override them.

Call `GET /v1/locations` to list selectable town squares with `locationId`,
`name`, `latitude`, and `longitude`. Send `{"locationId": 12}` to
`PATCH /v1/shoots/{slug}` to assign that center to existing and future photos.
Send `{"locationId": null}` to clear the selection and let clustering assign
locations again. Each photo returns `locationId` and `distanceFromCenter` in
meters. The distance is null while either coordinate pair is missing.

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
3. AWIM loads the bundled [Sony a7 III / Sony 20 mm calibration](../calibrations/sony-a7-iii-20mm.json),
   runs the existing tagger, and returns `photoId`, `basename`, and
   `awimTag` plus `uploadedFilename`. AWIM saves the full original filename
   in `UploadedFilename`, even when a manually confirmed upload has a different
   stem from the planned candidates.
   Finalization accepts PNG and JPEG up to 100 MiB and uses the image as
   supplied. It does not publish to a public clock or keep a copy of the image.

The initial API uses the bundled calibration for every shoot. Per-shoot calibration
selection, timestamp-based matching, and public clock publishing are separate
steps. If capture returns HTTP 503, check the server token configuration.
If only finalization returns 503, check that the bundled calibration file is
present in the deployed checkout and readable by the AWIM service.
