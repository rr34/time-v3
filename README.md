# Time V3

Time V3 is an astronomical clock and photographic sky-mapping project. The
web clock displays astronomical data and overlays the sun, moon, planets, and
stars on calibrated photographs. AWIM (Astro Wide Image Mapper) is the Python
calculation and photo-metadata engine that makes those mappings possible.

This monorepo keeps the application and calculation code together while
retaining separate runtime services:

- `client/` — React and TypeScript clock interface. Vite builds it as static
  files for production.
- `api/` — Node/Express public API, photo metadata access, and AWIM proxy.
- `awim/` — Python calculations, FastAPI service, cache generation, and photo
  metadata workflows.
- `api/db/schema.sql` — MariaDB baseline before tracked migrations.

## Local commands

Each service keeps its own environment file: `client/.env`, `api/.env`, and
`awim/.env`. These files are ignored by Git.
For a new AWIM setup, copy `awim/.env.example` to `awim/.env` and fill in
the MariaDB credentials.

```bash
# Client
cd client
npm install
npm run dev

# Node API
cd api
npm install
npm run dev

# AWIM API (with the Python environment activated)
cd awim
python -m uvicorn tv3clock_api:app --reload
```

Create the AWIM environment once with:

```bash
python3 -m venv awim/.venv
awim/.venv/bin/pip install -r awim/requirements.txt
```

From the repository root, list the AWIM photo-workflow commands with:

```bash
python -m awim list
```

Run the nightly cache manually from the AWIM directory with:

```bash
cd awim
python -m tv3clock.cache_runner
```

### Run the local client against the live API

Once per checkout, create `client/.env.live` with this line. Git ignores the file.

```dotenv
VITE_BACKEND_URL=/api
```

From the repository root, start Vite in live mode.

```bash
npm --prefix client run dev -- --mode live
```

Open the localhost URL printed by Vite. Add `?clock=your-slug` to open a
specific clock. Vite forwards the clock data requests to `https://timev3.com`,
so you can preview local UI changes without running the Node API, AWIM, or
MariaDB locally.

## Production updates

Run these commands as `nate` on `hwsrv-1263600`. The live checkout is
`/srv/time-v3-astroclock4`. Nginx serves `client/dist`, PM2 runs
`tv3clock-api`, and systemd runs `awim.service`. Keep the production `.env`
files and AWIM virtualenv in this checkout. Published clock images are served
from R2 through the [clock image Worker](cloudflare/time-v3-images/README.md).

### Install the clock on Android

Open the clock's `/?clock=your-slug` link in Chrome. **Add full-screen clock**
appears when the browser can add an app icon for that clock. Tap the button and
confirm, then launch the icon to see the photo gallery in full-screen landscape.
Swipe up for the clock strings. Each clock gets a separate launcher and uses
the same web deployment.

Nginx must serve `client/dist/index.html` for `/clock-app/` routes, and forward
`/api/clock-app.webmanifest` through the existing `/api/` proxy. If the site
doesn't already have an SPA fallback, add this to the clock's server block.

```nginx
location /clock-app/ {
    try_files $uri /index.html;
}
```

For a local check, start the Node API on its default port 5000 alongside Vite.
Vite forwards the manifest request to the local API even in live mode.

### Pull and check the release

```bash
(
  set -eu
  cd /srv/time-v3-astroclock4
  git status --short
  previous_commit=$(git rev-parse HEAD)
  git pull --ff-only origin trunk
  git log -1 --oneline
  git diff --name-only "$previous_commit" HEAD

  npm --prefix api ci --omit=dev
  npm --prefix api test
)
```

For an update without a pending migration, continue to the build and restart
commands. If the update includes a migration, run the database commands first.

### Apply a database migration

Check the migration block in `api/db/migrations.sql` for writer downtime and
recovery instructions. Pause the affected writers while taking the backup and
applying the migration. For `0001`, that means photo imports and cache runs
that can update photo locations. If a migration calls for taking the serving
processes offline, use `pm2 stop tv3clock-api` and
`sudo systemctl stop awim.service` before applying it.

This block uses the server's local MariaDB socket. It stops before the backup
if the preflight finds a problem, and prints the backup path before applying
any pending schema changes.

```bash
(
  set -eu
  umask 077
  cd /srv/time-v3-astroclock4

  node_bin=$(command -v node)
  socket_path=$(sudo mariadb -Nse 'SELECT @@socket')
  migrate() {
    sudo env MYSQL_DATABASE=awim MYSQL_USER=root MYSQL_PASSWORD= \
      MYSQL_SOCKET="$socket_path" "$node_bin" api/db/migrate.mjs "$@"
  }

  migrate --plan

  backup=$(mktemp "$HOME/awim-before-migration.XXXXXX.sql")
  sudo mariadb-dump --single-transaction --quick --routines --events awim > "$backup"
  test -s "$backup"
  printf 'Backup saved to %s\n' "$backup"

  migrate --apply
  migrate --verify
)
```

For a connection using the credentials in `api/.env`, the equivalent commands
are `npm --prefix api run db:plan`, `npm --prefix api run db:migrate`, and
`npm --prefix api run db:verify`. Take the same data backup before applying.
If apply or verify fails, resolve the error before resuming the affected writers
or starting the updated services. MariaDB can commit DDL before later
statements complete. Follow the migration block's recovery instructions.

### Build and restart the changed components

Rebuild the client if its code, dependencies, or `client/.env` changed.
Nginx serves the build as soon as it is in `client/dist`.

```bash
(
  set -eu
  cd /srv/time-v3-astroclock4
  npm --prefix client ci --include=dev
  npm --prefix client run build
)
```

Run the PM2 restart if the Node API, its dependencies, or `api/.env` changed,
or if you stopped it for the migration.

```bash
pm2 restart tv3clock-api
pm2 status tv3clock-api
pm2 logs tv3clock-api --lines 50 --nostream
```

If `awim/requirements.txt` changed, stop AWIM before updating the live virtualenv.
Restart AWIM after changes to its code, dependencies, or `awim/.env`, or if
you stopped it for the migration.

```bash
# Run this block only when Python dependencies changed.
(
  set -eu
  cd /srv/time-v3-astroclock4
  sudo systemctl stop awim.service
  awim/.venv/bin/python -m pip install -r awim/requirements.txt
)
```

```bash
sudo systemctl restart awim.service
systemctl status awim.service --no-pager
sudo journalctl -u awim.service -n 50 --no-pager
```

### Verify the live clock

Open `https://timev3.com/` in a browser. The town squares should
appear immediately after the directory loads, and selecting one should show
its public clocks. Confirm the launch roster after migration `0015`, which
keeps existing clocks public. For an unlisted clock, verify that its direct
link opens the gallery and that the clock is absent from the directory.
Use the [clock admin API](api/CLOCK_ADMIN.md) to change visibility.

Set `CLOCK_SLUG` to a known clock `GroupSlug` to verify that clock. With no
slug the check uses group `1`, the legacy installed clock.

```bash
(
  set -euo pipefail
  curl -fsS -o /dev/null -w 'Clock site HTTP %{http_code}\n' https://timev3.com/
  curl -fsS -o /dev/null -w 'Clock directory HTTP %{http_code}\n' https://timev3.com/api/clock-directory
  curl -fsS -o /dev/null -w 'AWIM HTTP %{http_code}\n' \
    https://awim.timev3tech.com/openapi.json
  gallery_query=$(node -e '
    const slug = process.argv[1];
    console.log(JSON.stringify(slug ? { group_slug: slug } : { group_id: 1 }));
  ' "${CLOCK_SLUG:-}")
  curl -fsS -H 'Content-Type: application/json' \
    -d "$gallery_query" \
    https://timev3.com/api/getimageslist/query |
    node -e '
      const photos = JSON.parse(require("node:fs").readFileSync(0));
      const count = Object.keys(photos).length;
      console.log(`Gallery photos: ${count}`);
      if (count === 0) process.exitCode = 1;
    '
)
```

Check a public clock on a phone and a computer. Verify full-screen behavior,
the high-contrast toggle, and the displayed town square in Clock Strings.
The gallery query exercises the Node-to-MariaDB path.

### Maintain the migration ledger

Add new blocks at the top of `api/db/migrations.sql`. The runner applies
pending blocks in version order and records the last verified version in
`database_meta.schema_version`. Keep applied blocks unchanged. On an empty
development database, import the version-0 `api/db/schema.sql` before running
migrations. The baseline contains `DROP TABLE` statements.

## Agent photo capture

See the [AWIM capture API handoff](awim/docs/capture-api.md) for the Agent
backend contract, server settings, and phone capture and upload workflow.

## Project notes

### Filter clock photos by tag

Use comma-separated tag names in `tagsinclude` and `tagsexclude`, for example
`/?clock=your-clock&tagsinclude=night,clear&tagsexclude=test`. Photos must have
every included tag and none of the excluded tags. A URL with filters and no
clock searches across public clock groups. Tags are groups of type `tag` in
`photos_groups`, linked to photos through `photos_groups_join`.

### TODOnext, to deploy to a raspberry pi in Razor's Edge
- enable dummy locations in DB for clock strings only around the world - today!
- use the photo location for the clock location? done already?
- Label views with E, W, S, N and center azimuth / artifae.
- Text Clock and Images Clock, start with images clock instead of text. May delay some seconds, not minutes.
- make sure site reloads sufficiently to stay open indefinitely.
- permalink to all the clocks that have been made https://nathanruffing.com/timev3/
- Use the photo name from field in the DB.
- Cycle through quickly with the labels.
- Cycle through in a standard order.
- Show the development text only in a devmode setting.
- Distances of solar system objects.
- Above the the horizon after sunset / following the sun after sunset report.
- would be pretty easy to make a png overlay
- Standard glockenspiel animations by generating custom moment_arrays, possibly / probably one image at a time instead of animated, especially for the moon. ... Actually, maybe animated is possible by improving how the moon phase is shown with ChatGPT in VS Code now. See if it can figure it out.
- Glockenspiel: moon rising / setting each day for a moon cycle.
- Glockenspiel: follow a constellation?
- Glockenspiel: sunrise / sunset every week for a year?
- Glcokenspiel: sun at high noon every week for a year.


## todo eventually
- TODO: review data transfer size between awim / api / client (compression, paging, or streaming).
- generate high-res PNG overlays of photos for a single moment in time for nice astrophotography posters or for a sequence of photos for time lapse videos.
- Rising, peaking, setting objects like a current events for the user in clock strings.
- optimize for phones
- the progress indicator is out of sync from the animation. Fix.
- make a sequence feature in addition to groups, probably integrated with groups?
- reduce the size of the strings / gallery toggle. Make toggle instead of selector.
- make addhours a slider if there is an efficient way to do it?
- I think the app can save multiple SVG animations, but can it save multiple images? 20 images? or get PNG files from backend each time displayed?
- add equinoxes and solstices to clock strings.
- add distances to the display.
- maybe add possibility of a background layer L2? L3 is the svg L4 is the foreground. No, probably unnecessary complication.
- TODO: since awim tags are official source of duplicate information, clock could be able to regenerate the whole relevant portion of the DB with the awim tags from its files (not important for a while)
- parse bright star catalog (and send file to Aaron and Ahmed).
- frontend needs to be able to generate and work with transparency files to determine if objects are visible / above the horizon, etc. See awim_png_littleblur = awim_png.filter(filter=BoxBlur(pxs_per_minute*5)) and awim_png_bigblur = awim_png.filter(filter=BoxBlur(pxs_per_minute*17))
# animation problems
- limit the distance off screen the celestial bodies can go to improve animation. Ensure the animation runs only on screen then the bodies stay close off-screen but transparent until they appear again.
- the problems are mostly with the beginning and end of an animation and they are not as bad with shorter step size, like 15 minutes. 
# Coordinate Types
- SkyCoords specific to object and moment for solar system objects. Once calculated, quickly convertable to RADec and AzArt. Can be created quickly for stars using known RADec.
- RADec specific to object only for stars, same for all moments and earth locations. Specific to moments and objects for solar system objects and when RA Dec is calculated, AzArt is easy.
- AzArt specific to moment and earth observation locations.
- Pixel positions specific to moments, locations, images. Always need AzArt to get pixel positions.
# Functions List
- calculate_astro_data -> rename to calculate_solarsystem_data(): With a list of moments and earth location, respond with solar system objects RA, Dec, Az, Art, (distances in AU for fun) (I think RA Dec is useful to save time when later calculate the AzArt from any Earth location at the same time for a clock using global images)
- RADec_to_AzArt(): Maybe combine with previous since the previous already making SkyCoord objects. With a list of moments, RADec coordinates (from stars data) and earth location respond with AzArt. Previously I omitted stars, but now that I'm going to include stars, the simple step of converting RADec to AzArt is necessary. This is also pure AstroPy. This might end up being an addition to the astropy data function where the ERFA step is simply skipped.
- Concatenate the solar system data to the stars data because from this point on, the calculations are the same for solar system / stars.
- astro_data_to_image(): With awim tag dictionary, moments, and AzArts, respond with ImageAnimations table.
- With a list of ImageAnimations tables and some method of selecting moments, create ImageSelection tables.
- Other per the schema below
# Object Dictionary
This is not by time nor by image, and contains what each object looks like. Moon will require supplemental data because it is the only one that changes over time.
- type: sun, planet, star, moon
- size
- color
# Other
- AstropyData: For earth locations. Columns are body_az, body_art, body_distance (bodies x3 columns). Rows are moments, 3-minute spread. Columns are lists. Quantity 1 of this table for clock where images are near each other. RA Dec easy but not needed since AzArt already produced. This is really just AstroPy data, so named as such. This should be the super-wide result of the astropy function.
- ImageAnimation: For images and time periods. Columns are body_in_bounds, body_x, body_y, opacity?, moon_phase?, moon_brightsidedirection?. Rows are moments, 3-minute spread. Columns are lists. Quantity = number images initially, then multiply by number of time periods to be animated. Add the moon to this or make a separate animation?
- ImageSelection: For moments, 5-minute spread? Columns are body_inbounds, body_x, body_y, opacity. Rows are images. Columns are lists. For selection of which image to display at a given time.

# Clock Data Retrieval and Management
- There will be 4 types of requests. Each has standard response columns and the rows are moments in time. Each response is valid for a single image and designed to streamline generation of SVG animation of the objects on the image.
- The only thing to cache is the AzArts of objects per location and time period because AzArt includes a lot of calculation and is the same for each image as long as the images are close to each other.
- Data retrieval sequence:
  - App gets awim from json.
  - App sends request dictionary which is: awim from json file + moments array + maybe clockMSL? + data request list.
  - API responds with dictionary of the following: see comment in awimlib.py file in awim project.
- Javascript represents tables as arrays of arrays, which is really lists of lists. The standard is for each row to be a list, but I think in this case it's best to make each column a list because I'm always using the tables to tick through the values in each column (not know the parameters of each row).
- If the standard animation is to show 4 hours in a 16-second animation, then I want to retrieve 5 hours of data on a 1-hour schedule. 5 hours is 300 minutes, so 300 is the max number of points I will retrieve at once.
- There will be at least two clock state variables representing the time to be shown: 1. current_time and 2. animation_time. These time variables will store just the index to the associated time in the moments array generated by the clock at initialization. The time variables in the clock will be current_minutes_since_init and animation_minutes_since_init.
- In general, components that *do not* animate should know only their current value, with the array of values stored in the app and used to setState. Components that *do* animate should have their whole array and be able to update their appearance by updating a single variable.
# Clock Conventions
- Clock is always moving. Everything is an animation to show the passage of time.
- 'Ticking' is two things
  1. The standard speed of the animation of 15 minutes per second, which is 900x real-time speed. This is fast enough to see movement, slow enough to appreciate events as they occur.
  2. This means if the clock ticks at the pace of a mechanical movement, the 'little ticks' of 18000 beats per hour, which are 5 ticks per second, 3 minutes each at the animation speed.
- 900x real-time speed means you can show:
  - 2.5 hours in a 10-second animation.
  - 3.75 hours in a 15-second animation.
  - 15 hours in a 1-minute animation.
  - 2 hours in an 8-second animation.
  - 4 hours in a 16-second animation. **Let's use this one because it's minus 1 hour to plus 3 hours.**
  - 6 hours in a 24-second animation.
  - full 24-hour day in a 96-second animation (certainly too long of an animation to show all the time).

# Done
- Overlayed a sun on an image using SVG that aligns to the image and stays there through scaling up and down.
- time string ticks
