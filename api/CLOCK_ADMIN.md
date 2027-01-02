# Clock management API

Time V3 owns the clock photo catalog. Agent manages which clocks, tags, and
glockenspiels include each photo and which town square it belongs to.

## Access for one Agent person

1. Use a separate token for each service. Tokens accept 48–128 ASCII letters
   and digits and match case exactly. `openssl rand -hex 32` generates a
   compatible token. Set `AWIM_ADMIN_TOKEN` in Agent and Time V3's `awim/.env`.
   Set `CLOCK_API_ADMIN_TOKEN` in Agent and Time V3's `api/.env`.
2. Set `AWIM_ADMIN_PERSON_ID` in the Agent backend to the integer primary key
   `timev3_identity.people.person_id` for the person who manages AWIM and the
   clock. The same value is available as `person.personId` from Agent's
   `GET /api/auth/session`.
3. Agent checks the authenticated person's ID for both services. Clock
   management and image review require a browser session. A linked device
   belonging to that person can use AWIM capture.
4. Agent calls `http://127.0.0.1:5001/v1/clock-admin` over loopback with the
   clock API token. Keep the token server-side. Time V3 checks the direct
   socket's peer address and the token before reading the request body.

On Hostwinds, add these locations to each public nginx server block that
proxies `/api/` to Time V3. Nginx itself connects over loopback, so the peer
address check accepts its connection too. The public block keeps the
management API accessible only to callers on the host.

```nginx
location = /api/v1/clock-admin { return 404; }
location ^~ /api/v1/clock-admin/ { return 404; }
```

Verify that `GET /api/v1/clock-admin/groups` on the public hostname returns
404 and that the direct loopback URL returns 401 without a token and 200
with it. In Agent, verify that only Nate's browser session can browse and
publish.

The Time V3 API process needs `CLOCK_MEDIA_BASE_URL` and the clock bucket's
`R2_*` settings for publishing. Apply the database migrations through `0015`.

## Photo catalog

| Method and path (relative to the base above) | Response |
| --- | --- |
| `GET /groups` | Configured clocks, tags, and glockenspiels as `{groupId, slug, name, type, visibility}`. Visibility is `public` or `unlisted` for clocks and `null` for other groups. |
| `GET /locations` | Town squares as `{locationId, name, latitude, longitude}` |
| `GET /photos` | All photos and their memberships. Optional `groupId` filter |
| `GET /photos/{photoId}` | The photo summary and its current `groups` |
| `POST /groups` | Create a clock or tag with `{type, name, slug?, visibility?}`. Clock slugs can be derived from the name. Clocks default to public. |
| `PATCH /groups/{groupId}` | Set a clock’s visibility with `{"visibility":"public"}` or `{"visibility":"unlisted"}`. Returns the updated clock. |
| `POST /groups/{groupId}/photos` | Add `{photoIds}` to an existing clock or tag. Returns `{group, photoIds, addedCount}`. |
| `POST /locations` | Create a town square with `{name, latitude, longitude}` |
| `PATCH /photos/{photoId}` | Set `locationId` or change memberships with `addGroupIds` and `removeGroupIds`. Returns the updated photo. |

List routes return `{items, nextAfterId}` with ascending IDs. Pass
`afterId=nextAfterId` to continue until the cursor is null. `limit` defaults
to 50 and accepts 1–100. Photo summaries include `photoId`, `basename`,
`uploadedFilename`, `siteName`, `description`, `capturedAtUtc`,
`hasAwimTag`, `clockImageObjectKey`, `imageUrl`, `locationId`, `locationName`,
and `groups`. Photos with a clock image also include `imageVariants`.

A photo update can set a town square or clear it with `locationId: null`.
Location assignment also refreshes the photo’s distance from the town center.
Each membership array accepts up to 100 distinct group IDs. The update applies
all requested changes together and leaves other memberships in place. Clock,
tag, and glockenspiel memberships are shared with the existing clock display
queries.

The batch add accepts 1–1,000 distinct photo IDs and validates all photos
and the target together before adding memberships. Photos already in the
clock or tag count as successful selections and are excluded from
`addedCount`.

Public clocks appear under their town squares in the directory. Unlisted
clocks stay out of the directory and tag-only browsing. Anyone with their
direct `/?clock=your-slug` link can open them, install them, and play their
Glockenspielen. You can publish photos to either kind of clock.

## Clock image transfer for existing callers

Send `PUT /groups/{groupId}/photos/{photoId}` with the finished transparent
PNG as the raw request body and `Content-Type: image/png`. The 100 MB
limit applies to the PNG bytes. Use the full calibrated frame. Agent should
resolve the selected private file through the signed-in user's file catalog
and send its bytes from the backend.

Time V3 validates the PNG container, checks for transparency information and
the calibrated aspect ratio, and verifies the stored R2 object. It then
commits the image key and membership together in MariaDB. The command
publishes the supplied file, so review the sky mask before invoking it.

Success returns HTTP 200 with `photoId`, `group`, `clockImageObjectKey`,
`imageUrl`, `width`, `height`, and `byteSize`. Retrying with the same PNG is
safe, and sending the same PNG to another group adds that membership. An
existing different image returns 409. The gallery fetches the published
image from Cloudflare directly.

Common responses include 401 for a rejected credential, 404 for an unknown
photo or destination, 409 for a missing tag or a conflicting publication,
413 for an oversized file, 415 for a wrong content type, 422 for an invalid
PNG or aspect ratio, and 502 for a failed R2 operation. A 503 with
`Retry-After` indicates that another upload is in progress. Error responses
use `{error: string}`.

The Clock API’s command-line image tool can replace an existing stored PNG.

## Clock scene exports

Apply AWIM migration `0016` before enabling exports. Choose a private passphrase
of at least 16 characters and set it as `CLOCK_SCENE_EXPORT_TOKEN` in the Time V3
API environment. Spaces and punctuation are allowed. Quote the value when
setting it in `api/.env`. Open a clock with
`?clock=dublin&sceneexport=1`, wait for the standard Clock Gallery view to load,
and choose **Clock options → Send scene to Agent**. Enter the same passphrase
when asked. After the first successful save, it stays in memory
for that page. The URL flag only controls menu visibility.

The browser sends a bearer-authenticated POST to `/v1/clock-scenes` with
`passphrase.` followed by the base64url-encoded UTF-8 passphrase as the bearer
value. Existing alphanumeric tokens also work directly as bearer values.
The successful response contains `{sceneId}`. Agent reads the library with
its existing server-side clock admin credential.

| Method and path (relative to the clock-admin base) | Response |
| --- | --- |
| `GET /scenes` | Paginated `{items, nextAfterId}` with each scene’s ID, clock slug, photo ID, location, industrial moment, save time, and schema version. Supports `afterId` and `limit`. |
| `GET /scenes/{sceneId}` | The scene metadata and its saved export in `scene`. |

### Version 2 input props

| Field | Meaning |
| --- | --- |
| `sceneId` | Time V3’s export ID. Agent assigns its editing sequence separately. |
| `industrialMomentUtc` | The time the clock strings were showing when the scene was captured, including any clock time offset. Use as off-screen publishing metadata and as the starting instant for the Sun readout. |
| `scene.composition` | Width 1080, height 1350, 30 fps, and a 9-frame dissolve. |
| `scene.photo` | Content-addressed `imageUrl`, native overlay coordinate `width` and `height`, and `imageOpacity` for foreground compositing. |
| `scene.sky` | Inline SVG in `svg`, the original playback cycle length in `durationSeconds`, and the selected gallery sweep’s ordered UTC samples in `moments`. Read the first and last samples for the sky window. Any celestial hour marks visible at capture are saved as a static group inside the same SVG. |
| `scene.clockStrings` | `location`, date `locale`, `timeZone`, and `dateFormat`, ordered `sunEvents` with `kind` and `atUtc`, the clock’s `css` with its numeric font embedded, and optional `text` with the complete plain-text Sun and Moon readout at `industrialMomentUtc`. New captures include the text. |

The gallery currently exports either a one-hour sweep with 21 samples or a
six-hour sweep with 31 samples. The sky window follows the gallery preset.
The API also returns `centerAtUtc` as a compatibility alias for
`industrialMomentUtc`. For saved version 1 scenes, both fields contain the
original one-hour midpoint.

Use one fixed crop in source-image coordinates. Put the SVG behind the photo at
the same scale and apply the crop to both together, keeping the celestial hour
marks in the SVG. Mount the SVG inline and
pause its SMIL animations. For a normalized sweep progress from 0 to 1, seek
with `svg.setCurrentTime(progress * durationSeconds)`. For the final frame,
seek just before the cycle boundary to keep the last sky state visible.
Drive the seek from the sky clip’s local frame so the worker can render frames
independently and repeatably.

For the context card, add `Math.floor(cardFrame / fps)` seconds to
`industrialMomentUtc`. At that instant take the latest Sun event at or before it and the
first event after it. Format the two differences as `H:MM:SS`, with the first
counting up and the second counting down. The line is
`{elapsed} since {previous kind}, {remaining} until {next kind}`. Use the
clock CSS classes `clock-strings`, `clock-strings-section--sun`, and
`clock-strings-value` for the relevant styles. Put the date and location on
their own lines. Fit the three-line block to width with side padding, keeping
the font scale stable as the seconds tick. Scene order, card duration, sweep
duration, crop, and worker job submission belong to the Agent edit.
