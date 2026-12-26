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
