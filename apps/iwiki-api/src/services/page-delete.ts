import { db } from '../db/init.js';
import { getSpaceRow, mapPage, mapSpace } from './permission.js';
import { searchEngine } from './search/search-index.js';

/** 子节点在前、根在后，便于安全删除 */
export function collectPageSubtreeIds(pageId: string): string[] {
  const ids: string[] = [];
  function walk(id: string) {
    const children = db.prepare('SELECT id FROM pages WHERE parent_id = ?').all(id) as {
      id: string;
    }[];
    for (const child of children) walk(child.id);
    ids.push(id);
  }
  const root = db.prepare('SELECT id FROM pages WHERE id = ?').get(pageId) as
    | { id: string }
    | undefined;
  if (!root) return [];
  walk(pageId);
  return ids;
}

export function deletePageRecursive(pageId: string) {
  const ids = collectPageSubtreeIds(pageId);
  if (!ids.length) return;

  const delDraft = db.prepare('DELETE FROM wiki_temp_draft WHERE page_id = ?');
  const delPage = db.prepare('DELETE FROM pages WHERE id = ?');
  const tx = db.transaction((pageIds: string[]) => {
    for (const id of pageIds) {
      delDraft.run(id);
      delPage.run(id);
      // 搜索索引同步：被删文档从正文缓存移除（含级联删除的子文档）
      searchEngine.invalidate(id);
    }
  });
  tx(ids);
}

export function getPageAdminInfo(pageId: string) {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) return null;

  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) return null;

  const childCount = db
    .prepare('SELECT COUNT(*) as c FROM pages WHERE parent_id = ?')
    .get(pageId) as { c: number };

  return {
    page,
    space: mapSpace(spaceRow),
    childCount: childCount.c,
  };
}

export function deletePageById(pageId: string) {
  const info = getPageAdminInfo(pageId);
  if (!info) {
    throw new Error('文档不存在');
  }
  deletePageRecursive(pageId);
  return {
    deletedId: pageId,
    title: info.page.title,
    spaceId: info.page.spaceId,
    spaceName: info.space.name,
    deletedWithChildren: info.childCount > 0,
  };
}
