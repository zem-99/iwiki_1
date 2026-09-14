import { db } from '../db/init.js';
import { getDefaultTeamId } from './default-team.js';
import { setAllowedUsers } from './permission.js';

export function personalSpaceId(userId: string) {
  return `space-personal-${userId}`;
}

export function ensurePersonalSpace(userId: string, userName: string) {
  getDefaultTeamId();
  const id = personalSpaceId(userId);
  const existing = db.prepare('SELECT id FROM spaces WHERE id = ?').get(id);
  const displayName = userName.trim() || '我的空间';
  const now = new Date().toISOString().slice(0, 10);

  if (existing) {
    db.prepare('UPDATE spaces SET name = ?, owner_id = ?, is_personal = 1 WHERE id = ?').run(
      displayName,
      userId,
      id
    );
    setAllowedUsers('space', id, [userId]);
    return id;
  }

  db.prepare(
    `INSERT INTO spaces (id, team_id, name, description, visibility, updated_at, owner_id, is_personal, is_root)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`
  ).run(id, getDefaultTeamId(), displayName, '个人私密文稿', 'private', now, userId);
  setAllowedUsers('space', id, [userId]);
  return id;
}

export function isPersonalSpaceRow(row: { is_personal?: number | null; owner_id?: string | null }) {
  return Boolean(row.is_personal);
}

/** 修复历史数据中个人空间标记与 owner */
export function repairPersonalSpaces() {
  const rows = db
    .prepare(
      `SELECT id, owner_id FROM spaces
       WHERE id LIKE 'space-personal-%' OR description = '个人私密文稿' OR is_personal = 1`
    )
    .all() as { id: string; owner_id: string | null }[];

  for (const row of rows) {
    const ownerFromId = row.id.startsWith('space-personal-')
      ? row.id.slice('space-personal-'.length)
      : null;
    const ownerId = row.owner_id ?? ownerFromId;
    if (!ownerId) continue;
    db.prepare(
      'UPDATE spaces SET is_personal = 1, owner_id = ?, visibility = ?, description = ? WHERE id = ?'
    ).run(ownerId, 'private', '个人私密文稿', row.id);
    setAllowedUsers('space', row.id, [ownerId]);
  }
}
