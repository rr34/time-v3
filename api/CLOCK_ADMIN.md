# Clock management API

Time V3 owns clock publication. Agent can call this API after a photo has
been recorded and finalized through the existing AWIM capture API.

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
   publishing and image review require a browser session. A linked device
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
`R2_*` settings for publishing. MariaDB migration `0007` is required.

## Browse

| Method and path (relative to the base above) | Response |
| --- | --- |
| `GET /groups` | Public clock and glockenspiel destinations as `{groupId, slug, name, type}` |
| `GET /photos` | Photo catalog, including legacy and unpublished photos. Optional `groupId` filter |
| `GET /photos/{photoId}` | The photo summary plus its current `groups` |

List routes return `{items, nextAfterId}` with ascending IDs. Pass
`afterId=nextAfterId` to continue until the cursor is null. `limit` defaults
to 50 and accepts 1–100. Photo summaries include `photoId`, `basename`,
`uploadedFilename`, `siteName`, `description`, `capturedAtUtc`,
`hasAwimTag`, `clockImageObjectKey`, and `imageUrl`. Published photos also
include `imageVariants`.

## Publish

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

Photo and group changes beyond browsing and publishing are separate
operations. The current CLI can still replace an existing PNG.
