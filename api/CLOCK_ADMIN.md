# Clock management API

Time V3 owns clock publication. Agent can call this API after a photo has
been recorded and finalized through the existing AWIM capture API.

## Access for one Agent account

Nate signs in to Agent as usual. Agent authorizes one account for every
clock management operation. Time V3 authenticates the Agent backend with
one shared token. The account ID lives in Agent's configuration.

1. Generate a dedicated token with `openssl rand -hex 32`. Set
   `CLOCK_ADMIN_TOKEN` to the same value in Time V3's `api/.env` and in
   the Agent backend's environment. Keep it separate from
   `AWIM_CAPTURE_TOKEN`. The token stays valid until replaced or removed.
   An empty or invalid value disables these routes in Time V3.
2. Set `CLOCK_ADMIN_ACCOUNT_ID` in the Agent backend to Nate's numeric
   account ID. Use the `account.accountId` returned by Agent's
   `GET /api/account/people` while signed in as Nate.
3. On every management request, Agent must compare the configured ID with
   the authenticated browser session's `request.timev3Auth.account.accountId`.
   Require a valid positive configured ID and an exact match. Return 401
   for a missing browser session, 403 for a different account, and keep
   management disabled if configuration is missing or invalid. Use the same
   check to decide whether to show the management UI. Authorize from the
   session alone. A selected person, a paired-node credential, or an account
   ID supplied in the request cannot grant access. Apply Agent's existing
   origin check to mutations.
4. After checking the session, call
   `http://127.0.0.1:5001/v1/clock-admin` from the Agent backend with
   `Authorization: Bearer <CLOCK_ADMIN_TOKEN>`. Keep the token server-side.
   Time V3 checks the direct socket's peer address and the token before
   reading the request body. Agent should call this URL directly, with
   redirects disabled.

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
