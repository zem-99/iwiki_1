import { db } from '../../db/init.js';
import {
  addPageEditor,
  canEditPage,
  getSpaceRow,
  mapPage,
  mapSpace,
  normalizeTeamGrants,
  recordPageEditors,
  setAllowedPageTeams,
  setAllowedUsers,
  withCreatorAllowed,
} from '../permission.js';
import { indexPageAsync } from '../rag-index.js';
import type { SpaceAccessRole, Visibility } from '../../types.js';
import { deleteConflictDraft, getConflictDraft, saveConflictDraft } from './conflict-draft.js';
import { acquireEditLock, refreshEditLock, type LockInfo } from './edit-lock.js';
import { hasConflictMarkers, threeWayMerge } from './merge-service.js';
import { normalizeMarkdownContent } from '../markdown-normalize.js';
import { ensureInitialRevision, appendRevision } from './revision-writer.js';
import { getLatestRevNo, getLatestPageText, loadRevisionText } from './revision-loader.js';
import { enqueueWrite } from './write-queue.js';
import { setPublished } from '../page-state.js';
import { MAX_LINES } from './types.js';

function assertEditable(pageId: string, userId: string, userRole?: string) {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) throw Object.assign(new Error('页面不存在'), { status: 404 });
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) throw Object.assign(new Error('空间不存在'), { status: 404 });
  const space = mapSpace(spaceRow);
  if (!canEditPage(page, space, userId, userRole)) {
    throw Object.assign(new Error('无权编辑'), { status: 403 });
  }
  return page;
}

function assertLineLimit(text: string) {
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) {
    throw Object.assign(new Error(`文档超过 ${MAX_LINES} 行，请拆分后重试`), { status: 400 });
  }
}

export function getPageEditInfo(pageId: string, userId: string, userRole?: string) {
  const page = assertEditable(pageId, userId, userRole);
  ensureInitialRevision(pageId, userId);
  const latestRevNo = getLatestRevNo(pageId);
  const content = getLatestPageText(pageId);
  const lock = acquireEditLock(pageId, userId);

  return {
    title: page.title,
    latestRevNo,
    baseRevNo: latestRevNo,
    content,
    lock,
  };
}

export type SavePageInput = {
  pageId: string;
  userId: string;
  userRole?: string;
  baseRevNo: number;
  draftContent: string;
  title?: string;
  visibility?: Visibility;
  allowedUserIds?: string[];
  allowedTeams?: { teamId: string; role: SpaceAccessRole }[];
  editorUserIds?: string[];
  editorMode?: 'rich' | 'markdown';
};

export type SavePageResult =
  | { code: 0; msg: string; newRevNo: number; page: ReturnType<typeof mapPage> }
  | {
      code: 409;
      msg: string;
      data: {
        mergedDraft: string;
        conflictList: import('./types.js').ConflictItem[];
      };
    };

export function savePageWithMerge(input: SavePageInput): Promise<SavePageResult> {
  return enqueueWrite(() => {
    const page = assertEditable(input.pageId, input.userId, input.userRole);
    assertLineLimit(input.draftContent);
    ensureInitialRevision(input.pageId, input.userId);
    refreshEditLock(input.pageId, input.userId);

    const latestRevNo = getLatestRevNo(input.pageId);

    if (input.baseRevNo > latestRevNo) {
      throw Object.assign(new Error('基线版本已过期，请刷新页面获取最新文档'), { status: 409 });
    }

    let finalText = input.draftContent;

    // 共享在线文档（collab）：多端正文已由 Yjs 实时同步，发布直接以当前内容为准（最后发布者胜出），不做三路合并；
    // 普通文档（normal）：沿用三路合并，冲突时返回 409 交给用户处理。
    if (page.collabMode !== 'collab' && input.baseRevNo < latestRevNo) {
      let baseText: string;
      let theirsText: string;
      try {
        baseText = loadRevisionText(input.pageId, input.baseRevNo);
        theirsText = loadRevisionText(input.pageId, latestRevNo);
      } catch {
        throw Object.assign(new Error('基线版本已过期，请刷新页面获取最新文档'), { status: 409 });
      }

      const merge = threeWayMerge(baseText, input.draftContent, theirsText);
      if (merge.hasConflict) {
        saveConflictDraft(
          input.pageId,
          input.userId,
          input.baseRevNo,
          merge.mergedText,
          merge.conflictList
        );
        return {
          code: 409,
          msg: '多人并发修改，请处理冲突后重新提交',
          data: {
            mergedDraft: merge.mergedText,
            conflictList: merge.conflictList,
          },
        };
      }
      finalText = merge.mergedText;
    }

    const { newRevNo } = appendRevision(
      input.pageId,
      input.userId,
      normalizeMarkdownContent(finalText)
    );

    if (input.title !== undefined || input.visibility !== undefined || input.allowedUserIds) {
      const title = input.title ?? page.title;
      const vis = input.visibility ?? page.visibility;
      const allowed =
        vis === 'public'
          ? []
          : withCreatorAllowed(page.editorId, input.allowedUserIds ?? page.allowedUserIds);
      db.prepare('UPDATE pages SET title = ?, visibility = ? WHERE id = ?').run(
        title,
        vis,
        input.pageId
      );
      setAllowedUsers('page', input.pageId, allowed);
    }

    // 文档级用户组授权：显式传入才覆盖（保持「不传即不动」的语义）
    if (input.allowedTeams !== undefined) {
      setAllowedPageTeams(input.pageId, normalizeTeamGrants(input.allowedTeams));
    }

    if (input.editorMode === 'rich' || input.editorMode === 'markdown') {
      db.prepare('UPDATE pages SET editor_mode = ? WHERE id = ?').run(
        input.editorMode,
        input.pageId
      );
    }

    // 发布路径的编辑者只增不删：携带的编辑者仅做新增，绝不移除既有协同者。
    // 原因：发布者本地快照可能不含「打开编辑器后被审批加入」的协同者，覆盖式写入会误删他们。
    // 成员移除/管理走专门的 PUT /pages/:pageId/members 接口。
    recordPageEditors(input.pageId, page.editorId, input.userId);
    for (const uid of input.editorUserIds ?? []) addPageEditor(input.pageId, uid);
    db.prepare('DELETE FROM page_drafts WHERE page_id = ? AND user_id = ?').run(
      input.pageId,
      input.userId
    );
    // 协同保存即正式发布：新建的未发布草稿在第一次保存后对可见性允许的用户可见
    setPublished(input.pageId, true);

    const updated = mapPage(
      db.prepare('SELECT * FROM pages WHERE id = ?').get(input.pageId) as Parameters<
        typeof mapPage
      >[0]
    );
    indexPageAsync(updated.id, updated.title, updated.content);

    return { code: 0, msg: '保存成功', newRevNo, page: updated };
  });
}

export function resolveConflictSave(
  pageId: string,
  userId: string,
  userRole: string | undefined,
  finalContent: string,
  meta?: {
    title?: string;
    visibility?: Visibility;
    allowedUserIds?: string[];
    allowedTeams?: { teamId: string; role: SpaceAccessRole }[];
  }
): Promise<{ code: 0; msg: string; newRevNo: number; page: ReturnType<typeof mapPage> }> {
  return enqueueWrite(() => {
    assertEditable(pageId, userId, userRole);
    assertLineLimit(finalContent);
    if (hasConflictMarkers(finalContent)) {
      throw Object.assign(new Error('仍存在冲突标记，请处理完所有冲突后再提交'), { status: 400 });
    }

    const page = assertEditable(pageId, userId, userRole);
    const { newRevNo } = appendRevision(pageId, userId, normalizeMarkdownContent(finalContent));
    deleteConflictDraft(pageId, userId);

    if (meta?.title !== undefined || meta?.visibility !== undefined || meta?.allowedUserIds) {
      const title = meta.title ?? page.title;
      const vis = meta.visibility ?? page.visibility;
      const allowed =
        vis === 'public'
          ? []
          : withCreatorAllowed(page.editorId, meta.allowedUserIds ?? page.allowedUserIds);
      db.prepare('UPDATE pages SET title = ?, visibility = ? WHERE id = ?').run(title, vis, pageId);
      setAllowedUsers('page', pageId, allowed);
    }

    if (meta?.allowedTeams !== undefined) {
      setAllowedPageTeams(pageId, normalizeTeamGrants(meta.allowedTeams));
    }

    recordPageEditors(pageId, page.editorId, userId);
    db.prepare('DELETE FROM page_drafts WHERE page_id = ? AND user_id = ?').run(pageId, userId);
    setPublished(pageId, true);

    const updated = mapPage(
      db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId) as Parameters<typeof mapPage>[0]
    );
    indexPageAsync(updated.id, updated.title, updated.content);
    return { code: 0, msg: '冲突处理完成，保存成功', newRevNo, page: updated };
  });
}

export { getConflictDraft, type LockInfo };
