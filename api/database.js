import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  timezone: 'Z',
  socketPath: process.env.MYSQL_SOCKET || undefined,
  port: process.env.MYSQL_PORT ? Number(process.env.MYSQL_PORT) : undefined,
});

export const closeDatabase = () => pool.end();

// Clock scene exports retain their source IDs and assets after catalog edits.
export async function getClockSceneSource({ clock, groupId, photoId }) {
  const [[row]] = await pool.execute(`
    SELECT g.group_id AS groupId, g.GroupSlug AS clock,
           p.photo_id, p.ClockImageObjectKey
    FROM photos_groups g
    JOIN photos_groups_join pg ON pg.GroupID = g.group_id
    JOIN photos_awim p ON p.photo_id = pg.PhotoID
    WHERE g.OwnerKey IS NULL AND g.GroupType = 'clock'
      AND ${clock ? "g.GroupSlug" : "g.group_id"} = ? AND p.photo_id = ?
    LIMIT 1
  `, [clock || groupId, photoId]);
  return row;
}

// Migration 0016 named the saved clock timestamp center_at_utc.
const clockSceneFields = `scene_id AS sceneId, clock_slug AS clock, photo_id AS photoId,
    center_at_utc AS industrialMomentUtc, center_at_utc AS centerAtUtc,
    created_at_utc AS createdAtUtc, schema_version AS schemaVersion`;

export async function saveClockScene({ requestId, groupId, photoId, clock, industrialMomentUtc, schemaVersion, scene }) {
  const [result] = await pool.execute(`
    INSERT INTO clock_scene_exports
      (request_id, group_id, photo_id, clock_slug, center_at_utc, schema_version, scene_json, created_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE scene_id = LAST_INSERT_ID(scene_id)
  `, [requestId, groupId, photoId, clock, new Date(industrialMomentUtc), schemaVersion, JSON.stringify(scene)]);
  return result.insertId;
}

export async function listClockScenes({ afterId, limit }) {
  const [rows] = await pool.query(`
    SELECT ${clockSceneFields}, JSON_UNQUOTE(JSON_EXTRACT(scene_json, '$.clockStrings.location')) AS location
    FROM clock_scene_exports WHERE scene_id > ? ORDER BY scene_id LIMIT ?
  `, [afterId, limit]);
  return rows;
}

export async function getClockScene(sceneId) {
  const [[row]] = await pool.execute(`
    SELECT ${clockSceneFields}, scene_json AS scene
    FROM clock_scene_exports WHERE scene_id = ?
  `, [sceneId]);
  return row && { ...row, scene: typeof row.scene === "string" ? JSON.parse(row.scene) : row.scene };
}

export async function getClockBySlug(slug) {
  const [[clock]] = await pool.execute(`
    SELECT g.GroupName AS name FROM photos_groups g
    WHERE g.OwnerKey IS NULL AND g.GroupType = 'clock' AND g.GroupSlug = ?
    ORDER BY g.group_id LIMIT 1
  `, [slug]);
  return clock;
}

export async function listPublicClockLocations() {
  const [rows] = await pool.execute(`
    SELECT l.loc_id AS locationId, l.LocationName AS locationName,
           clocks.group_id AS groupId, clocks.GroupSlug AS slug, clocks.GroupName AS clockName
    FROM locations l
    LEFT JOIN (
      SELECT DISTINCT p.LocationID, g.group_id, g.GroupSlug, g.GroupName
      FROM photos_awim p
      JOIN photos_groups_join pg ON pg.PhotoID = p.photo_id
      JOIN photos_groups g ON g.group_id = pg.GroupID
      WHERE p.LocationID IS NOT NULL AND g.OwnerKey IS NULL AND g.GroupType = 'clock'
        AND g.ClockVisibility = 'public'
    ) AS clocks ON clocks.LocationID = l.loc_id
    WHERE l.LocationType = 'town_square' AND NULLIF(TRIM(l.LocationName), '') IS NOT NULL
    ORDER BY l.LocationName, l.loc_id, clocks.GroupName, clocks.group_id
  `);
  const locations = new Map();
  for (const { locationId, locationName, groupId, slug, clockName } of rows) {
    if (!locations.has(locationId)) locations.set(locationId, { locationId, name: locationName.trim(), clocks: [] });
    if (groupId !== null) {
      const clockSlug = slug?.trim() || null;
      locations.get(locationId).clocks.push({
        groupId,
        slug: clockSlug,
        name: clockName?.trim() || clockSlug || `Clock ${groupId}`,
      });
    }
  }
  return Array.from(locations.values());
}

export async function getPhotosByGroup({ groupId, groupSlug, groupType = "clock", clockSlug, clockId, tagsInclude = [], tagsExclude = [] }) {
  const slug = groupSlug?.trim();
  const hasGroup = Boolean(slug) || Number.isFinite(groupId);
  if (!hasGroup && !tagsInclude.length && !tagsExclude.length) return [];

  const groupFilter = hasGroup
    ? `AND ${slug ? "g.GroupSlug" : "g.group_id"} = ? AND g.GroupType = ?`
    : "AND g.GroupType = 'clock' AND g.ClockVisibility = 'public'";
  const groupParams = hasGroup ? [slug || groupId, groupType] : [];
  const hasClockScope = Boolean(clockSlug) || Number.isFinite(clockId);
  const clockFilter = hasClockScope ? `AND EXISTS (
    SELECT 1 FROM photos_groups_join cg
    JOIN photos_groups c ON c.group_id = cg.GroupID
    WHERE cg.PhotoID = p.photo_id AND c.OwnerKey IS NULL AND c.GroupType = 'clock'
      AND ${clockSlug ? "c.GroupSlug" : "c.group_id"} = ?
  )` : "";
  const tagMembership = `(
    SELECT 1 FROM photos_groups_join tm
    JOIN photos_groups tg ON tg.group_id = tm.GroupID AND tg.GroupType = 'tag' AND tg.OwnerKey IS NULL
    WHERE tm.PhotoID = p.photo_id AND BINARY tg.GroupName = BINARY ?
  )`;
  const tagFilters = [
    ...tagsInclude.map(() => `AND EXISTS ${tagMembership}`),
    ...tagsExclude.map(() => `AND NOT EXISTS ${tagMembership}`),
  ].join("\n");

  const query = `
    SELECT p.photo_id, p.Basename, p.awimTag, p.ClockImageObjectKey,
           l.LocationName AS locationName, l.CenterLatitude AS locationLatitude,
           l.CenterLongitude AS locationLongitude
    FROM photos_awim p
    LEFT JOIN locations l ON l.loc_id = p.LocationID AND l.LocationType = 'town_square'
    WHERE EXISTS (
      SELECT 1 FROM photos_groups_join pg
      JOIN photos_groups g ON g.group_id = pg.GroupID
      WHERE pg.PhotoID = p.photo_id AND g.OwnerKey IS NULL
      ${groupFilter}
    )
    ${clockFilter}
    ${tagFilters}
    ORDER BY p.photo_id
    LIMIT 100
  `;

  const clockParams = hasClockScope ? [clockSlug || clockId] : [];
  const [rows] = await pool.query(query, [...groupParams, ...clockParams, ...tagsInclude, ...tagsExclude]);
  return rows;
}

const publicClockPhoto = `EXISTS (
  SELECT 1 FROM photos_groups_join pg
  JOIN photos_groups g ON g.group_id = pg.GroupID
  WHERE pg.PhotoID = p.photo_id AND g.OwnerKey IS NULL
    AND g.GroupType IN ('clock', 'glockenspiel')
)`;

export async function getClockImageInventory() {
  const [rows] = await pool.query(`
    SELECT p.photo_id, p.Basename, p.ClockImageObjectKey,
           p.awimTag IS NOT NULL AS HasTag,
           ${publicClockPhoto} AS IsPublic
    FROM photos_awim p ORDER BY p.photo_id
  `);
  return rows;
}

export async function getPhotoForClockImage(photoId) {
  const [[photo]] = await pool.execute(`
    SELECT p.photo_id, p.awimTag, p.ClockImageObjectKey
    FROM photos_awim p
    WHERE p.photo_id = ? AND p.awimTag IS NOT NULL AND ${publicClockPhoto}
  `, [photoId]);
  return photo;
}

export async function setClockImageKey(photo, key) {
  const [result] = await pool.execute(`
    UPDATE photos_awim p
    SET ClockImageObjectKey = ?
    WHERE p.photo_id = ? AND p.ClockImageObjectKey <=> ?
      AND BINARY p.awimTag = BINARY ? AND ${publicClockPhoto}
  `, [key, photo.photo_id, photo.ClockImageObjectKey, photo.awimTag]);
  return result.affectedRows === 1;
}

// Clock administration
const clockMediaGroups = "OwnerKey IS NULL AND GroupType IN ('clock', 'glockenspiel')";
const catalogGroups = "OwnerKey IS NULL AND GroupType IN ('clock', 'tag', 'glockenspiel')";
const groupFields = `group_id AS groupId, GroupSlug AS slug, GroupName AS name, GroupType AS type,
                     CASE WHEN GroupType = 'clock' THEN ClockVisibility END AS visibility`;
const locationFields = "loc_id AS locationId, LocationName AS name, CenterLatitude AS latitude, CenterLongitude AS longitude";
const townSquare = "LocationType = 'town_square' AND CenterLatitude IS NOT NULL AND CenterLongitude IS NOT NULL";

function catalogError(message, status) {
  return Object.assign(new Error(message), { catalogStatus: status });
}

export async function listAdminGroups({ afterId, limit }) {
  const [rows] = await pool.execute(`
    SELECT ${groupFields} FROM photos_groups WHERE ${catalogGroups} AND group_id > ?
    ORDER BY group_id LIMIT ?
  `, [afterId, limit]);
  return rows;
}

export async function listAdminLocations({ afterId, limit }) {
  const [rows] = await pool.execute(`
    SELECT ${locationFields} FROM locations WHERE ${townSquare} AND loc_id > ?
    ORDER BY loc_id LIMIT ?
  `, [afterId, limit]);
  return rows;
}

const photoAdminFields = `
  p.photo_id AS photoId, p.Basename AS basename, p.UploadedFilename AS uploadedFilename,
  p.SiteName AS siteName, p.Description AS description, p.MomentCapture AS capturedAtUtc,
  p.awimTag IS NOT NULL AS hasAwimTag, p.ClockImageObjectKey AS clockImageObjectKey,
  p.LocationID AS locationId, l.LocationName AS locationName
`;
const photoCatalog = "FROM photos_awim p LEFT JOIN locations l ON l.loc_id = p.LocationID";

async function withPhotoGroups(connection, photos) {
  if (!photos.length) return photos;
  const [memberships] = await connection.query(`
    SELECT pg.PhotoID AS photoId, ${groupFields}
    FROM photos_groups_join pg JOIN photos_groups g ON g.group_id = pg.GroupID
    WHERE pg.PhotoID IN (?) AND ${catalogGroups} ORDER BY pg.PhotoID, g.group_id
  `, [photos.map(({ photoId }) => photoId)]);
  const byId = new Map(photos.map((photo) => [photo.photoId, { ...photo, groups: [] }]));
  for (const { photoId, ...group } of memberships) byId.get(photoId).groups.push(group);
  return Array.from(byId.values());
}

export async function listAdminPhotos({ afterId, limit, groupId }) {
  const [rows] = await pool.execute(`
    SELECT ${photoAdminFields} ${photoCatalog}
    WHERE p.photo_id > ?
    ${groupId === null ? "" : `AND EXISTS (
      SELECT 1 FROM photos_groups_join pg JOIN photos_groups g ON g.group_id = pg.GroupID
      WHERE pg.PhotoID = p.photo_id AND pg.GroupID = ? AND ${catalogGroups}
    )`}
    ORDER BY p.photo_id LIMIT ?
  `, groupId === null ? [afterId, limit] : [afterId, groupId, limit]);
  return withPhotoGroups(pool, rows);
}

export async function getAdminPhoto(photoId, connection = pool) {
  const [photos] = await connection.execute(`
    SELECT ${photoAdminFields} ${photoCatalog} WHERE p.photo_id = ?
  `, [photoId]);
  const [photo] = await withPhotoGroups(connection, photos);
  return photo;
}

async function catalogTransaction(operation) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    try {
      const result = await operation(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  } finally {
    connection.release();
  }
}

// Public slugs and names have no unique key when OwnerKey is NULL.
async function createCatalogEntry(collection, operation) {
  const connection = await pool.getConnection();
  const lock = `timev3.clock-catalog.${collection}`;
  try {
    const [[{ acquired }]] = await connection.execute("SELECT GET_LOCK(?, 5) AS acquired", [lock]);
    if (Number(acquired) !== 1) throw catalogError("Another catalog entry is being saved. Try again.", 503);
    try {
      // Each operation inserts at most one row, which commits before releasing the lock.
      return await operation(connection);
    } finally {
      await connection.execute("SELECT RELEASE_LOCK(?)", [lock]);
    }
  } finally {
    connection.release();
  }
}

export function createAdminGroup({ type, name, slug, visibility = "public" }) {
  return createCatalogEntry("groups", async (connection) => {
    const [[existing]] = await connection.execute(`
      SELECT ${groupFields} FROM photos_groups WHERE OwnerKey IS NULL AND GroupType = ?
        AND ${type === "clock" ? "GroupSlug = ?" : "BINARY GroupName = BINARY ?"}
      ORDER BY group_id LIMIT 1
    `, [type, type === "clock" ? slug : name]);
    if (existing) {
      if (type === "tag" || (existing.name === name && existing.slug === slug)) return existing;
      throw catalogError("A clock already uses that slug.", 409);
    }
    const [insert] = await connection.execute(
      "INSERT INTO photos_groups (GroupType, GroupName, GroupSlug, ClockVisibility) VALUES (?, ?, ?, ?)",
      [type, name, slug, visibility],
    );
    return { groupId: insert.insertId, type, name, slug, visibility: type === "clock" ? visibility : null };
  });
}

export function setAdminClockVisibility(groupId, visibility) {
  return catalogTransaction(async (connection) => {
    const [[clock]] = await connection.execute(`
      SELECT ${groupFields} FROM photos_groups
      WHERE group_id = ? AND OwnerKey IS NULL AND GroupType = 'clock' FOR UPDATE
    `, [groupId]);
    if (!clock) throw catalogError("Clock not found.", 404);
    await connection.execute("UPDATE photos_groups SET ClockVisibility = ? WHERE group_id = ?", [visibility, groupId]);
    return { ...clock, visibility };
  });
}

export function createAdminLocation({ name, latitude, longitude }) {
  return createCatalogEntry("locations", async (connection) => {
    const [[existing]] = await connection.execute(`
      SELECT ${locationFields} FROM locations WHERE LocationType = 'town_square' AND LocationName = ?
        AND CenterLatitude = ? AND CenterLongitude = ?
      ORDER BY loc_id LIMIT 1
    `, [name, latitude, longitude]);
    if (existing) return existing;
    const [insert] = await connection.execute(`
      INSERT INTO locations (LocationName, LocationType, CenterLatitude, CenterLongitude)
      VALUES (?, 'town_square', ?, ?)
    `, [name, latitude, longitude]);
    return { locationId: insert.insertId, name, latitude, longitude };
  });
}

function distanceToCenter(photo, center) {
  if (!center || photo.latitude === null || photo.longitude === null) return null;
  const radians = (degrees) => degrees * Math.PI / 180;
  const from = radians(photo.latitude);
  const to = radians(center.latitude);
  const longitudeDelta = radians(center.longitude - photo.longitude);
  const haversine = Math.sin((to - from) / 2) ** 2
    + Math.cos(from) * Math.cos(to) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, haversine))));
}

async function insertPhotoMemberships(connection, pairs) {
  if (!pairs.length) return;
  await connection.query(`
    INSERT INTO photos_groups_join (GroupID, PhotoID) VALUES ?
    ON DUPLICATE KEY UPDATE PhotoID = VALUES(PhotoID)
  `, [pairs]);
}

export function addAdminPhotosToGroup(groupId, photoIds) {
  return catalogTransaction(async (connection) => {
    const [[group]] = await connection.execute(`
      SELECT ${groupFields} FROM photos_groups
      WHERE group_id = ? AND OwnerKey IS NULL AND GroupType IN ('clock', 'tag') FOR UPDATE
    `, [groupId]);
    if (!group) throw catalogError("Clock or tag not found.", 404);

    const [photos] = await connection.query(`
      SELECT photo_id AS photoId FROM photos_awim WHERE photo_id IN (?) ORDER BY photo_id FOR UPDATE
    `, [photoIds]);
    if (photos.length !== photoIds.length) throw catalogError("One or more selected photos could not be found.", 404);

    const [members] = await connection.query(`
      SELECT PhotoID AS photoId FROM photos_groups_join WHERE GroupID = ? AND PhotoID IN (?)
    `, [groupId, photoIds]);
    const alreadyMembers = new Set(members.map(({ photoId }) => photoId));
    const additions = photos.filter(({ photoId }) => !alreadyMembers.has(photoId));
    await insertPhotoMemberships(connection, additions.map(({ photoId }) => [groupId, photoId]));
    return { group, photoIds, addedCount: additions.length };
  });
}

export function updateAdminPhoto(photoId, { locationId, addGroupIds, removeGroupIds }) {
  return catalogTransaction(async (connection) => {
    const groupIds = [...addGroupIds, ...removeGroupIds].sort((a, b) => a - b);
    if (groupIds.length) {
      const [groups] = await connection.query(`
        SELECT group_id FROM photos_groups WHERE group_id IN (?) AND ${catalogGroups}
        ORDER BY group_id FOR UPDATE
      `, [groupIds]);
      if (groups.length !== groupIds.length) throw catalogError("A clock, tag, or glockenspiel could not be found.", 404);
    }
    const [[photo]] = await connection.execute(`
      SELECT photo_id, Latitude AS latitude, Longitude AS longitude FROM photos_awim WHERE photo_id = ? FOR UPDATE
    `, [photoId]);
    if (!photo) throw catalogError("AWIM photo not found.", 404);
    if (locationId !== undefined) {
      let center = null;
      if (locationId !== null) {
        [[center]] = await connection.execute(`
          SELECT ${locationFields} FROM locations WHERE loc_id = ? AND ${townSquare} LOCK IN SHARE MODE
        `, [locationId]);
        if (!center) throw catalogError("Town square not found.", 404);
      }
      await connection.execute("UPDATE photos_awim SET LocationID = ?, DistanceFromCenter = ? WHERE photo_id = ?",
        [locationId, distanceToCenter(photo, center), photoId]);
    }
    await insertPhotoMemberships(connection, addGroupIds.map((groupId) => [groupId, photoId]));
    if (removeGroupIds.length) await connection.query(`
      DELETE FROM photos_groups_join WHERE PhotoID = ? AND GroupID IN (?)
    `, [photoId, removeGroupIds]);
    return getAdminPhoto(photoId, connection);
  });
}

async function findClockGroup(connection, groupId, lock = false) {
  const [[group]] = await connection.execute(`
    SELECT group_id AS groupId, GroupSlug AS slug, GroupName AS name, GroupType AS type
    FROM photos_groups WHERE group_id = ? AND ${clockMediaGroups} ${lock ? "FOR UPDATE" : ""}
  `, [groupId]);
  return group;
}

async function findPublishPhoto(connection, photoId, lock = false) {
  const [[photo]] = await connection.execute(`
    SELECT photo_id, awimTag, ClockImageObjectKey FROM photos_awim WHERE photo_id = ?
    ${lock ? "FOR UPDATE" : ""}
  `, [photoId]);
  return photo;
}

export async function getClockPublishTarget(groupId, photoId) {
  const group = await findClockGroup(pool, groupId);
  return { group, photo: group ? await findPublishPhoto(pool, photoId) : null };
}

export async function linkClockPublication({ groupId, photoId, expectedTag, key }) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const group = await findClockGroup(connection, groupId, true);
    const photo = group ? await findPublishPhoto(connection, photoId, true) : null;
    if (!group || !photo || photo.awimTag !== expectedTag ||
        (photo.ClockImageObjectKey && photo.ClockImageObjectKey !== key)) {
      await connection.rollback();
      return null;
    }
    await connection.execute("UPDATE photos_awim SET ClockImageObjectKey = ? WHERE photo_id = ?", [key, photoId]);
    await connection.execute(`
      INSERT INTO photos_groups_join (GroupID, PhotoID) VALUES (?, ?)
      ON DUPLICATE KEY UPDATE PhotoID = VALUES(PhotoID)
    `, [groupId, photoId]);
    await connection.commit();
    return group;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
