# AWIM Recipes (Task Runner)

This file is the canonical list of CLI tasks for AWIM. Each task operates on files under `working/` by default.

Command pattern:
`python -m awim <task> [--root PATH] [--group-id ID]`

Run these commands from the Time V3 repository root so Python can resolve the
`awim` package. For example, run `python -m awim list`.

Common commands:
- `python -m awim list` prints the task list.
- `python -m awim recipes` prints the path to this file.

Tasks:
- `lightroom-timelapse-xmp-process` — Process XMP files in `working/`, add sun/moon tags, write CSV snapshots, and update XMPs.
- `generate-metatext-files` — Generate JSON metadata files for every file in `working/`.
- `cam-calibration` — Generate `cam_awim.json` from `working/calimage.jpg` and the editor's `working/calibration-measurements.json`. The legacy XLSX input remains available as `working/calspreadsheet.xlsx`.
- `add-camfilenames-todb` — Insert camera file basenames from `working/` into the database.
- `generate-image-tags` — Build AWIM tag JSONs and copy images for a batch group ID. Requires `--group-id`. Uses the batch's saved calibration when selected. For an offline calibration, put one camera `cam_awim.json` file in `working/`.
- `parse-brightstar-text` — Parse `working/V_50.txt` into CSV outputs.
- `db-update` — Run database constellation name updates.

Notes:
- `--root` changes the working directory used by file-based tasks. The default is the monorepo's `awim/` directory.
- All tasks run synchronously in-process and assume local files are prepared.

For an HDR photo, record the possible finished-image stems in
`photos_awim.CameraReference.candidateImageStems`. Stage one finished image whose stem matches
an entry before running `generate-image-tags`. The matched stem supplies
the camera portion of a new `Basename`. After successful tagging,
`UploadedFilename` holds the original filename, including its extension. An existing `Basename` is reused.
