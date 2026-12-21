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

export async function getPhotosByGroup({ groupId, groupSlug, groupType = "clock", tagsInclude = [], tagsExclude = [] }) {
  const slug = groupSlug?.trim();
  const hasGroup = Boolean(slug) || Number.isFinite(groupId);
  if (!hasGroup && !tagsInclude.length && !tagsExclude.length) return [];

  const groupFilter = hasGroup
    ? `AND ${slug ? "g.GroupSlug" : "g.group_id"} = ? AND g.GroupType = ?`
    : "AND g.GroupType = 'clock'";
  const groupParams = hasGroup ? [slug || groupId, groupType] : [];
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
    SELECT p.photo_id, p.Basename, p.awimTag, p.ClockImageObjectKey
    FROM photos_awim p
    WHERE EXISTS (
      SELECT 1 FROM photos_groups_join pg
      JOIN photos_groups g ON g.group_id = pg.GroupID
      WHERE pg.PhotoID = p.photo_id AND g.OwnerKey IS NULL
      ${groupFilter}
    )
    ${tagFilters}
    ORDER BY p.photo_id
    LIMIT 100
  `;

  const [rows] = await pool.query(query, [...groupParams, ...tagsInclude, ...tagsExclude]);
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
const destinationClock = "OwnerKey IS NULL AND GroupType IN ('clock', 'glockenspiel')";

export async function listAdminGroups({ afterId, limit }) {
  const [rows] = await pool.execute(`
    SELECT group_id AS groupId, GroupSlug AS slug, GroupName AS name, GroupType AS type
    FROM photos_groups WHERE ${destinationClock} AND group_id > ?
    ORDER BY group_id LIMIT ?
  `, [afterId, limit]);
  return rows;
}

const photoAdminFields = `
  p.photo_id AS photoId, p.Basename AS basename, p.UploadedFilename AS uploadedFilename,
  p.SiteName AS siteName, p.Description AS description, p.MomentCapture AS capturedAtUtc,
  p.awimTag IS NOT NULL AS hasAwimTag, p.ClockImageObjectKey AS clockImageObjectKey
`;

export async function listAdminPhotos({ afterId, limit, groupId }) {
  const [rows] = await pool.execute(`
    SELECT ${photoAdminFields} FROM photos_awim p
    WHERE p.photo_id > ?
    ${groupId === null ? "" : `AND EXISTS (
      SELECT 1 FROM photos_groups_join pg WHERE pg.PhotoID = p.photo_id AND pg.GroupID = ?
    )`}
    ORDER BY p.photo_id LIMIT ?
  `, groupId === null ? [afterId, limit] : [afterId, groupId, limit]);
  return rows;
}

export async function getAdminPhoto(photoId) {
  const [[photo]] = await pool.execute(`
    SELECT ${photoAdminFields} FROM photos_awim p WHERE p.photo_id = ?
  `, [photoId]);
  if (!photo) return null;
  const [groups] = await pool.execute(`
    SELECT g.group_id AS groupId, g.GroupSlug AS slug, g.GroupName AS name, g.GroupType AS type
    FROM photos_groups_join pg JOIN photos_groups g ON g.group_id = pg.GroupID
    WHERE pg.PhotoID = ? ORDER BY g.group_id
  `, [photoId]);
  return { ...photo, groups };
}

async function findClockGroup(connection, groupId, lock = false) {
  const [[group]] = await connection.execute(`
    SELECT group_id AS groupId, GroupSlug AS slug, GroupName AS name, GroupType AS type
    FROM photos_groups WHERE group_id = ? AND ${destinationClock} ${lock ? "FOR UPDATE" : ""}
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
