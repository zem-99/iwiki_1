import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import type { PageVisibility } from '@/stores/wiki';
import { useCollabModeChoice } from '@/composables/wiki/useCollabModeChoice';
import { useStartNewDocument } from '@/composables/wiki/useStartNewDocument';
import { useFavoriteStore } from '@/stores/wiki/useFavoriteStore';
import { api } from '@/services/api';
import type { SpaceQuotaInfo } from '@/types/space-quota';
import type { TreeContextMenuItem, TreeContextTarget } from '@/composables/wiki/tree-context-types';

export function useWikiTreeContextMenu(options: {
  /** 文档创建成功后回调（侧栏用于展开父级、显示新节点） */
  onPageCreated?: (spaceId: string, pageId: string, parentId: string | null) => void;
} = {}) {
  const router = useRouter();
  const wiki = useWikiStore();
  const favoriteStore = useFavoriteStore();
  const collabChoice = useCollabModeChoice();
  const { startNewDocument } = useStartNewDocument();

  const menuOpen = ref(false);
  const menuX = ref(0);
  const menuY = ref(0);
  const menuItems = ref<TreeContextMenuItem[]>([]);
  const target = ref<TreeContextTarget | null>(null);

  const showCreateSpace = ref(false);
  const newSpaceName = ref('');
  const createSpaceParentId = ref<string | null>(null);
  /** 无 parent = 管理员新建顶级共享空间 */
  const createSpaceAsRoot = ref(false);

  const showRenameSpace = ref(false);
  const renameSpaceId = ref('');
  const renameSpaceName = ref('');

  /* ---- 空间配额 ---- */
  const showSpaceQuota = ref(false);
  const quotaSpaceId = ref('');
  const quotaSpaceName = ref('');
  const quotaInfo = ref<SpaceQuotaInfo | null>(null);
  const quotaLoading = ref(false);
  const quotaSaving = ref(false);
  const quotaMaxPages = ref('');
  const quotaMaxBytesMb = ref('');
  /** 迁移至空间 */
  const showMoveSpace = ref(false);
  const moveSpaceId = ref('');
  const moveSpaceName = ref('');
  const moveTargetSpaceId = ref('');

  const showRenamePage = ref(false);
  const renamePageId = ref('');
  const renamePageTitle = ref('');

  const showPublish = ref(false);
  const publishPageId = ref('');
  const publishFromSpaceId = ref('');
  const publishTargetSpaceId = ref('');
  const publishVisibility = ref<PageVisibility>('public');

  const sharedSpaces = computed(() => wiki.getSharedSpaces());

  /** 「迁移至空间」的目标候选：我能管理的空间（排除自己） */
  const movableSpaces = computed(() =>
    wiki.getSharedSpaces().filter((s) => wiki.canManageSpace(s))
  );

  const createSpaceParentLabel = computed(() => {
    if (createSpaceAsRoot.value) return '';
    if (!createSpaceParentId.value) return '';
    return wiki.getSpace(createSpaceParentId.value)?.name ?? '';
  });

  function buildMenuItems(t: TreeContextTarget): TreeContextMenuItem[] {
    const items: TreeContextMenuItem[] = [];

    if (t.kind === 'root') {
      // 在某个 wiki 内的空白处右键：等同于在该根空间上右键，可直接新建文档/子空间
      const scoped = t.spaceId ? wiki.getSpace(t.spaceId) : undefined;
      if (scoped && wiki.canViewSpace(scoped)) {
        if (wiki.canCreatePageInSpace(scoped)) {
          items.push({ id: 'create-page-rich', label: '新建文档' });
          items.push({ id: 'create-page-md', label: '新建 Markdown 文档' });
        }
        if (wiki.canCreateSubSpace(scoped)) {
          items.push({ id: 'create-sub-space', label: '新建子空间' });
        }
      }
      items.push({
        id: 'create-root-space',
        label: wiki.isPlatformAdmin ? '新建共享空间' : '新建我的知识库',
        dividerBefore: items.length > 0,
      });
      return items;
    }

    if (t.kind === 'space' && t.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!space) return items;

      if (wiki.canViewSpace(space)) {
        items.push({ id: 'create-page-rich', label: '新建富文本文档' });
        items.push({ id: 'create-page-md', label: '新建 Markdown 文档' });
      }

      if (wiki.canCreateSubSpace(space)) {
        items.push({ id: 'create-sub-space', label: '新建子空间' });
      }

      if (wiki.canManageSpace(space)) {
        items.push({ id: 'rename-space', label: '重命名', dividerBefore: items.length > 0 });
        items.push({ id: 'space-quota', label: '空间配额…' });
        // 臃肿根空间的拆分动作只给管理员：整棵子空间树随迁，成为独立知识库
        if (wiki.isPlatformAdmin && space.parentId) {
          items.push({ id: 'make-root-space', label: '迁移成根空间' });
        }
        items.push({ id: 'move-space', label: '迁移至空间…' });
        // 管理员/创建者可手动配置是否作为根空间展示（仅顶级空间可配）
        if (!space.parentId) {
          items.push({
            id: 'toggle-root-flag',
            label: space.isRoot === false ? '设为根空间' : '从知识库列表移除根标记',
          });
        }
      }

      if (wiki.canDeleteSpace(space)) {
        items.push({
          id: 'delete-space',
          label: '删除空间（含全部内容）',
          danger: true,
          dividerBefore: items.length > 0,
        });
      }
      return items;
    }

    if (t.kind === 'page' && t.spaceId && t.pageId) {
      const page = wiki.getPage(t.pageId);
      if (!page) return items;

      items.push({ id: 'open-page', label: '打开' });

      // 收藏 / 置顶：两者解耦于文档权限，任何可见文档都能收进「我的收藏」
      const favorited = favoriteStore.isFavorited(page.id);
      items.push(
        favorited
          ? { id: 'unfavorite-page', label: '取消收藏' }
          : { id: 'favorite-page', label: '收藏' }
      );
      if (favorited) {
        items.push(
          favoriteStore.isPinned(page.id)
            ? { id: 'unpin-page', label: '取消置顶' }
            : { id: 'pin-page', label: '置顶' }
        );
      }

      if (wiki.canEditPage(page)) {
        items.push({ id: 'create-sub-page-rich', label: '新建子文档', dividerBefore: true });
        items.push({ id: 'create-sub-page-md', label: '新建 Markdown 子文档' });
        items.push({ id: 'rename-page', label: '重命名', dividerBefore: true });
      }

      if (t.isPersonal && page.editorId === wiki.currentUser.id) {
        items.push({ id: 'publish-page', label: '发布到空间…', dividerBefore: items.length > 0 });
      }

      if (wiki.canDeletePage(page)) {
        items.push({ id: 'delete-page', label: '删除', danger: true, dividerBefore: true });
      }
    }

    return items;
  }

  function openMenu(e: MouseEvent, t: TreeContextTarget) {
    e.preventDefault();
    e.stopPropagation();
    const items = buildMenuItems(t);
    if (!items.length) return;
    target.value = t;
    menuItems.value = items;
    menuX.value = e.clientX;
    menuY.value = e.clientY;
    menuOpen.value = true;
  }

  function closeMenu() {
    menuOpen.value = false;
    target.value = null;
  }

  async function createPageInSpace(
    spaceId: string,
    parentId: string | null = null,
    editorMode: 'rich' | 'markdown' = 'rich'
  ) {
    // 走统一的「新建草稿」流程：不立即入库，发布时才创建页面
    await startNewDocument(spaceId, parentId, editorMode);
  }

  async function handleMenuSelect(id: string) {
    const t = target.value;

    if (
      t?.pageId &&
      (id === 'favorite-page' ||
        id === 'unfavorite-page' ||
        id === 'pin-page' ||
        id === 'unpin-page')
    ) {
      const page = wiki.getPage(t.pageId);
      const space = page ? wiki.getSpace(page.spaceId) : undefined;
      closeMenu();
      if (!page || !space) return;
      try {
        if (id === 'favorite-page') await favoriteStore.favorite(page, space);
        else if (id === 'unfavorite-page') await favoriteStore.unfavorite(page.id);
        else await favoriteStore.setPinned(page, space, id === 'pin-page');
      } catch (e) {
        window.alert(e instanceof Error ? e.message : '操作失败');
      }
      return;
    }

    if (id === 'publish-page' && t?.pageId) {
      publishPageId.value = t.pageId;
      publishFromSpaceId.value = t.spaceId ?? '';
      publishTargetSpaceId.value = sharedSpaces.value[0]?.id ?? '';
      publishVisibility.value = 'public';
      closeMenu();
      showPublish.value = true;
      return;
    }

    if (id === 'rename-space' && t?.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!space || !wiki.canManageSpace(space)) return;
      renameSpaceId.value = space.id;
      renameSpaceName.value = space.name;
      closeMenu();
      showRenameSpace.value = true;
      return;
    }

    if (id === 'space-quota' && t?.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!space || !wiki.canManageSpace(space)) return;
      closeMenu();
      void openSpaceQuota(space.id, space.name);
      return;
    }

    if (id === 'make-root-space' && t?.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!wiki.isPlatformAdmin || !space || !wiki.canManageSpace(space) || !space.parentId) return;
      closeMenu();
      if (!confirm(`把「${space.name}」（含其子空间与文档）迁移为独立知识库？`)) return;
      try {
        await wiki.makeSpaceRoot(space.id);
      } catch (e) {
        window.alert(e instanceof Error ? e.message : '迁移失败');
      }
      return;
    }

    if (id === 'move-space' && t?.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!space || !wiki.canManageSpace(space)) return;
      moveSpaceId.value = space.id;
      moveSpaceName.value = space.name;
      // 默认目标：第一个可选的其他空间
      moveTargetSpaceId.value = movableSpaces.value.find((s) => s.id !== space.id)?.id ?? '';
      closeMenu();
      showMoveSpace.value = true;
      return;
    }

    if (id === 'toggle-root-flag' && t?.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!space || !wiki.canManageSpace(space) || space.parentId) return;
      closeMenu();
      try {
        await wiki.updateSpace(space.id, { isRoot: space.isRoot === false });
      } catch (e) {
        window.alert(e instanceof Error ? e.message : '操作失败');
      }
      return;
    }

    if (id === 'rename-page' && t?.pageId) {
      const page = wiki.getPage(t.pageId);
      if (!page || !wiki.canEditPage(page)) return;
      renamePageId.value = page.id;
      renamePageTitle.value = page.title;
      closeMenu();
      showRenamePage.value = true;
      return;
    }

    closeMenu();
    if (!t) return;

    if (id === 'create-root-space') {
      createSpaceAsRoot.value = true;
      createSpaceParentId.value = null;
      newSpaceName.value = '';
      showCreateSpace.value = true;
      return;
    }

    if (id === 'create-sub-space' && t.spaceId) {
      createSpaceAsRoot.value = false;
      createSpaceParentId.value = t.spaceId;
      newSpaceName.value = '';
      showCreateSpace.value = true;
      return;
    }

    if (id === 'create-page-rich' && t.spaceId) {
      await createPageInSpace(t.spaceId, null, 'rich');
      return;
    }

    if (id === 'create-page-md' && t.spaceId) {
      await createPageInSpace(t.spaceId, null, 'markdown');
      return;
    }

    if (id === 'create-sub-page-rich' && t.spaceId && t.pageId) {
      await createPageInSpace(t.spaceId, t.pageId, 'rich');
      return;
    }

    if (id === 'create-sub-page-md' && t.spaceId && t.pageId) {
      await createPageInSpace(t.spaceId, t.pageId, 'markdown');
      return;
    }

    if (id === 'create-page' && t.spaceId) {
      await createPageInSpace(t.spaceId, null, 'rich');
      return;
    }

    if (id === 'open-page' && t.spaceId && t.pageId) {
      await router.push({ name: 'page', params: { spaceId: t.spaceId, pageId: t.pageId } });
      return;
    }

    if (id === 'delete-space' && t.spaceId) {
      const space = wiki.getSpace(t.spaceId);
      if (!space || !wiki.canDeleteSpace(space)) return;
      if (
        !confirm(
          `确定删除空间「${space.name}」？\n其下全部子空间与文档（含子文档）将一并删除，不可恢复。`
        )
      )
        return;
      const parentId = space.parentId ?? null;
      try {
        await wiki.deleteSpace(t.spaceId);
      } catch (e) {
        window.alert(e instanceof Error ? e.message : '删除失败');
        return;
      }
      const route = router.currentRoute.value;
      if (route.params.spaceId === t.spaceId || insideDeletedSpace(t.spaceId)) {
        // 退回上一级空间，而不是直接甩回首页；没有上级才回知识库列表
        await router.push(
          parentId
            ? { name: 'space', params: { spaceId: parentId } }
            : { name: 'spaces' }
        );
      }
      return;
    }

    if (id === 'delete-page' && t.pageId) {
      const page = wiki.getPage(t.pageId);
      if (!page || !wiki.canDeletePage(page)) return;
      const hasChildren = wiki.getPagesBySpace(page.spaceId).some((p) => p.parentId === page.id);
      const suffix = hasChildren ? '（含子文档）' : '';
      if (!confirm(`确定删除「${page.title}」${suffix}？`)) return;
      const parentPageId = page.parentId ?? null;
      const pageSpaceId = page.spaceId;
      try {
        await wiki.deletePage(t.pageId);
      } catch (e) {
        window.alert(e instanceof Error ? e.message : '删除失败');
        return;
      }
      if (routeIsCurrentPage(t.spaceId, t.pageId)) {
        // 退回父文档或所在空间，而不是甩回首页
        await router.push(
          parentPageId
            ? { name: 'page', params: { spaceId: pageSpaceId, pageId: parentPageId } }
            : { name: 'space', params: { spaceId: pageSpaceId } }
        );
      }
    }
  }

  function routeIsCurrentPage(spaceId?: string, pageId?: string) {
    const route = router.currentRoute.value;
    return route.params.spaceId === spaceId && route.params.pageId === pageId;
  }

  /** 当前路由是否在被删空间的子树内（删除后需要离开该区域） */
  function insideDeletedSpace(spaceId: string): boolean {
    const route = router.currentRoute.value;
    const currentSpaceId = route.params.spaceId as string | undefined;
    if (!currentSpaceId) return false;
    const subtree = wiki.collectDescendantSpaceIds(spaceId);
    return subtree.includes(currentSpaceId);
  }

  async function submitCreateSpace() {
    const name = newSpaceName.value.trim();
    if (!name) return;

    if (createSpaceAsRoot.value) {
      // 管理员建共享根空间；普通用户建私密个人知识库
      const visibility = wiki.isPlatformAdmin ? 'public' : 'private';
      await wiki.createSpace(name, '', null, { visibility, isRoot: true });
    } else {
      if (!createSpaceParentId.value) return;
      const parent = wiki.getSpace(createSpaceParentId.value);
      if (!parent || !wiki.canCreateSubSpace(parent)) return;
      await wiki.createSpace(name, '', createSpaceParentId.value);
    }

    showCreateSpace.value = false;
    newSpaceName.value = '';
    createSpaceParentId.value = null;
    createSpaceAsRoot.value = false;
  }

  async function submitRenameSpace() {
    const name = renameSpaceName.value.trim();
    if (!name || !renameSpaceId.value) return;
    try {
      await wiki.updateSpace(renameSpaceId.value, { name });
      showRenameSpace.value = false;
      renameSpaceId.value = '';
      renameSpaceName.value = '';
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '重命名失败');
    }
  }

  async function submitMoveSpace() {
    if (!moveSpaceId.value || !moveTargetSpaceId.value) return;
    if (moveTargetSpaceId.value === moveSpaceId.value) return;
    try {
      await wiki.moveSpace(moveSpaceId.value, moveTargetSpaceId.value);
      showMoveSpace.value = false;
      moveSpaceId.value = '';
      moveSpaceName.value = '';
      moveTargetSpaceId.value = '';
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '迁移失败');
    }
  }

  /** 空字符串 = 不限；非法输入返回 'invalid' */
  function parseQuotaInput(value: string): number | null | 'invalid' {
    const text = value.trim();
    if (!text) return null;
    const n = Number(text);
    if (!Number.isFinite(n) || n < 0) return 'invalid';
    return n;
  }

  function formatQuotaBytes(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  async function openSpaceQuota(spaceId: string, spaceName: string) {
    quotaSpaceId.value = spaceId;
    quotaSpaceName.value = spaceName;
    quotaMaxPages.value = '';
    quotaMaxBytesMb.value = '';
    quotaInfo.value = null;
    quotaLoading.value = true;
    showSpaceQuota.value = true;
    try {
      const info = await api.getSpaceQuota(spaceId);
      quotaInfo.value = info;
      quotaMaxPages.value = info.limits.maxPages === null ? '' : String(info.limits.maxPages);
      quotaMaxBytesMb.value =
        info.limits.maxBytes === null
          ? ''
          : String(Math.round((info.limits.maxBytes / 1024 / 1024) * 100) / 100);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '读取空间配额失败');
      showSpaceQuota.value = false;
    } finally {
      quotaLoading.value = false;
    }
  }

  async function submitSpaceQuota() {
    if (!quotaSpaceId.value) return;
    const maxPages = parseQuotaInput(quotaMaxPages.value);
    const maxBytesMb = parseQuotaInput(quotaMaxBytesMb.value);
    if (maxPages === 'invalid' || maxBytesMb === 'invalid') {
      window.alert('文档数与存储上限请填写非负数字；留空表示不限。');
      return;
    }
    quotaSaving.value = true;
    try {
      quotaInfo.value = await api.setSpaceQuota(quotaSpaceId.value, {
        maxPages: maxPages === null ? null : Math.floor(maxPages),
        maxBytes: maxBytesMb === null ? null : Math.round(maxBytesMb * 1024 * 1024),
      });
      showSpaceQuota.value = false;
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '保存空间配额失败');
    } finally {
      quotaSaving.value = false;
    }
  }

  async function clearSpaceQuotaLimits() {
    if (!quotaSpaceId.value) return;
    quotaSaving.value = true;
    try {
      quotaInfo.value = await api.clearSpaceQuota(quotaSpaceId.value);
      quotaMaxPages.value = '';
      quotaMaxBytesMb.value = '';
      showSpaceQuota.value = false;
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '取消空间配额失败');
    } finally {
      quotaSaving.value = false;
    }
  }

  async function submitRenamePage() {
    const title = renamePageTitle.value.trim();
    if (!title || !renamePageId.value) return;
    try {
      await wiki.renamePage(renamePageId.value, title);
      showRenamePage.value = false;
      renamePageId.value = '';
      renamePageTitle.value = '';
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '重命名失败');
    }
  }

  async function submitPublish() {
    if (!publishPageId.value || !publishTargetSpaceId.value) return;
    await wiki.publishPageToSpace(
      publishPageId.value,
      publishTargetSpaceId.value,
      publishVisibility.value
    );
    showPublish.value = false;
    if (routeIsCurrentPage(publishFromSpaceId.value, publishPageId.value)) {
      await router.push({
        name: 'page',
        params: { spaceId: publishTargetSpaceId.value, pageId: publishPageId.value },
      });
    }
    publishPageId.value = '';
    publishFromSpaceId.value = '';
  }

  return {
    menuOpen,
    menuX,
    menuY,
    menuItems,
    openMenu,
    closeMenu,
    handleMenuSelect,
    showCreateSpace,
    newSpaceName,
    createSpaceParentLabel,
    createSpaceAsRoot,
    submitCreateSpace,
    showRenameSpace,
    renameSpaceName,
    submitRenameSpace,
    showMoveSpace,
    moveSpaceName,
    moveTargetSpaceId,
    movableSpaces,
    submitMoveSpace,
    showRenamePage,
    renamePageTitle,
    submitRenamePage,
    showSpaceQuota,
    quotaSpaceName,
    quotaInfo,
    quotaLoading,
    quotaSaving,
    quotaMaxPages,
    quotaMaxBytesMb,
    submitSpaceQuota,
    clearSpaceQuotaLimits,
    formatQuotaBytes,
    showPublish,
    publishTargetSpaceId,
    publishVisibility,
    sharedSpaces,
    submitPublish,
  };
}
