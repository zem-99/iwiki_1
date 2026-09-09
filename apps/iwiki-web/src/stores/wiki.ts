import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { TreeNode } from '@sse/ui';
import { api, getToken } from '@/services/api';
import { MARKDOWN_TEMPLATES } from '@/constants/markdown-templates';
import {
  canViewSpace as canViewSpaceImpl,
  canViewPage as canViewPageImpl,
  canEditPage as canEditPageImpl,
  canDeletePage as canDeletePageImpl,
  canViewReaders as canViewReadersImpl,
  canCreateSubSpace as canCreateSubSpaceImpl,
  canCreatePageInSpace as canCreatePageInSpaceImpl,
  canManageSpace as canManageSpaceImpl,
  canDeleteSpace as canDeleteSpaceImpl,
  isPersonalSpace as isPersonalSpaceImpl,
  type PermissionContext,
} from '@/composables/wiki/permission';
import { useAccessRequestStore } from './wiki/useAccessRequestStore';
import { useRecentReadStore } from './wiki/useRecentReadStore';
import { useCollabStore } from './wiki/useCollabStore';

export type PageVisibility = 'public' | 'private' | 'restricted' | 'team';
export type EditorMode = 'rich' | 'markdown';

export interface WikiPage {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  content: string;
  updatedAt: string;
  editor: string;
  editorId: string;
  visibility: PageVisibility;
  allowedUserIds: string[];
  editorUserIds?: string[];
  editors?: { id: string; name: string }[];
  viewCount: number;
  locked?: boolean;
  /** rich=所见即所得；markdown=源码双栏 */
  editorMode?: EditorMode;
}

export interface WikiSpace {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  visibility: PageVisibility;
  allowedUserIds: string[];
  allowedTeams?: { teamId: string; role: 'viewer' | 'editor' }[];
  canManage?: boolean;
  canEdit?: boolean;
  ownerId?: string;
  isPersonal?: boolean;
  parentId?: string | null;
  /** @deprecated 内部字段 */
  teamId?: string;
}

export interface DocumentTemplate {
  id: string;
  teamId: string;
  name: string;
  description: string;
  content: string;
  editorMode: EditorMode;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type AccessRequestType = 'view' | 'edit';

export interface AccessRequest {
  id: string;
  type: AccessRequestType;
  message: string;
  pageId: string;
  pageTitle: string;
  pageVisibility: PageVisibility;
  spaceId: string;
  spaceName: string;
  userId: string;
  userName: string;
  approverId: string;
  approverName: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  lastNotifiedAt?: string | null;
  approvalPath: string;
  pagePath: string;
}

export interface PageApprover {
  id: string;
  name: string;
  hasEmail: boolean;
  roles: ('creator' | 'admin')[];
}

export interface ReadRecord {
  pageId: string;
  spaceId: string;
  readAt: string;
}

export interface WikiUser {
  id: string;
  name: string;
  email?: string;
  avatarUrl?: string;
  oauthId?: string;
  isPlatformAdmin?: boolean;
}

export interface PageDraft {
  pageId: string;
  userId: string;
  title: string;
  content: string;
  visibility: PageVisibility;
  allowedUserIds: string[];
  updatedAt: string;
}

function buildTree(pages: WikiPage[], parentId: string | null = null): TreeNode[] {
  return pages
    .filter((p) => p.parentId === parentId)
    .map((p) => ({
      id: p.id,
      label: p.title,
      children: buildTree(pages, p.id),
    }));
}

export const useWikiStore = defineStore('wiki', () => {
  const accessRequestStore = useAccessRequestStore();
  const recentReadStore = useRecentReadStore();
  const collabStore = useCollabStore();

  const loading = ref(false);
  const error = ref<string | null>(null);
  const initialized = ref(false);

  const isPlatformAdmin = ref(false);
  const currentUser = ref<WikiUser>({ id: '', name: '' });
  const spaces = ref<WikiSpace[]>([]);
  const pages = ref(new Map<string, WikiPage>());
  const allUsers = ref<WikiUser[]>([]);
  const grantedPageIds = ref<string[]>([]);
  /** 已加载过的目录键：`${spaceId}::${parentPageId ?? ''}` */
  const catalogLoaded = ref<Set<string>>(new Set());
  const catalogHasMore = ref<Record<string, boolean>>({});
  const catalogLoading = ref<Set<string>>(new Set());
  /** 已一次性加载整棵目录的空间 ID（子空间 + 文档元数据，无正文） */
  const spaceTreesLoaded = ref<Set<string>>(new Set());
  const spaceTreeLoading = ref<Set<string>>(new Set());
  /** 已发起/已完成的正文预取集合，避免并发重复请求 */
  const prefetched = new Set<string>();

  /** 空间 → 文档 索引，避免目录树递归时反复 filter（O(n²) → O(n)） */
  const pagesBySpace = computed(() => {
    const m = new Map<string, WikiPage[]>();
    for (const p of pages.value.values()) {
      const list = m.get(p.spaceId);
      if (list) list.push(p);
      else m.set(p.spaceId, [p]);
    }
    return m;
  });

  /** 父空间 → 子空间 索引 */
  const spacesByParent = computed(() => {
    const m = new Map<string, WikiSpace[]>();
    for (const s of spaces.value) {
      const key = s.parentId ?? '';
      const list = m.get(key);
      if (list) list.push(s);
      else m.set(key, [s]);
    }
    return m;
  });

  /** 当前用户可见空间 id 集合（权限判断用，随 spaces 变化重算） */
  const permissionSpaceIds = computed(() => new Set(spaces.value.map((s) => s.id)));

  /** 构造权限判断上下文（供抽出的纯函数使用） */
  function permissionCtx(): PermissionContext {
    return {
      isPlatformAdmin: isPlatformAdmin.value,
      currentUserId: currentUser.value.id,
      grantedPageIds: grantedPageIds.value,
      spaceIds: permissionSpaceIds.value,
      getSpace: (id) => getSpace(id),
    };
  }

  function catalogKey(spaceId: string, parentPageId: string | null = null) {
    return `${spaceId}::${parentPageId ?? ''}`;
  }

  function reset() {
    initialized.value = false;
    loading.value = false;
    error.value = null;
    currentUser.value = { id: '', name: '' };
    isPlatformAdmin.value = false;
    spaces.value = [];
    pages.value.clear();
    grantedPageIds.value = [];
    allUsers.value = [];
    catalogLoaded.value = new Set();
    catalogHasMore.value = {};
    catalogLoading.value = new Set();
    spaceTreesLoaded.value = new Set();
    spaceTreeLoading.value = new Set();
    prefetched.clear();
    accessRequestStore.reset();
    recentReadStore.reset();
  }

  async function bootstrap() {
    if (!getToken()) {
      initialized.value = false;
      return;
    }
    loading.value = true;
    error.value = null;
    try {
      const data = await api.bootstrap();
      currentUser.value = data.user;
      isPlatformAdmin.value = Boolean(data.user.isPlatformAdmin);
      spaces.value = data.spaces;
      // 进站不拉文档目录正文；侧栏/空间页按需 loadSpaceCatalog
      pages.value.clear();
      // bootstrap 会清空 pages，必须同步失效目录缓存，否则命中旧的 spaceTreesLoaded
      // 导致空间目录不再加载（刷新后目录为空/不一致）
      spaceTreesLoaded.value = new Set();
      spaceTreeLoading.value = new Set();
      catalogLoaded.value = new Set();
      catalogHasMore.value = {};
      catalogLoading.value = new Set();
      grantedPageIds.value = data.grantedPageIds;
      accessRequestStore.setPendingRequestPageIds(data.pendingRequestPageIds ?? []);
      initialized.value = true;
      await recentReadStore.refreshRecentRead();
      await accessRequestStore.loadMyAccessRequests();
    } catch (e) {
      error.value = e instanceof Error ? e.message : '加载失败';
      throw e;
    } finally {
      loading.value = false;
    }
  }

  function getSpace(id: string) {
    return spaces.value.find((s) => s.id === id);
  }

  function getPagesBySpace(spaceId: string) {
    return pagesBySpace.value.get(spaceId) ?? [];
  }

  /** 递归收集空间及其全部子空间 ID（仅含当前用户可见的子空间） */
  function collectDescendantSpaceIds(spaceId: string): string[] {
    const ids = [spaceId];
    for (const child of getChildSpaces(spaceId)) {
      ids.push(...collectDescendantSpaceIds(child.id));
    }
    return ids;
  }

  /** 空间及其子空间内的全部文档 */
  function getPagesBySpaceRecursive(spaceId: string) {
    const spaceIds = new Set(collectDescendantSpaceIds(spaceId));
    return getAllPages().filter((p) => spaceIds.has(p.spaceId));
  }

  function countViewablePagesBySpaceRecursive(spaceId: string) {
    return getPagesBySpaceRecursive(spaceId).filter((p) => canViewPage(p)).length;
  }

  function getPage(pageId: string) {
    return pages.value.get(pageId);
  }

  /** 全部页面数组视图（底层为 Map，外部遍历统一走此 getter） */
  function getAllPages(): WikiPage[] {
    return [...pages.value.values()];
  }

  function getTree(spaceId: string) {
    return buildTree(getPagesBySpace(spaceId).filter((p) => canViewPage(p)));
  }

  function isPersonalSpace(space: WikiSpace) {
    return isPersonalSpaceImpl(space);
  }

  function getPersonalSpace() {
    return spaces.value.find(
      (s) => isPersonalSpace(s) && s.ownerId === currentUser.value.id
    );
  }

  function getSharedSpaces() {
    return spaces.value.filter((s) => !isPersonalSpace(s) && wikiCanViewSpace(s));
  }

  function getRootSharedSpaces() {
    return getSharedSpaces().filter((s) => !s.parentId);
  }

  function getChildSpaces(parentId: string) {
    return (spacesByParent.value.get(parentId) ?? []).filter((s) => wikiCanViewSpace(s));
  }

  function canCreateSubSpace(space: WikiSpace, userId = currentUser.value.id): boolean {
    return canCreateSubSpaceImpl(space, permissionCtx(), userId);
  }

  function canCreatePageInSpace(space: WikiSpace, userId = currentUser.value.id): boolean {
    return canCreatePageInSpaceImpl(space, permissionCtx(), userId);
  }

  function canManageSpace(space: WikiSpace, userId = currentUser.value.id): boolean {
    return canManageSpaceImpl(space, permissionCtx(), userId);
  }

  function canDeleteSpace(space: WikiSpace, userId = currentUser.value.id): boolean {
    return canDeleteSpaceImpl(space, permissionCtx(), userId);
  }

  function wikiCanViewSpace(space: WikiSpace, userId = currentUser.value.id) {
    return canViewSpaceImpl(space, permissionCtx(), userId);
  }

  function canViewSpace(space: WikiSpace, userId = currentUser.value.id): boolean {
    return canViewSpaceImpl(space, permissionCtx(), userId);
  }

  function canViewPage(page: WikiPage, userId = currentUser.value.id): boolean {
    return canViewPageImpl(page, permissionCtx(), userId);
  }

  function canEditPage(page: WikiPage, userId = currentUser.value.id): boolean {
    return canEditPageImpl(page, permissionCtx(), userId);
  }

  function canDeletePage(page: WikiPage, userId = currentUser.value.id): boolean {
    return canDeletePageImpl(page, permissionCtx(), userId);
  }

  /** 判断当前用户是否可查看该文档的读者列表（owner / 空间 admin / 平台管理员） */
  function canViewReaders(page: WikiPage, userId = currentUser.value.id): boolean {
    return canViewReadersImpl(page, permissionCtx(), userId);
  }

  async function getPageReaders(pageId: string) {
    const { readers } = await api.getPageReaders(pageId);
    return readers;
  }

  function getMyDocuments(userId = currentUser.value.id) {
    return getAllPages()
      .filter((p) => p.editorId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async function loadUsers() {
    if (!isPlatformAdmin.value) {
      allUsers.value = [];
      return [];
    }
    const { users } = await api.listUsers();
    allUsers.value = users;
    return users;
  }

  function getAccessiblePages(userId = currentUser.value.id) {
    return getAllPages().filter((p) => canViewPage(p, userId));
  }

  async function recordPageView(pageId: string) {
    const page = getPage(pageId);
    if (!page || !canViewPage(page)) return;
    try {
      const { viewCount } = await api.recordView(pageId);
      page.viewCount = viewCount;
      await recentReadStore.refreshRecentRead();
    } catch {
      /* ignore */
    }
  }

  const hotPages = computed(() =>
    [...getAccessiblePages()].sort((a, b) => b.viewCount - a.viewCount).slice(0, 8)
  );

  function upsertPage(page: WikiPage) {
    pages.value.set(page.id, page);
    if (page.content) {
      void import('@/services/page-content-cache').then(({ putCachedPageContent }) =>
        putCachedPageContent({
          id: page.id,
          content: page.content,
          updatedAt: page.updatedAt,
        })
      );
    }
  }

  function upsertSpace(space: WikiSpace) {
    const idx = spaces.value.findIndex((s) => s.id === space.id);
    if (idx >= 0) spaces.value[idx] = space;
    else spaces.value.push(space);
  }

  /** 按需加载某空间下一层目录（子空间 + 文档元数据），带条数上限 */
  async function loadSpaceCatalog(
    spaceId: string,
    opts?: {
      parentPageId?: string | null;
      limit?: number;
      offset?: number;
      force?: boolean;
      append?: boolean;
    }
  ) {
    const parentPageId = opts?.parentPageId ?? null;
    const key = catalogKey(spaceId, parentPageId);
    const offset = opts?.offset ?? 0;
    if (!opts?.force && !opts?.append && catalogLoaded.value.has(key) && offset === 0) {
      return {
        hasMore: Boolean(catalogHasMore.value[key]),
        total: 0,
      };
    }
    if (catalogLoading.value.has(key) && !opts?.append) {
      return { hasMore: Boolean(catalogHasMore.value[key]), total: 0 };
    }

    catalogLoading.value = new Set(catalogLoading.value).add(key);
    try {
      const res = await api.getSpaceCatalog(spaceId, {
        limit: opts?.limit ?? 12,
        offset,
        parentPageId,
      });
      upsertSpace(res.space);
      for (const s of res.childSpaces) upsertSpace(s);
      for (const p of res.pages) {
        const existing = getPage(p.id);
        upsertPage(existing?.content ? { ...p, content: existing.content } : p);
      }
      const nextLoaded = new Set(catalogLoaded.value);
      nextLoaded.add(key);
      catalogLoaded.value = nextLoaded;
      catalogHasMore.value = { ...catalogHasMore.value, [key]: res.hasMore };
      return { hasMore: res.hasMore, total: res.total, limit: res.limit, offset: res.offset };
    } finally {
      const next = new Set(catalogLoading.value);
      next.delete(key);
      catalogLoading.value = next;
    }
  }

  /** 一次性加载某空间整棵目录（全部后代子空间 + 文档元数据，无正文） */
  async function loadSpaceTree(spaceId: string, opts?: { force?: boolean }) {
    if (!opts?.force && spaceTreesLoaded.value.has(spaceId)) return true;
    if (spaceTreeLoading.value.has(spaceId)) return true;

    spaceTreeLoading.value = new Set(spaceTreeLoading.value).add(spaceId);
    try {
      const res = await api.getSpaceTree(spaceId);
      upsertSpace(res.space);
      for (const s of res.childSpaces) upsertSpace(s);
      for (const p of res.pages) {
        const existing = getPage(p.id);
        upsertPage(existing?.content ? { ...p, content: existing.content } : p);
      }
      // 整棵子树已一次性拉取，标记请求空间及其全部后代子空间为已加载，
      // 避免展开子空间时再次触发 GET /spaces/:id/tree 造成卡顿
      const loaded = new Set(spaceTreesLoaded.value);
      loaded.add(spaceId);
      for (const s of res.childSpaces) loaded.add(s.id);
      spaceTreesLoaded.value = loaded;
      return true;
    } catch (e) {
      const { ApiError } = await import('@/services/api');
      if (e instanceof ApiError && e.status === 404) return false;
      throw e;
    } finally {
      const next = new Set(spaceTreeLoading.value);
      next.delete(spaceId);
      spaceTreeLoading.value = next;
    }
  }

  function isSpaceTreeLoaded(spaceId: string) {
    return spaceTreesLoaded.value.has(spaceId);
  }

  function isCatalogLoaded(spaceId: string, parentPageId: string | null = null) {
    return (
      spaceTreesLoaded.value.has(spaceId) ||
      catalogLoaded.value.has(catalogKey(spaceId, parentPageId))
    );
  }

  function catalogHasMoreEntries(spaceId: string, parentPageId: string | null = null) {
    if (spaceTreesLoaded.value.has(spaceId)) return false;
    return Boolean(catalogHasMore.value[catalogKey(spaceId, parentPageId)]);
  }

  function isCatalogLoading(spaceId: string, parentPageId: string | null = null) {
    return catalogLoading.value.has(catalogKey(spaceId, parentPageId));
  }

  /** 本地缓存没有时，按 id 拉取并写入 store（CodeWiki 刚生成等场景） */
  async function ensurePage(pageId: string) {
    return loadPageContent(pageId);
  }

  /** 按需加载正文：优先 IndexedDB 缓存（版本=updatedAt），否则请求接口；404 返回 null */
  async function loadPageContent(pageId: string, opts?: { force?: boolean }) {
    const { getCachedPageContent, putCachedPageContent } = await import(
      '@/services/page-content-cache'
    );

    const existing = getPage(pageId);
    if (!opts?.force && existing) {
      const cached = await getCachedPageContent(pageId, existing.updatedAt);
      if (cached != null) {
        if (cached !== existing.content) upsertPage({ ...existing, content: cached });
        return getPage(pageId);
      }
      // 本地已有正文直接复用，避免重复请求
      if (existing.content) return existing;
    }

    try {
      const { page, space } = await api.getPage(pageId);
      upsertSpace(space);
      upsertPage(page);
      await putCachedPageContent({
        id: page.id,
        content: page.content,
        updatedAt: page.updatedAt,
      });
      return page;
    } catch (e) {
      const { ApiError } = await import('@/services/api');
      if (e instanceof ApiError && e.status === 404) return null;
      return existing ?? null;
    }
  }

  /** 后台预取正文：目录加载后批量拉取缺失正文，命中 store/IndexedDB，打开时即时显示 */
  async function prefetchPageContent(pageIds: string[]) {
    const missing = [
      ...new Set(pageIds.filter((id) => !prefetched.has(id) && getPage(id) && !getPage(id)!.content)),
    ];
    if (!missing.length) return;
    for (const id of missing) prefetched.add(id);
    try {
      const { pages: loaded } = await api.getPagesContent(missing);
      // 原地写 content，不替换数组引用：目录树只读 title/parentId/editorId 等元数据，
      // 不依赖 content，因此不会触发目录重建，预取回来不会让页面卡顿
      for (const l of loaded) {
        const p = getPage(l.id);
        if (p && l.content) {
          p.content = l.content;
          p.updatedAt = l.updatedAt;
        }
      }
      for (const l of loaded) {
        if (l.content) {
          void import('@/services/page-content-cache').then(({ putCachedPageContent }) =>
            putCachedPageContent({ id: l.id, content: l.content, updatedAt: l.updatedAt })
          );
        }
      }
    } catch {
      // 预取失败静默：移除标记，打开时仍会走单页拉取
      for (const id of missing) prefetched.delete(id);
    }
  }

  /** 仅校验当前页版本；若服务端已更新返回新 updatedAt */
  async function checkPageVersion(pageId: string): Promise<{ stale: boolean; updatedAt?: string }> {
    const local = getPage(pageId);
    if (!local) return { stale: false };
    try {
      const { page } = await api.getPageMeta(pageId);
      if (page.updatedAt !== local.updatedAt) {
        return { stale: true, updatedAt: page.updatedAt };
      }
      return { stale: false, updatedAt: page.updatedAt };
    } catch {
      return { stale: false };
    }
  }

  async function updatePage(
    pageId: string,
    title: string,
    content: string,
    visibility?: PageVisibility,
    allowedUserIds?: string[]
  ) {
    const page = getPage(pageId);
    if (!page) return;
    const { page: updated } = await api.updatePage(pageId, {
      title,
      content,
      visibility: visibility ?? page.visibility,
      allowedUserIds: allowedUserIds ?? page.allowedUserIds,
    });
    upsertPage(updated);
  }

  async function publishPage(
    pageId: string,
    title: string,
    content: string,
    visibility: PageVisibility,
    allowedUserIds: string[],
    baseRevNo: number
  ) {
    const r = await collabStore.publishPage(pageId, title, content, visibility, allowedUserIds, baseRevNo);
    if (r.conflict) {
      return {
        conflict: true as const,
        mergedDraft: r.mergedDraft,
        conflictList: r.conflictList,
      };
    }
    if (r.page) upsertPage(r.page);
    return { conflict: false as const, newRevNo: r.newRevNo };
  }

  async function saveWikiPageCollab(
    pageId: string,
    baseRevNo: number,
    draftContent: string,
    meta?: {
      title?: string;
      visibility?: PageVisibility;
      allowedUserIds?: string[];
      editorUserIds?: string[];
      editorMode?: EditorMode;
    }
  ) {
    const r = await collabStore.saveWikiPageCollab(pageId, baseRevNo, draftContent, meta);
    if (r.conflict) {
      return {
        conflict: true as const,
        mergedDraft: r.mergedDraft,
        conflictList: r.conflictList,
      };
    }
    if (r.page) upsertPage(r.page);
    return { conflict: false as const, newRevNo: r.newRevNo };
  }

  async function resolveWikiConflict(
    pageId: string,
    finalContent: string,
    meta?: { title?: string; visibility?: PageVisibility; allowedUserIds?: string[] }
  ) {
    const { page, newRevNo } = await collabStore.resolveWikiConflict(pageId, finalContent, meta);
    upsertPage(page);
    return newRevNo;
  }

  async function createSpace(name: string, description = '', parentId?: string | null) {
    const { space } = await api.createSpace({ name, description, parentId: parentId ?? undefined });
    spaces.value.push(space);
    if (parentId) {
      const key = catalogKey(parentId, null);
      const next = new Set(catalogLoaded.value);
      next.delete(key);
      catalogLoaded.value = next;
    }
    return space.id;
  }

  async function updateSpace(spaceId: string, data: { name?: string; description?: string }) {
    const { space } = await api.updateSpace(spaceId, data);
    upsertSpace(space);
    return space;
  }

  async function deleteSpace(spaceId: string) {
    const space = getSpace(spaceId);
    await api.deleteSpace(spaceId);
    spaces.value = spaces.value.filter((s) => s.id !== spaceId);
    for (const p of getAllPages()) {
      if (p.spaceId === spaceId) pages.value.delete(p.id);
    }
    if (space?.parentId) {
      const key = catalogKey(space.parentId, null);
      const next = new Set(catalogLoaded.value);
      next.delete(key);
      catalogLoaded.value = next;
    }
  }

  async function renamePage(pageId: string, title: string) {
    const page = getPage(pageId);
    if (!page) throw new Error('文档不存在');
    const { page: updated } = await api.updatePage(pageId, {
      title: title.trim(),
      visibility: page.visibility,
      allowedUserIds: page.allowedUserIds,
    });
    // 保留本地已加载正文，避免被空 content 覆盖
    upsertPage({
      ...updated,
      content: updated.content || page.content,
    });
    return updated;
  }

  async function createPage(
    spaceId: string,
    title: string,
    parentId: string | null = null,
    visibility?: PageVisibility,
    allowedUserIds: string[] = [],
    content = '',
    editorUserIds: string[] = [],
    editorMode?: EditorMode
  ) {
    const space = getSpace(spaceId);
    const vis = visibility ?? (space?.isPersonal ? 'private' : 'public');
    const { page } = await api.createPage({
      spaceId,
      title,
      parentId,
      visibility: vis,
      allowedUserIds,
      editorUserIds,
      content,
      editorMode,
    });
    pages.value.set(page.id, page);
    return page.id;
  }

  async function deletePage(pageId: string) {
    const page = getPage(pageId);
    const space = page ? getSpace(page.spaceId) : undefined;
    const othersPersonal =
      space &&
      isPersonalSpace(space) &&
      space.ownerId !== currentUser.value.id;

    if (isPlatformAdmin.value && !othersPersonal) {
      await api.deleteAdminPage(pageId);
    } else {
      await api.deletePage(pageId);
    }
    const removeIds = new Set<string>();
    const allPages = getAllPages();
    const stack = [pageId];
    while (stack.length) {
      const cur = stack.pop()!;
      if (removeIds.has(cur)) continue;
      removeIds.add(cur);
      for (const p of allPages) {
        if (p.parentId === cur) stack.push(p.id);
      }
    }
    for (const id of removeIds) pages.value.delete(id);
  }

  /** 本地移除一批页面（如 CodeWiki 删除后同步侧栏） */
  function removePagesLocal(pageIds: string[]) {
    if (!pageIds.length) return;
    for (const id of pageIds) pages.value.delete(id);
  }

  async function publishPageToSpace(
    pageId: string,
    targetSpaceId: string,
    visibility: PageVisibility = 'public',
    allowedUserIds: string[] = []
  ) {
    const { page } = await api.publishPageToSpace(pageId, {
      targetSpaceId,
      visibility,
      allowedUserIds,
    });
    upsertPage(page);
    return page;
  }

  /** 搜索文档：AC 引擎版，返回带命中位置/片段的 SearchHit[]（不再是完整 WikiPage） */
  async function searchPages(query: string): Promise<import('@/types/search').SearchHit[]> {
    const q = query.trim();
    if (!q) return [];
    const { pages: results } = await api.searchPages(q);
    return results;
  }

  function visibilityLabel(v: PageVisibility) {
    return { public: '公开', private: '私密', restricted: '指定人', team: '团队成员' }[v];
  }

  return {
    loading,
    error,
    initialized,
    spaces,
    pages,
    currentUser,
    isPlatformAdmin,
    accessRequests: accessRequestStore.myAccessRequests,
    myAccessRequests: accessRequestStore.myAccessRequests,
    pendingApprovals: accessRequestStore.pendingApprovals,
    allUsers,
    hotPages,
    grantedPageIds,
    reset,
    bootstrap,
    getSpace,
    getPersonalSpace,
    getSharedSpaces,
    getRootSharedSpaces,
    getChildSpaces,
    canCreateSubSpace,
    canManageSpace,
    canDeleteSpace,
    getPagesBySpace,
    getPagesBySpaceRecursive,
    countViewablePagesBySpaceRecursive,
    getPage,
    getAllPages,
    ensurePage,
    loadPageContent,
    prefetchPageContent,
    checkPageVersion,
    loadSpaceCatalog,
    loadSpaceTree,
    isSpaceTreeLoaded,
    isCatalogLoaded,
    catalogHasMoreEntries,
    isCatalogLoading,
    upsertPage,
    upsertSpace,
    getTree,
    canViewSpace,
    canCreatePageInSpace,
    canViewPage,
    canEditPage,
    canDeletePage,
    canViewReaders,
    getPageReaders,
    /** 新建文档可选模板（供 PageEditView 渲染） */
    templates: MARKDOWN_TEMPLATES.map((t) => ({
      id: t.id,
      icon: { blank: '📄', guide: '📘', api: '🔌', meeting: '📝' }[t.id] ?? '📄',
      name: t.label,
      desc: t.description,
      content: t.content,
    })),
    getMyDocuments,
    getAccessiblePages,
    hasPendingRequest: accessRequestStore.hasPendingRequest,
    requestAccess: accessRequestStore.requestAccess,
    remindAccessRequest: accessRequestStore.remindAccessRequest,
    loadPageApprovers: accessRequestStore.loadPageApprovers,
    loadMyAccessRequests: accessRequestStore.loadMyAccessRequests,
    loadPendingApprovals: accessRequestStore.loadPendingApprovals,
    approveAccessRequest: accessRequestStore.approveAccessRequest,
    rejectAccessRequest: accessRequestStore.rejectAccessRequest,
    getAccessRequestForPage: accessRequestStore.getAccessRequestForPage,
    getEditRequestForPage: accessRequestStore.getEditRequestForPage,
    recordPageView,
    getRecentRead: recentReadStore.getRecentRead,
    updatePage,
    publishPage,
    saveDraft: collabStore.saveDraft,
    loadDraft: collabStore.loadDraft,
    loadWikiEditInfo: collabStore.loadWikiEditInfo,
    saveWikiPageCollab,
    getWikiConflictDraft: collabStore.getWikiConflictDraft,
    resolveWikiConflict,
    createPage,
    createSpace,
    updateSpace,
    deleteSpace,
    renamePage,
    deletePage,
    removePagesLocal,
    publishPageToSpace,
    searchPages,
    visibilityLabel,
    loadUsers,
    refreshRecentRead: recentReadStore.refreshRecentRead,
  };
});
