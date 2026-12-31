import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

const migrationStart = /^-- migration (\d{4,}): ([a-z0-9][a-z0-9-]*)$/;
const migrationEnd = /^-- end migration (\d{4,})$/;

function executableSql(text) {
  return String(text)
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/--[^\n]*/gu, "")
    .replace(/#[^\n]*/gu, "")
    .trim();
}

export function parseMigrationLedger(source, filename = "migration ledger") {
  const migrations = [];
  let current = null;

  for (const [index, rawLine] of String(source)
    .replace(/^\uFEFF/u, "")
    .replaceAll("\r\n", "\n")
    .split("\n")
    .entries()) {
    const lineNumber = index + 1;
    const start = migrationStart.exec(rawLine);
    const end = migrationEnd.exec(rawLine);

    if (start) {
      if (current) {
        throw new Error(`${filename}:${lineNumber}: migration ${current.versionLabel} has no end marker`);
      }
      current = {
        version: Number.parseInt(start[1], 10),
        versionLabel: start[1],
        name: start[2],
        startLine: lineNumber,
        lines: [],
      };
      continue;
    }

    if (end) {
      if (!current) throw new Error(`${filename}:${lineNumber}: unexpected migration end marker`);
      if (end[1] !== current.versionLabel) {
        throw new Error(
          `${filename}:${lineNumber}: migration ${current.versionLabel} ends as ${end[1]}`,
        );
      }
      const sql = current.lines.join("\n").trim();
      if (!executableSql(sql)) {
        throw new Error(`${filename}:${current.startLine}: migration ${current.versionLabel} is empty`);
      }
      migrations.push({
        version: current.version,
        versionLabel: current.versionLabel,
        name: current.name,
        label: `${current.versionLabel}:${current.name}`,
        sql: `${sql}\n`,
      });
      current = null;
      continue;
    }

    if (current) {
      current.lines.push(rawLine);
      continue;
    }

    if (rawLine.trim() && !rawLine.startsWith("--")) {
      throw new Error(`${filename}:${lineNumber}: executable SQL appears outside a migration block`);
    }
  }

  if (current) {
    throw new Error(`${filename}:${current.startLine}: migration ${current.versionLabel} has no end marker`);
  }

  const versions = new Set();
  for (const [index, migration] of migrations.entries()) {
    if (versions.has(migration.version)) {
      throw new Error(`${filename} contains duplicate migration version ${migration.version}`);
    }
    versions.add(migration.version);
    if (index > 0 && migrations[index - 1].version <= migration.version) {
      throw new Error(`${filename} migrations must be ordered newest first`);
    }
  }

  return migrations.sort((left, right) => left.version - right.version);
}

export function validatePendingMigrations(migrations, currentVersion) {
  if (!Number.isInteger(currentVersion) || currentVersion < 0) {
    throw new Error(`Invalid current database schema version: ${currentVersion}`);
  }
  const latestVersion = migrations.at(-1)?.version;
  if (latestVersion != null && currentVersion > latestVersion) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than migration ledger version ${latestVersion}`,
    );
  }
  const pending = migrations.filter(({ version }) => version > currentVersion);
  let expectedVersion = currentVersion + 1;
  for (const migration of pending) {
    if (migration.version !== expectedVersion) {
      throw new Error(
        `Database schema version ${currentVersion} requires pending migration ${expectedVersion}, found ${migration.version}`,
      );
    }
    expectedVersion += 1;
  }
  return pending;
}

export function splitMariaDbStatements(source, filename = "migration SQL") {
  const statements = [];
  let statement = "";
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let escaped = false;
  const text = String(source).replaceAll("\r\n", "\n");

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    statement += char;

    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        statement += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\" && quote !== "`") {
        escaped = true;
      } else if (char === quote) {
        if (next === quote) {
          statement += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }

    if ((char === "-" && next === "-" && /\s/u.test(text[index + 2] ?? "")) || char === "#") {
      lineComment = true;
      continue;
    }
    if (char === "/" && next === "*") {
      statement += next;
      index += 1;
      blockComment = true;
      continue;
    }
    if (char === "'" || char === "\"" || char === "`") {
      quote = char;
      continue;
    }
    if (char === ";") {
      if (executableSql(statement)) statements.push(statement.trim());
      statement = "";
    }
  }

  if (quote) throw new Error(`${filename}: unterminated ${quote} quote`);
  if (blockComment) throw new Error(`${filename}: unterminated block comment`);
  if (executableSql(statement)) statements.push(statement.trim());
  if (statements.some((sql) => /^DELIMITER\b/imu.test(executableSql(sql)))) {
    throw new Error(`${filename}: DELIMITER and stored-program bodies are not supported`);
  }
  return statements;
}

const photoEnums = {
  AzSource: [
    "offset from reference object",
    "celestial object in photo",
    "direct from user",
    "known camera latlong and pixel coords of point-in-photo with latlong",
    "known azimuth to pixel in photo",
  ],
  ArtSource: [
    "direct from user",
    "celestial object in photo",
    "pixel coords on horizon",
    "pixel coords known altitude difference from camera at known distance (camera and point latlongs)",
  ],
  Orientation: ["landscape", "portrait", "square"],
  RefTripodDirectionMoved: ["left", "right"],
};

const photoColumnRenames = {
  AzRefObjName: "AzRefObj_Name",
  AzRefObjAzType: "AzRefObj_Shape",
  AzRefObjOrientation: "AzRefObj_OneSideActualAz",
  AzRefObjGuessAz: "AzRefObj_GuessAz",
  AzRefObjAdjAz: "AzRefObj_SnappedAz",
  RefAltDiff: "RefArtDiff",
};

const photoReferenceShapes = ["line", "triangle", "rectangle", "pentagon"];

function enumType(values) {
  return `enum(${values.map((value) => `'${value}'`).join(",")})`;
}

const photoColumnTypes = {
  awimTag: "longtext",
  AzRefObj_OneSideActualAz: "decimal(7,2)",
  AzRefObj_GuessAz: "decimal(7,2)",
  AzRefObj_SnappedAz: "decimal(7,2)",
  AzRefObj_Pt1Latitude: "decimal(8,6)",
  AzRefObj_Pt1Longitude: "decimal(9,6)",
  AzRefObj_Pt2Latitude: "decimal(8,6)",
  AzRefObj_Pt2Longitude: "decimal(9,6)",
  Latitude: "decimal(8,6)",
  Longitude: "decimal(9,6)",
  TZOffset: "decimal(4,2)",
  RefArtDiff: "decimal(7,2)",
  ArtSource: enumType(photoEnums.ArtSource),
  Orientation: enumType(photoEnums.Orientation),
};

const legacyReferencePoints = [
  ["AzRefObjLatLongPt1", "AzRefObj_Pt1Latitude", "AzRefObj_Pt1Longitude"],
  ["AzRefObjLatLongPt2", "AzRefObj_Pt2Latitude", "AzRefObj_Pt2Longitude"],
];

const removedPhotoColumns = ["CamFilename", ...legacyReferencePoints.map(([column]) => column)];

async function currentVersion(connection) {
  const [[metadata]] = await connection.query(`
    SELECT COUNT(*) AS present FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'database_meta'
  `);
  if (!metadata.present) return 0;
  const [[row]] = await connection.query("SELECT schema_version FROM database_meta WHERE singleton = 1");
  return row?.schema_version ?? 0;
}

async function photoColumns(connection) {
  const [rows] = await connection.query(`
    SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, COLUMN_KEY AS column_key,
           IS_NULLABLE AS nullable, COLUMN_COMMENT AS comment
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'photos_awim'
  `);
  return new Map(rows.map((row) => [row.name, row]));
}

async function preflightPhotos(connection) {
  const columns = await photoColumns(connection);
  const required = ["CamFilename", "Basename", "awimTag", "AzRefObjLatLongPt1", "AzRefObjLatLongPt2",
    ...Object.keys(photoEnums)];
  if (columns.get("photo_id")?.column_key !== "PRI" ||
      required.some((column) => !columns.has(column))) {
    throw new Error("photos_awim does not match the expected AWIM baseline.");
  }
  for (const [old, renamed] of Object.entries(photoColumnRenames)) {
    if (columns.has(old) === columns.has(renamed)) {
      throw new Error(`Expected either ${old} or ${renamed} in photos_awim.`);
    }
  }
  const unmapped = [];
  for (const [column, allowed] of Object.entries(photoEnums)) {
    const [rows] = await connection.query(
      "SELECT DISTINCT LOWER(TRIM(??)) AS value FROM photos_awim WHERE ?? IS NOT NULL",
      [column, column],
    );
    const unknown = rows.map(({ value }) => value).filter((value) => value && !allowed.includes(value));
    if (unknown.length) unmapped.push(`photos_awim.${column}: ${JSON.stringify(unknown)}`);
  }
  if (unmapped.length) throw new Error(`Unmapped photo metadata values:\n${unmapped.join("\n")}`);
}

async function preflightPhotoCleanup(connection) {
  const columns = await verifyPhotos(connection, 1);
  const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/u;
  const halfMicrodegree = 0.00000050001;
  const issues = [];
  for (const [legacy, latitude, longitude] of legacyReferencePoints) {
    if (!columns.has(legacy)) continue;
    const [rows] = await connection.query(`
      SELECT photo_id, ?? AS legacy_point, ?? AS latitude, ?? AS longitude
      FROM photos_awim WHERE ?? IS NOT NULL
    `, [legacy, latitude, longitude, legacy]);
    const missing = rows.filter(({ legacy_point, latitude: lat, longitude: lon }) => {
      const legacyValue = legacy_point.trim();
      if (!legacyValue) return false;
      const coordinates = legacyValue.replace(/^(?:\(|\[)|(?:\)|\])$/gu, "").split(",")
        .map((coordinate) => coordinate.trim());
      if (coordinates.length !== 2 || !coordinates.every((value) => decimal.test(value))) return true;
      const [oldLat, oldLon] = coordinates.map(Number);
      return lat === null || lon === null || Math.abs(oldLat) > 90 || Math.abs(oldLon) > 180 ||
        Math.abs(oldLat - Number(lat)) > halfMicrodegree || Math.abs(oldLon - Number(lon)) > halfMicrodegree;
    });
    if (missing.length) {
      issues.push(`Copy or reconcile ${legacy} into ${latitude}/${longitude} for photo_id(s): ${missing.map(({ photo_id }) => photo_id).join(", ")}.`);
    }
  }
  if (issues.length) throw new Error(issues.join("\n"));
}

async function photoIdentity(connection, version) {
  const fieldsPreservedByCleanup = version === 2 ? `,
      CamFilenames, Latitude, Longitude, AzRefObj_Pt1Latitude, AzRefObj_Pt1Longitude,
      AzRefObj_Pt2Latitude, AzRefObj_Pt2Longitude` : "";
  const [rows] = await connection.query(`
    SELECT photo_id, Basename, SHA2(awimTag, 256) AS tag_hash${fieldsPreservedByCleanup}
    FROM photos_awim ORDER BY photo_id
  `);
  return rows;
}

async function verifyCameraReferences(connection, hasLegacyStems) {
  const legacy = hasLegacyStems ? ", CamFilenames" : "";
  const [rows] = await connection.query(`
    SELECT photo_id, CameraReference${legacy} FROM photos_awim
    WHERE CameraReference IS NOT NULL ${hasLegacyStems ? "OR CamFilenames IS NOT NULL" : ""}
  `);
  for (const row of rows) {
    const reference = JSON.parse(row.CameraReference ?? "{}");
    if (!reference || typeof reference !== "object" || Array.isArray(reference)) {
      throw new Error(`Expected a CameraReference object for photo ${row.photo_id}.`);
    }
    const oldStems = JSON.parse(row.CamFilenames ?? "null");
    if (oldStems !== null && reference.candidateImageStems !== undefined &&
        !isDeepStrictEqual(oldStems, reference.candidateImageStems)) {
      throw new Error(`Conflicting legacy and reference stems for photo ${row.photo_id}.`);
    }
    const stems = reference.candidateImageStems;
    if ((!hasLegacyStems || stems !== undefined) &&
        (!Array.isArray(stems) || stems.some((stem) => typeof stem !== "string" || !stem.trim()))) {
      throw new Error(`Invalid candidate image stems for photo ${row.photo_id}.`);
    }
  }
}

async function preflightPhotoTags(connection) {
  const columns = await photoColumns(connection);
  if (!columns.has("Tags")) return;
  const [rows] = await connection.query("SELECT photo_id, Tags FROM photos_awim WHERE Tags IS NOT NULL");
  const invalid = [];
  for (const { photo_id, Tags } of rows) {
    if (!Tags.trim()) continue;
    try {
      const tags = JSON.parse(Tags);
      if (!Array.isArray(tags) || tags.some((tag) =>
        typeof tag !== "string" || !tag.trim() || [...tag].length > 256 || tag.includes("\0"))) {
        invalid.push(photo_id);
      }
    } catch {
      invalid.push(photo_id);
    }
  }
  if (invalid.length) {
    throw new Error(`Invalid legacy photo tags for photo_id(s): ${invalid.join(", ")}. Expected an array of nonempty names of at most 256 characters.`);
  }
}

async function verifyPhotos(connection, version) {
  const columns = await photoColumns(connection);
  const tripodDirectionType = enumType(photoEnums.RefTripodDirectionMoved);
  const azimuthColumnTypes = version >= 17 ? {
    AzSource: enumType([
      "pivot_from_ref_obj",
      "celestial_body_in_photo",
      "user_direct_entry",
      "camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong",
      "known_azimuth_to_pixel_in_photo",
    ]),
    AzRefObj_Shape: enumType(photoReferenceShapes),
    RefTripodDirectionPivoted: tripodDirectionType,
    RefTripod_BeforePivot: "decimal(9,2)",
    RefTripod_AfterPivot: "decimal(9,2)",
  } : {
    AzSource: enumType(photoEnums.AzSource),
    RefTripodDirectionMoved: tripodDirectionType,
  };
  const columnRenames = version >= 17 ? {
    ...photoColumnRenames,
    RefTripodDirectionMoved: "RefTripodDirectionPivoted",
    RefTripod1: "RefTripod_BeforePivot",
    RefTripod2: "RefTripod_AfterPivot",
  } : photoColumnRenames;
  for (const [column, type] of Object.entries({ ...photoColumnTypes, ...azimuthColumnTypes })) {
    if (columns.get(column)?.type !== type) {
      throw new Error(`Expected photos_awim.${column} to have type ${type}.`);
    }
  }
  for (const [old, renamed] of Object.entries(columnRenames)) {
    if (columns.has(old) || !columns.has(renamed)) {
      throw new Error(`Expected photos_awim.${old} to be renamed to ${renamed}.`);
    }
  }
  if (version >= 2) {
    const remaining = removedPhotoColumns.filter((column) => columns.has(column));
    if (remaining.length) throw new Error(`Legacy columns are still present in photos_awim: ${remaining.join(", ")}.`);
  }
  if (version >= 3) {
    for (const [column, type] of Object.entries({
      MomentPhoneRecorded: "datetime(3)", CameraReference: version >= 4 ? "text" : "longtext",
      CaptureRequestID: "char(36)", ...(version >= 4 ? { UploadedFilename: "varchar(255)" } : {}),
    })) {
      if (columns.get(column)?.type !== type) {
        throw new Error(`Expected photos_awim.${column} to have type ${type}.`);
      }
    }
    if (version >= 5) {
      await connection.query(`
        SELECT group_id, GroupSlug, OwnerKey, FilenamePrefix, FrameDigits, FilenameSuffix,
               DefaultBracketSize, CamTimeError, TZOffset
        FROM photos_groups LIMIT 0
      `);
      const [[{ legacy }]] = await connection.query(`
        SELECT COUNT(*) AS legacy FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'awim_shoots'
      `);
      if (legacy) throw new Error("Legacy awim_shoots table is still present.");
    } else {
      await connection.query(`
        SELECT GroupID, OwnerKey, ShootSlug, FilenamePrefix, FrameDigits, FilenameSuffix, DefaultBracketSize
        FROM awim_shoots LIMIT 0
      `);
    }
  }
  if (version >= 6 && columns.has("Tags")) throw new Error("Legacy Tags column is still present.");
  if (version >= 7) {
    const key = columns.get("ClockImageObjectKey");
    if (key?.type !== "varchar(255)" || key.nullable !== "YES" || key.column_key !== "UNI") {
      throw new Error("Expected a nullable, unique photos_awim.ClockImageObjectKey.");
    }
    if (!columns.get("Basename")?.comment.startsWith("Legacy human-readable AWIM label")) {
      throw new Error("Expected photos_awim.Basename to be documented as a legacy label.");
    }
  }
  if (version >= 8) {
    const [calibrationColumns] = await connection.query(`
      SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, EXTRA AS extra, COLUMN_KEY AS columnKey
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'camera_calibrations'
    `);
    const fields = new Map(calibrationColumns.map((column) => [column.name, column]));
    const id = fields.get("calibration_id");
    if (!/^bigint(?:\(20\))? unsigned$/u.test(id?.type ?? "") || id.extra !== "auto_increment" ||
        id.columnKey !== "PRI" || !/^bigint(?:\(20\))? unsigned$/u.test(fields.get("OwnerPersonID")?.type ?? "") ||
        fields.get("SaveRequestID")?.type !== "char(36)" || fields.get("Points")?.type !== "longtext" ||
        fields.get("awimTag")?.type !== "longtext") {
      throw new Error("Expected the camera_calibrations table with a numeric owner and primary key, a save request UUID, and LONGTEXT measurements and tag.");
    }
  }
  if (version >= 9) {
    const [links] = await connection.query(`
      SELECT c.TABLE_NAME AS name, c.COLUMN_TYPE AS type, c.IS_NULLABLE AS nullable,
             k.REFERENCED_TABLE_NAME AS referencedTable, k.REFERENCED_COLUMN_NAME AS referencedColumn
      FROM information_schema.COLUMNS c
      LEFT JOIN information_schema.KEY_COLUMN_USAGE k
        ON k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME
        AND k.REFERENCED_TABLE_SCHEMA = c.TABLE_SCHEMA
      WHERE c.TABLE_SCHEMA = DATABASE() AND c.COLUMN_NAME = 'CameraCalibrationID'
        AND c.TABLE_NAME IN ('photos_groups', 'photos_awim')
    `);
    for (const table of ["photos_groups", "photos_awim"]) {
      if (!links.some((link) => link.name === table && /^bigint(?:\(20\))? unsigned$/u.test(link.type) &&
          link.nullable === "YES" && link.referencedTable === "camera_calibrations" && link.referencedColumn === "calibration_id")) {
        throw new Error(`Expected ${table}.CameraCalibrationID to be a nullable foreign key to camera_calibrations.calibration_id.`);
      }
    }
  }
  if (version >= 10) {
    const metadata = columns.get("SourceImageMetadata");
    if (metadata?.type !== "longtext" || metadata.nullable !== "YES") {
      throw new Error("Expected a nullable LONGTEXT photos_awim.SourceImageMetadata.");
    }
  }
  if (version >= 11) {
    const [fields] = await connection.query(`
      SELECT c.COLUMN_NAME AS name, c.COLUMN_TYPE AS type, c.COLUMN_KEY AS columnKey,
             k.REFERENCED_TABLE_NAME AS referencedTable, k.REFERENCED_COLUMN_NAME AS referencedColumn
      FROM information_schema.COLUMNS c
      LEFT JOIN information_schema.KEY_COLUMN_USAGE k
        ON k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME
        AND k.REFERENCED_TABLE_SCHEMA = c.TABLE_SCHEMA
      WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME = 'photo_original_images'
    `);
    const original = new Map(fields.map(field => [field.name, field]));
    const id = original.get("PhotoID");
    if (original.get("original_id")?.columnKey !== "PRI" || id?.referencedTable !== "photos_awim"
      || id.referencedColumn !== "photo_id" || original.get("Filename")?.type !== "varchar(255)"
      || original.get("StorageKey")?.type !== "varchar(80)" || original.get("ContentSha256")?.type !== "char(64)"
      || original.has("SourceImageMetadata")
      || (version >= 12 && original.get("R2Bucket")?.type !== "varchar(63)")) {
      throw new Error("Expected photo_original_images to store JPEG file links.");
    }
  }
  if (version >= 4) {
    if (version >= 16) {
      const [fields] = await connection.query(`
        SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, COLUMN_KEY AS columnKey, EXTRA AS extra
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'clock_scene_exports'
      `);
      const scene = new Map(fields.map((field) => [field.name, field]));
      const id = scene.get("scene_id");
      if (id?.columnKey !== "PRI" || id.extra !== "auto_increment"
          || scene.get("request_id")?.columnKey !== "UNI"
          || scene.get("center_at_utc")?.type !== "datetime(3)"
          || scene.get("created_at_utc")?.type !== "datetime(3)"
          || !["longtext", "json"].includes(scene.get("scene_json")?.type)) {
        throw new Error("Expected clock_scene_exports with a scene ID, unique request ID, UTC timestamps, and scene JSON.");
      }
    }
    if (version >= 15) {
      const [[field]] = await connection.query(`
        SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'photos_groups' AND COLUMN_NAME = 'ClockVisibility'
      `);
      if (field?.type !== "enum('public','unlisted')" || field.nullable !== "NO"
          || !["public", "'public'"].includes(field.defaultValue)) {
        throw new Error("Expected photos_groups.ClockVisibility to allow public and unlisted, with public as the default.");
      }
    }
    if (version >= 13) {
      const [fields] = await connection.query(`
        SELECT COLUMN_NAME name, IS_NULLABLE nullable FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'camera_calibrations'
          AND COLUMN_NAME IN ('AgentFileID', 'ImageStorage')
      `);
      if (fields.length !== 2 || fields.some(field => field.nullable !== "YES")) {
        throw new Error("Expected nullable AWIM calibration storage and legacy file links.");
      }
    }
    if (columns.has("CamFilenames")) throw new Error("Legacy CamFilenames is still present.");
    await verifyCameraReferences(connection, false);
    return columns;
  }
  if (columns.get("CamFilenames")?.type !== "longtext") {
    throw new Error("Expected photos_awim.CamFilenames to have type longtext.");
  }
  const [filenames] = await connection.query(`
    SELECT photo_id, CamFilenames FROM photos_awim
    WHERE CamFilenames IS NOT NULL
    ${columns.has("CamFilename") ? "OR NULLIF(TRIM(CamFilename), '') IS NOT NULL" : ""}
  `);
  for (const row of filenames) {
    let names;
    try {
      names = JSON.parse(row.CamFilenames);
    } catch {
      throw new Error(`Invalid CamFilenames JSON for photo ${row.photo_id}.`);
    }
    if (!Array.isArray(names) || !names.length ||
        names.some((name) => typeof name !== "string" || !name.trim())) {
      throw new Error(`Expected a nonempty camera filename array for photo ${row.photo_id}.`);
    }
  }
  return columns;
}

async function migrate(mode) {
  dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });
  const env = process.env;
  const database = env.MYSQL_DATABASE;
  if (!database || !env.MYSQL_USER) throw new Error("Set MYSQL_DATABASE and MYSQL_USER before running migrations.");

  const filename = fileURLToPath(new URL("./migrations.sql", import.meta.url));
  const migrations = parseMigrationLedger(readFileSync(filename, "utf8"), filename);
  if (!migrations.length) throw new Error("The migration ledger is empty.");

  const connection = await mysql.createConnection({
    database,
    user: env.MYSQL_USER,
    password: env.MYSQL_PASSWORD,
    socketPath: env.MYSQL_SOCKET || undefined,
    host: env.MYSQL_HOST || "localhost",
    port: env.MYSQL_PORT ? Number(env.MYSQL_PORT) : 3306,
  });
  try {
    const [[{ acquired }]] = await connection.query(
      "SELECT GET_LOCK(CONCAT('time-v3:', SHA2(?, 224)), 10) AS acquired", [database],
    );
    if (acquired !== 1) throw new Error("Could not acquire the AWIM migration lock.");
    await connection.query("SET SESSION sql_mode = CONCAT_WS(',', NULLIF(@@sql_mode, ''), 'STRICT_ALL_TABLES')");
    await connection.query("SET SESSION lock_wait_timeout = 30");

    const version = await currentVersion(connection);
    const pending = validatePendingMigrations(migrations, version);
    console.log(`Database ${database} is at schema version ${version}.`);

    if (mode === "--verify") {
      if (pending.length) throw new Error("There are pending migrations.");
      await verifyPhotos(connection, version);
      console.log("Photo metadata verified.");
      return;
    }

    for (const migration of pending) {
      if (migration.version === 1) await preflightPhotos(connection);
      if (migration.version === 2 && (mode !== "--plan" || version >= 1)) {
        await preflightPhotoCleanup(connection);
      }
      if (migration.version === 4 && (mode !== "--plan" || version >= 3)) {
        const columns = await photoColumns(connection);
        if (columns.has("CamFilenames")) {
          await verifyPhotos(connection, 3);
          await verifyCameraReferences(connection, true);
        }
      }
      if (migration.version === 6) await preflightPhotoTags(connection);
      if (migration.version === 17 && (mode !== "--plan" || version >= 1)) {
        const [shapes] = await connection.query(`
          SELECT DISTINCT AzRefObj_Shape AS shape FROM photos_awim
          WHERE BINARY AzRefObj_Shape NOT IN (?)
        `, [photoReferenceShapes]);
        if (shapes.length) {
          throw new Error(`Unmapped photo reference shapes: ${JSON.stringify(shapes.map(({ shape }) => shape))}`);
        }
      }
      console.log(`${mode === "--plan" ? "Pending" : "Applying"} ${migration.label}`);
      if (mode === "--plan") continue;

      const before = migration.version <= 2 ? await photoIdentity(connection, migration.version) : null;
      for (const statement of splitMariaDbStatements(migration.sql, migration.label)) {
        try {
          await connection.query(statement);
        } catch (error) {
          throw new Error(`${migration.label} failed at: ${executableSql(statement).split("\n")[0]}\n${error.message}`);
        }
      }
      if (before) {
        await verifyPhotos(connection, migration.version);
        if (!isDeepStrictEqual(before, await photoIdentity(connection, migration.version))) {
          throw new Error("Preserved photo metadata changed during the migration.");
        }
      }
      if (migration.version >= 3) await verifyPhotos(connection, migration.version);
      await connection.query(`
        CREATE TABLE IF NOT EXISTS database_meta (
          singleton TINYINT NOT NULL PRIMARY KEY CHECK (singleton = 1),
          schema_version INT UNSIGNED NOT NULL
        )
      `);
      await connection.query(`
        INSERT INTO database_meta (singleton, schema_version) VALUES (1, ?)
        ON DUPLICATE KEY UPDATE schema_version = VALUES(schema_version)
      `, [migration.version]);
      console.log(`Recorded version ${migration.version}.`);
    }
    if (!pending.length) console.log("No pending migrations.");
  } finally {
    await connection.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const mode = process.argv[2] ?? "--apply";
  if (!["--apply", "--plan", "--verify"].includes(mode) || process.argv.length > 3) {
    console.error("Usage: node db/migrate.mjs [--apply|--plan|--verify]");
    process.exitCode = 1;
  } else {
    migrate(mode).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}
