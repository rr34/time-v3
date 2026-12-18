AWIM is part of this monorepo under `awim/`. Its FastAPI entry point is
`awim/tv3clock_api.py`, and its clock/cache modules live under `awim/tv3clock/`.

General:
- Nate decides when changes are ready and handles Git staging, commits, and
  pushes. Leave edits unstaged for his review and preserve the existing Git
  index and history.
- Keep changes scoped to this repository root unless explicitly asked.
- Prefer public URLs with `clock` (GroupSlug). `group_id` is fallback-only.
- Tags are legacy; do not add new tag-based queries.
- `groups` table uses `group_id` as PK; `GroupSlug` is for public URLs.

Cache Generation Notes (awim):
- Cache code lives under `awim/tv3clock/` (e.g., `cache_runner.py`, `cache_jobs.py`, `cache_windows.py`, `cache_logging.py`).
- Clock read paths are cache-first with direct calculation as the fallback; preserve that behavior when changing cache code.
- Use `LocationType='town_square'` (not `town_center`).
- Nightly run target is midnight at UTC-8; compute a 24-hour cache window with overlap (26 hours total processing window).
- Run `locations_cluster` first each nightly cycle.
- `locations_cluster` should check existing location rows first and only create new `auto_cluster` rows when needed:
  - outside 1 km of existing `auto_cluster`, and
  - outside 10 km of existing `town_square`.
- Prefer fewer files with clear text section headers in each file.
- Keep one log file per nightly cache run.
- Keep SQL centralized in `DBsqlstatements` where practical.
- Do not edit `astromath.py` for cache work; duplicate/modify logic in `astromath_cache.py`.
- Cache logging should write performance/run details to the `cache_logs` directory.

- artifae is the angular distance above / below the horizon throughout this project. Artifae is an arabic word for angle, like azimuth.
