# Time V3 clock images

Each published photo has one PNG in R2. The key has the form
`clock/<photo_id>/<file-sha256>.png` and is recorded in
`photos_awim.ClockImageObjectKey`. Replacements get a new URL. `Basename` is
a human-readable label and provides matching for the one-time backfill.

## Prepare and deploy

1. Use the dedicated `time-v3-astronomical-clock` R2 bucket and object read/write
   credentials scoped to it. Keep the bucket private and publish clock PNGs
   through the Worker. Keep other files, including photo originals and
   unpublished uploads, in separate storage.
2. Deploy the Worker from the repository root. Wrangler prints its public
   URL, `https://time-v3-images.<your-subdomain>.workers.dev`. The Worker
   requests remote image transformations through `cf.image`.

   ```bash
   npx wrangler login
   npx wrangler deploy --config cloudflare/time-v3-images/wrangler.jsonc
   ```

3. Apply and verify migration `0007` before restarting the updated Node API.
   Install the API dependencies from its lockfile using Node 20 or newer.
   Use [api/.env.example](../../api/.env.example) as the template. Set the
   `R2_*` variables in `api/.env` where you run the publishing command. The
   Worker accesses R2 through its bucket binding in `wrangler.jsonc`.

   ```dotenv
   R2_BUCKET=time-v3-astronomical-clock
   R2_ACCOUNT_ID=
   R2_ACCESS_KEY_ID=
   R2_SECRET_ACCESS_KEY=
   # R2_ENDPOINT can override the default S3 endpoint.
   ```

4. Deploy the API before the updated clock client. Rows without object keys
   still use `api/public/clockimages`. With the old client still deployed,
   publish one existing photo by ID using the command below. Check its
   original and resized PNGs directly on the Worker. Once they work, set
   `CLOCK_MEDIA_BASE_URL` to the public URL Wrangler printed and restart
   `tv3clock-api`. Review the dry-run output before backfilling the rest.

   ```bash
   npm --prefix api run clock-images -- backfill
   npm --prefix api run clock-images -- backfill --commit
   ```

   The default directory is `api/public/clockimages`. Use an absolute path to
   scan a different directory. The command reports missing, unmatched, and
   ambiguous files. Only tagged photos in public clock or glockenspiel
   groups are eligible. The backfill can be rerun to pick up unlinked rows.

5. Open the gallery and both glockenspiels. Check a large transparent PNG
   through the actual Worker at phone, HD, and UHD sizes. Verify PNG content,
   dimensions, transparency, and overlay alignment. Resized responses should
   have a successful `Cf-Resized` header. A 3240 × 2160 master fits the UHD
   box directly and skips resizing. Keep local files available for rollback
   until all intended photos and clients use the new delivery path.

## Publish another photo

After generating the AWIM tag and adding the photo to a public group, export
the full calibrated frame as a transparent PNG. For a 3:2 landscape export,
3240 × 2160 is a good 4K target.

```bash
npm --prefix api run clock-images -- publish 123 /absolute/path/to/export.png
npm --prefix api run clock-images -- publish 123 /absolute/path/to/export.png --commit
```

Use `--replace` to change an existing link to a different PNG. The command
checks the source limits and calibrated aspect ratio, uploads and verifies
the object, then records the key. Older objects may still be publicly
accessible through their old URLs. Replacing or unlinking a photo is
separate from deleting its published files and purging their cached URLs.
