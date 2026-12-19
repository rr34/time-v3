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
});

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
    SELECT p.Basename, p.awimTag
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
