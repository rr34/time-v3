-- AWIM migration ledger. Add new blocks at the top. Apply oldest pending first.
-- Applied blocks are immutable. schema.sql is the pre-migration baseline.
-- Record writer downtime, locking and recovery in each block.

-- migration 0017: shoot-azimuth-fields
-- Back up awim and pause photo writers and AWIM serving during apply. The
-- ALTERs can hold metadata locks. Replay the block to recover after interruption.

ALTER TABLE photos_awim
  MODIFY COLUMN AzSource ENUM(
    'offset from reference object',
    'celestial object in photo',
    'direct from user',
    'known camera latlong and pixel coords of point-in-photo with latlong',
    'known azimuth to pixel in photo',
    'pivot_from_ref_obj',
    'celestial_body_in_photo',
    'user_direct_entry',
    'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong',
    'known_azimuth_to_pixel_in_photo'
  ) NULL;

UPDATE photos_awim
SET AzSource = CASE AzSource
  WHEN 'offset from reference object' THEN 'pivot_from_ref_obj'
  WHEN 'celestial object in photo' THEN 'celestial_body_in_photo'
  WHEN 'direct from user' THEN 'user_direct_entry'
  WHEN 'known camera latlong and pixel coords of point-in-photo with latlong'
    THEN 'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong'
  WHEN 'known azimuth to pixel in photo' THEN 'known_azimuth_to_pixel_in_photo'
  ELSE AzSource
END
WHERE AzSource IN (
  'offset from reference object',
  'celestial object in photo',
  'direct from user',
  'known camera latlong and pixel coords of point-in-photo with latlong',
  'known azimuth to pixel in photo'
);

ALTER TABLE photos_awim
  MODIFY COLUMN AzSource ENUM(
    'pivot_from_ref_obj',
    'celestial_body_in_photo',
    'user_direct_entry',
    'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong',
    'known_azimuth_to_pixel_in_photo'
  ) NULL,
  MODIFY COLUMN AzRefObj_Shape ENUM('line','triangle','rectangle','pentagon') NULL
    COMMENT 'Number of sides to snap to: line 2, triangle 3, rectangle 4, pentagon 5.',
  MODIFY COLUMN AzRefObj_Pt1Latitude DECIMAL(8,6) NULL
    COMMENT 'Latitude of the first point defining a line or side, or of the camera for camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong.',
  MODIFY COLUMN AzRefObj_Pt1Longitude DECIMAL(9,6) NULL
    COMMENT 'Longitude of the first point defining a line or side, or of the camera for camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong.',
  CHANGE COLUMN IF EXISTS RefTripodDirectionMoved RefTripodDirectionPivoted ENUM('left','right') NULL
    COMMENT 'Left subtracts and right adds to the snapped azimuth.',
  CHANGE COLUMN IF EXISTS RefTripod1 RefTripod_BeforePivot DECIMAL(9,2) NULL
    COMMENT 'Usually zero now. A physical tripod could start at a nonzero reading, while a digital tripod can always start at zero.',
  CHANGE COLUMN IF EXISTS RefTripod2 RefTripod_AfterPivot DECIMAL(9,2) NULL
    COMMENT 'RefTripod_AfterPivot - RefTripod_BeforePivot = angle pivoted.';
-- end migration 0017

-- migration 0016: clock-scene-exports
-- Creates a separate table. Existing clock readers and writers can stay online.
-- Replay is safe. Back up this table before recovering saved exports.
CREATE TABLE IF NOT EXISTS clock_scene_exports (
  scene_id INT NOT NULL AUTO_INCREMENT,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  group_id INT NOT NULL,
  photo_id INT NOT NULL,
  clock_slug VARCHAR(100) NULL,
  center_at_utc DATETIME(3) NOT NULL,
  created_at_utc DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  schema_version SMALLINT UNSIGNED NOT NULL,
  scene_json JSON NOT NULL,
  PRIMARY KEY (scene_id),
  UNIQUE KEY clock_scene_exports_request (request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- end migration 0016

-- migration 0015: clock-visibility
-- Back up awim before this ALTER takes a metadata lock. Replay is safe.
-- Existing clocks and callers that omit visibility keep their public setting.
ALTER TABLE photos_groups
  ADD COLUMN IF NOT EXISTS ClockVisibility ENUM('public','unlisted') NOT NULL DEFAULT 'public'
    COMMENT 'Directory listing for ownerless clocks. Both values allow direct links.';
-- end migration 0015

-- migration 0014: azimuth-reference-offset-comment
-- Back up awim before this comment-only ALTER takes a metadata lock. Replay is safe.
ALTER TABLE photos_awim
  MODIFY COLUMN AzRefObj_OneSideActualAz DECIMAL(7,2) NULL
    COMMENT 'Azimuth offset from north in degrees for any one side of the reference object.';
-- end migration 0014

-- migration 0013: awim-calibration-media
-- Back up awim before this ALTER takes a metadata lock. Replay is safe.
ALTER TABLE camera_calibrations
  MODIFY COLUMN AgentFileID BIGINT UNSIGNED NULL COMMENT 'Legacy Agent file ID awaiting transfer.',
  ADD COLUMN IF NOT EXISTS ImageStorage JSON NULL COMMENT 'AWIM R2 bucket, key, and integrity metadata.';
-- end migration 0013

-- migration 0012: photo-original-r2-bucket
-- Back up awim and pause photo writers while this ALTER takes a metadata lock.
-- This only adds the bucket column. R2 object keys use the existing StorageKey.
ALTER TABLE photo_original_images
  ADD COLUMN IF NOT EXISTS R2Bucket VARCHAR(63) CHARACTER SET ascii NULL
    COMMENT 'Time v3 R2 bucket containing the original JPEG.';
-- end migration 0012

-- migration 0011: photo-original-images
-- Back up awim before applying. Replay is safe.
CREATE TABLE IF NOT EXISTS photo_original_images (
  original_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  PhotoID INT NOT NULL,
  Filename VARCHAR(255) NOT NULL,
  StorageKey VARCHAR(80) CHARACTER SET ascii NOT NULL,
  ContentSha256 CHAR(64) CHARACTER SET ascii NOT NULL,
  PRIMARY KEY (original_id),
  UNIQUE KEY photo_original_images_photo_sha256 (PhotoID, ContentSha256),
  CONSTRAINT photo_original_images_photo_fk
    FOREIGN KEY (PhotoID) REFERENCES photos_awim (photo_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- end migration 0011

-- migration 0010: photo-source-image-metadata
-- Back up awim and pause photo writers while this ALTER takes a metadata lock.
-- Replay is safe. Existing photos remain NULL until their source image is read.
ALTER TABLE photos_awim
  ADD COLUMN IF NOT EXISTS SourceImageMetadata LONGTEXT CHARACTER SET utf8mb4 NULL
    COMMENT 'Private JSON archive of embedded metadata from the selected source image, independent of awimTag.';
-- end migration 0010

-- migration 0009: batch-camera-calibration
-- Take a backup and pause photo and group writers while these ALTERs take metadata locks.
-- Both statements can be replayed. Existing batches and photos start with NULL calibration links.
ALTER TABLE photos_groups
  ADD COLUMN IF NOT EXISTS CameraCalibrationID BIGINT UNSIGNED NULL
    COMMENT 'Saved camera calibration selected for future AWIM tag generation in this batch.',
  ADD CONSTRAINT photos_groups_camera_calibration_fk
    FOREIGN KEY IF NOT EXISTS photos_groups_camera_calibration_fk (CameraCalibrationID)
    REFERENCES camera_calibrations (calibration_id) ON DELETE RESTRICT;

ALTER TABLE photos_awim
  ADD COLUMN IF NOT EXISTS CameraCalibrationID BIGINT UNSIGNED NULL
    COMMENT 'Saved camera calibration that generated this photo AWIM tag. NULL for legacy tags and calibrations loaded from files.',
  ADD CONSTRAINT photos_awim_camera_calibration_fk
    FOREIGN KEY IF NOT EXISTS photos_awim_camera_calibration_fk (CameraCalibrationID)
    REFERENCES camera_calibrations (calibration_id) ON DELETE RESTRICT;
-- end migration 0009

-- migration 0008: camera-calibrations
-- Create a separate table. Existing photo and shoot writers can continue.
-- Replay is safe if interrupted before the migration is recorded.
CREATE TABLE IF NOT EXISTS camera_calibrations (
  calibration_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT
    COMMENT 'Database-generated primary key used to select the saved calibration during photo tagging.',
  OwnerPersonID BIGINT UNSIGNED NOT NULL
    COMMENT 'Authenticated owner from timev3_identity.people.person_id. Look up the handle and display name there.',
  SaveRequestID CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
    COMMENT 'Agent-generated UUID reused when retrying the same save. Unique per owner.',
  AgentFileID BIGINT UNSIGNED NOT NULL
    COMMENT 'ID of the original calibration JPG in the owner''s private Agent Files catalog.',
  ImageFilename VARCHAR(255) NOT NULL
    COMMENT 'Original filename of the calibration JPG.',
  ImageWidth INT UNSIGNED NOT NULL
    COMMENT 'Width of the upright, full-resolution calibration image in pixels.',
  ImageHeight INT UNSIGNED NOT NULL
    COMMENT 'Height of the upright, full-resolution calibration image in pixels.',
  CameraName VARCHAR(100) NOT NULL
    COMMENT 'Camera name entered for this calibration.',
  LensName VARCHAR(100) NOT NULL
    COMMENT 'Lens name entered for this calibration.',
  FocalLengthMm DOUBLE NOT NULL
    COMMENT 'Focal length used for the calibration exposure, in millimeters.',
  DistanceCm DOUBLE NOT NULL
    COMMENT 'Measured distance from the camera to the calibration board, in centimeters.',
  Quadrant ENUM('LB','LT','RB','RT') NOT NULL
    COMMENT 'Grid quadrant relative to the board center: LB bottom left, LT top left, RB bottom right, RT top right.',
  Points LONGTEXT NOT NULL
    COMMENT 'Serialized measurement JSON: version, targetPixel for the board center, and points pairing boardCm with upright image pixel coordinates. A skipped point has a null pixel.'
    CHECK (JSON_VALID(Points)),
  awimTag LONGTEXT NOT NULL
    COMMENT 'Serialized camera AWIM tag with the fitted projection coefficients and reference frame geometry used during photo tagging.'
    CHECK (JSON_VALID(awimTag)),
  CreatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    COMMENT 'Time the calibration was first saved.',
  PRIMARY KEY (calibration_id),
  UNIQUE KEY camera_calibrations_save_request (OwnerPersonID, SaveRequestID),
  KEY camera_calibrations_owner (OwnerPersonID, CreatedAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  COMMENT='One row per saved camera calibration, including the source measurements and fitted AWIM tag.';
-- end migration 0008

-- migration 0007: clock-image-object-keys
-- Back up first. This replayable ALTER takes a metadata lock. Existing rows
-- keep their labels and use local image delivery until backfilled.
ALTER TABLE photos_awim
  MODIFY COLUMN Basename VARCHAR(100) NULL
    COMMENT 'Legacy human-readable AWIM label retained for reference. Use photo_id for identity and ClockImageObjectKey for storage.',
  ADD COLUMN IF NOT EXISTS ClockImageObjectKey VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL
    COMMENT 'R2 key for the published clock PNG. NULL until the image is published.',
  ADD UNIQUE INDEX IF NOT EXISTS photos_awim_clock_image_key (ClockImageObjectKey);
-- end migration 0007

-- migration 0006: photo-tag-groups
-- Pause photo/tag writers and take a backup. The drop takes a metadata lock.
-- Replay reuses tag groups and memberships. Drop the JSON only after checking
-- that every legacy tag is represented by a group membership.

CREATE TEMPORARY TABLE migrating_photo_tags (
  PhotoID INT NOT NULL,
  TagName VARBINARY(1024) NOT NULL,
  PRIMARY KEY (PhotoID, TagName)
) ENGINE=InnoDB;

SET @load_photo_tags = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'photos_awim' AND COLUMN_NAME = 'Tags'),
  'INSERT INTO migrating_photo_tags (PhotoID, TagName)
   SELECT DISTINCT p.photo_id, BINARY item.tag_name
   FROM photos_awim p
   JOIN JSON_TABLE(CASE WHEN p.Tags REGEXP ''^[[:space:]]*$'' THEN NULL ELSE p.Tags END,
                   ''$[*]'' COLUMNS (tag_name VARCHAR(256) CHARACTER SET utf8mb4 PATH ''$'')) item
   WHERE p.Tags IS NOT NULL',
  'DO 0'
);
PREPARE load_photo_tags FROM @load_photo_tags;
EXECUTE load_photo_tags;
DEALLOCATE PREPARE load_photo_tags;

INSERT INTO photos_groups (GroupType, GroupName)
SELECT 'tag', CONVERT(names.TagName USING utf8mb4)
FROM (SELECT DISTINCT TagName FROM migrating_photo_tags) AS names
WHERE NOT EXISTS (
  SELECT 1 FROM photos_groups g
  WHERE g.GroupType = 'tag' AND g.OwnerKey IS NULL AND BINARY g.GroupName = names.TagName
);

INSERT INTO photos_groups_join (GroupID, PhotoID)
SELECT MIN(g.group_id), t.PhotoID
FROM migrating_photo_tags t
JOIN photos_groups g ON g.GroupType = 'tag' AND g.OwnerKey IS NULL AND BINARY g.GroupName = t.TagName
GROUP BY t.PhotoID, t.TagName
ON DUPLICATE KEY UPDATE GroupID = VALUES(GroupID);

SET @drop_photo_tags = IF(
  EXISTS (
    SELECT 1 FROM migrating_photo_tags t
    WHERE NOT EXISTS (
      SELECT 1 FROM photos_groups_join pg
      JOIN photos_groups g ON g.group_id = pg.GroupID AND g.GroupType = 'tag' AND g.OwnerKey IS NULL
      WHERE pg.PhotoID = t.PhotoID AND BINARY g.GroupName = t.TagName
    )
  ),
  'DO 0',
  'ALTER TABLE photos_awim DROP COLUMN IF EXISTS Tags'
);
PREPARE drop_photo_tags FROM @drop_photo_tags;
EXECUTE drop_photo_tags;
DEALLOCATE PREPARE drop_photo_tags;
DROP TEMPORARY TABLE migrating_photo_tags;
-- end migration 0006

-- migration 0005: consolidate-photo-groups
-- Replaces the unapplied shoot-defaults block. Pause capture writers until
-- the updated services are running. Back up first. The block can be replayed.

ALTER TABLE photos_groups
  MODIFY COLUMN GroupType ENUM('clock','batch','glockenspiel','tag') NULL
    COMMENT 'Collection purpose. A batch is a photo shoot: photos taken together.',
  ADD COLUMN IF NOT EXISTS OwnerKey VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  ADD COLUMN IF NOT EXISTS FilenamePrefix VARCHAR(100) NULL,
  ADD COLUMN IF NOT EXISTS FrameDigits TINYINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS FilenameSuffix VARCHAR(100) NULL,
  ADD COLUMN IF NOT EXISTS DefaultBracketSize SMALLINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS CamTimeError INT NULL COMMENT 'Batch default camera clock error in seconds, positive when ahead.',
  ADD COLUMN IF NOT EXISTS TZOffset DECIMAL(4,2) NULL COMMENT 'Batch default camera local offset from UTC in hours.',
  ADD UNIQUE INDEX IF NOT EXISTS photo_group_owner_slug (OwnerKey, GroupSlug);

SET @move_shoot_settings = IF(
  EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'awim_shoots'),
  'UPDATE photos_groups g JOIN awim_shoots s ON s.GroupID = g.group_id
   SET g.GroupSlug = s.ShootSlug, g.OwnerKey = s.OwnerKey, g.FilenamePrefix = s.FilenamePrefix,
       g.FrameDigits = s.FrameDigits, g.FilenameSuffix = s.FilenameSuffix,
       g.DefaultBracketSize = s.DefaultBracketSize',
  'DO 0'
);
PREPARE move_shoot_settings FROM @move_shoot_settings;
EXECUTE move_shoot_settings;
DEALLOCATE PREPARE move_shoot_settings;

DROP TABLE IF EXISTS awim_shoots;
-- end migration 0005

-- migration 0004: separate-photo-reference-and-upload
-- Pause capture and photo writers. The ALTER takes a metadata lock.
-- Legacy stems are candidates. The original upload filename is unknown.
-- The runner validates the old JSON before the replayable backfill and drop.

ALTER TABLE photos_awim
  ADD COLUMN IF NOT EXISTS UploadedFilename VARCHAR(255) NULL
    COMMENT 'Original filename of the uploaded image, including its extension.';

SET @merge_camera_references = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'photos_awim' AND COLUMN_NAME = 'CamFilenames'),
  'UPDATE photos_awim SET CameraReference = JSON_SET(COALESCE(CameraReference, JSON_OBJECT()),
    ''$.candidateImageStems'', JSON_EXTRACT(CamFilenames, ''$''))
    WHERE CamFilenames IS NOT NULL AND JSON_CONTAINS_PATH(COALESCE(CameraReference, JSON_OBJECT()),
    ''one'', ''$.candidateImageStems'') = 0',
  'DO 0'
);
PREPARE merge_camera_references FROM @merge_camera_references;
EXECUTE merge_camera_references;
DEALLOCATE PREPARE merge_camera_references;

UPDATE photos_awim
SET CameraReference = JSON_SET(CameraReference, '$.candidateImageStems', JSON_ARRAY())
WHERE CameraReference IS NOT NULL AND JSON_CONTAINS_PATH(CameraReference, 'one', '$.candidateImageStems') = 0;

ALTER TABLE photos_awim
  MODIFY COLUMN CameraReference TEXT NULL COMMENT 'Bracket frame IDs, effective size, and candidate image stems.',
  DROP COLUMN IF EXISTS CamFilenames;
-- end migration 0004

-- migration 0003: awim-shoot-capture
-- Additive. The ALTER takes a metadata lock. Replay is safe after interruption.

CREATE TABLE IF NOT EXISTS awim_shoots (
  GroupID INT NOT NULL PRIMARY KEY,
  OwnerKey VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  ShootSlug VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  FilenamePrefix VARCHAR(100) NOT NULL,
  FrameDigits TINYINT UNSIGNED NOT NULL,
  FilenameSuffix VARCHAR(100) NOT NULL,
  DefaultBracketSize SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY awim_owner_shoot_slug (OwnerKey, ShootSlug),
  FOREIGN KEY (GroupID) REFERENCES photos_groups (group_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE photos_awim
  ADD COLUMN IF NOT EXISTS MomentPhoneRecorded DATETIME(3) NULL COMMENT 'UTC time recorded by the phone at the shoot.',
  ADD COLUMN IF NOT EXISTS CameraReference LONGTEXT NULL COMMENT 'Bracket frame IDs and effective size.',
  ADD COLUMN IF NOT EXISTS CaptureRequestID CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE INDEX IF NOT EXISTS awim_capture_request (CaptureRequestID);
-- end migration 0003

-- migration 0002: remove-legacy-photo-fields
-- Pause legacy photo imports during apply. The ALTER takes a metadata lock.
-- The runner checks that populated coordinates and filenames have current
-- representations before dropping the old columns. Take a data backup first.
-- The DROP can be replayed after an interruption.

ALTER TABLE photos_awim
  DROP COLUMN IF EXISTS CamFilename,
  DROP COLUMN IF EXISTS AzRefObjLatLongPt1,
  DROP COLUMN IF EXISTS AzRefObjLatLongPt2;
-- end migration 0002

-- migration 0001: photo-metadata
-- Pause photo and location writers. The ALTER can rebuild photos_awim and
-- hold metadata locks. Each statement can be replayed after interruption.

UPDATE photos_awim
SET AzSource = NULLIF(LOWER(TRIM(AzSource)), ''),
    ArtSource = NULLIF(LOWER(TRIM(ArtSource)), ''),
    Orientation = NULLIF(LOWER(TRIM(Orientation)), ''),
    RefTripodDirectionMoved = NULLIF(LOWER(TRIM(RefTripodDirectionMoved)), '')
WHERE AzSource IS NOT NULL OR ArtSource IS NOT NULL
   OR Orientation IS NOT NULL OR RefTripodDirectionMoved IS NOT NULL;

ALTER TABLE photos_awim
  ADD COLUMN IF NOT EXISTS CamFilenames LONGTEXT NULL
    COMMENT 'JSON array of candidate image stems, reduced to the matched stem after tagging.',
  MODIFY COLUMN AzSource ENUM(
    'offset from reference object', 'celestial object in photo', 'direct from user',
    'known camera latlong and pixel coords of point-in-photo with latlong',
    'known azimuth to pixel in photo'
  ) NULL,
  MODIFY COLUMN ArtSource ENUM(
    'direct from user', 'celestial object in photo', 'pixel coords on horizon',
    'pixel coords known altitude difference from camera at known distance (camera and point latlongs)'
  ) NULL,
  MODIFY COLUMN Orientation ENUM('landscape','portrait','square') NULL,
  MODIFY COLUMN RefTripodDirectionMoved ENUM('left','right') NULL
    COMMENT 'Right adds and left subtracts from the snapped azimuth.',
  CHANGE COLUMN IF EXISTS AzRefObjName AzRefObj_Name VARCHAR(100) NULL,
  CHANGE COLUMN IF EXISTS AzRefObjAzType AzRefObj_Shape VARCHAR(100) NULL
    COMMENT 'Reference shape determines the number of sides to snap to.',
  CHANGE COLUMN IF EXISTS AzRefObjOrientation AzRefObj_OneSideActualAz DECIMAL(7,2) NULL
    COMMENT 'Known azimuth of any one side of the reference object.',
  CHANGE COLUMN IF EXISTS AzRefObjGuessAz AzRefObj_GuessAz DECIMAL(7,2) NULL
    COMMENT 'Guessed azimuth of the side the camera was aligned to.',
  CHANGE COLUMN IF EXISTS AzRefObjAdjAz AzRefObj_SnappedAz DECIMAL(7,2) NULL
    COMMENT 'Reference azimuth after snapping the guess and before applying tripod movement.',
  ADD COLUMN IF NOT EXISTS AzRefObj_Pt1Latitude DECIMAL(8,6) NULL,
  ADD COLUMN IF NOT EXISTS AzRefObj_Pt1Longitude DECIMAL(9,6) NULL,
  ADD COLUMN IF NOT EXISTS AzRefObj_Pt2Latitude DECIMAL(8,6) NULL,
  ADD COLUMN IF NOT EXISTS AzRefObj_Pt2Longitude DECIMAL(9,6) NULL,
  MODIFY COLUMN RefTripod1 DECIMAL(9,2) NULL,
  MODIFY COLUMN RefTripod2 DECIMAL(9,2) NULL,
  MODIFY COLUMN Azimuth DECIMAL(7,2) NULL COMMENT 'Resolved azimuth in degrees at the photo center.',
  MODIFY COLUMN TZOffset DECIMAL(4,2) NULL COMMENT 'UTC offset in hours.',
  MODIFY COLUMN Latitude DECIMAL(8,6) NULL,
  MODIFY COLUMN Longitude DECIMAL(9,6) NULL,
  MODIFY COLUMN Tilt DECIMAL(7,2) NULL DEFAULT 0,
  MODIFY COLUMN DistanceFromCenter DECIMAL(11,2) NULL COMMENT 'Meters from the associated location center.',
  MODIFY COLUMN TerrainElevation DECIMAL(9,1) NULL,
  MODIFY COLUMN PhotoAGL DECIMAL(9,2) NULL,
  MODIFY COLUMN PhotoMSL DECIMAL(9,1) NULL,
  MODIFY COLUMN RefArt DECIMAL(7,2) NULL,
  CHANGE COLUMN IF EXISTS RefAltDiff RefArtDiff DECIMAL(7,2) NULL,
  MODIFY COLUMN Artifae DECIMAL(7,2) NULL COMMENT 'Angle above or below the horizon in degrees.',
  MODIFY COLUMN awimTag LONGTEXT NULL COMMENT 'Serialized AWIM JSON payload.';

UPDATE photos_awim
SET CamFilenames = JSON_ARRAY(CamFilename)
WHERE CamFilenames IS NULL AND NULLIF(TRIM(CamFilename), '') IS NOT NULL;

-- Preserve the original coordinate text. Backfill decimal pairs where the
-- text contains two in-range decimal numbers, with optional parentheses or brackets.
SET @coordinate_pair = _utf8mb4'^[[:space:]]*[+-]?[0-9]{1,3}([.][0-9]+)?[[:space:]]*,[[:space:]]*[+-]?[0-9]{1,3}([.][0-9]+)?[[:space:]]*$' COLLATE utf8mb4_general_ci;
UPDATE photos_awim AS photo
JOIN (
  SELECT photo_id,
         MAX(CASE WHEN point_no = 1 THEN latitude END) AS latitude1,
         MAX(CASE WHEN point_no = 1 THEN longitude END) AS longitude1,
         MAX(CASE WHEN point_no = 2 THEN latitude END) AS latitude2,
         MAX(CASE WHEN point_no = 2 THEN longitude END) AS longitude2
  FROM (
    SELECT photo_id, point_no,
           CASE WHEN point_text REGEXP @coordinate_pair
                THEN CAST(SUBSTRING_INDEX(point_text, ',', 1) AS DECIMAL(18,12)) END AS latitude,
           CASE WHEN point_text REGEXP @coordinate_pair
                THEN CAST(SUBSTRING_INDEX(point_text, ',', -1) AS DECIMAL(18,12)) END AS longitude
    FROM (
      SELECT photo_id, point_no,
             TRIM(TRIM(LEADING '[' FROM TRIM(TRAILING ']' FROM
               TRIM(LEADING '(' FROM TRIM(TRAILING ')' FROM TRIM(raw_point)))))) AS point_text
      FROM (
        SELECT photo_id, 1 AS point_no, AzRefObjLatLongPt1 AS raw_point FROM photos_awim
        UNION ALL
        SELECT photo_id, 2 AS point_no, AzRefObjLatLongPt2 AS raw_point FROM photos_awim
      ) AS raw_coordinates
    ) AS normalized_coordinates
  ) AS parsed_coordinates
  WHERE latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180
  GROUP BY photo_id
) AS coordinates ON coordinates.photo_id = photo.photo_id
SET photo.AzRefObj_Pt1Latitude = COALESCE(photo.AzRefObj_Pt1Latitude, coordinates.latitude1),
    photo.AzRefObj_Pt1Longitude = COALESCE(photo.AzRefObj_Pt1Longitude, coordinates.longitude1),
    photo.AzRefObj_Pt2Latitude = COALESCE(photo.AzRefObj_Pt2Latitude, coordinates.latitude2),
    photo.AzRefObj_Pt2Longitude = COALESCE(photo.AzRefObj_Pt2Longitude, coordinates.longitude2);
-- end migration 0001
