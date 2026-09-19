import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import { usePageTypeChoice } from '@/composables/wiki/usePageTypeChoice';
import { loadLocalDraft, removeLocalDraft } from '@/services/local-draft';
import { PAGE_TYPE_OPTIONS } from '@/types/page-type';
import type { PageType } from '@/stores/wiki';

/**
 * 「新建未发布草稿」在 localStorage / 路由中使用的固定占位 pageId。
 * 真实 pageId 形如 page-xxxx，不会与之冲突。
 */
export const NEW_DRAFT_PAGE_ID = 'new';

export function useStartNewDocument() {
  const route = useRoute();
  const router = useRouter();
  const wiki = useWikiStore();
  const typeChoice = usePageTypeChoice();
  const starting = ref(false);

  function resolveSpaceId(): string | null {
    const fromRoute = route.params.spaceId as string | undefined;
    if (fromRoute) {
      const space = wiki.getSpace(fromRoute);
      if (space && wiki.canCreatePageInSpace(space)) return fromRoute;
    }
    const personal = wiki.getPersonalSpace();
    if (personal) return personal.id;
    return wiki.spaces.find((s) => wiki.canCreatePageInSpace(s))?.id ?? null;
  }

  /** 跳转到「新建草稿」编辑页：此时不创建数据库页面，仅携带创建上下文 */
  async function openNewDraftEditor(
    spaceId: string,
    parentId: string | null,
    editorMode: 'rich' | 'markdown' | 'block',
    collabMode: 'collab' | 'normal',
    pageType: PageType = editorMode === 'markdown' ? 'md' : 'doc'
  ) {
    // 灰度策略：所有新建富文本文档统一使用 block 编辑器并随文档持久化 editorMode；
    // 存量文档保持原 editorMode，仍走旧编辑器 fallback。
    const resolvedMode: 'rich' | 'markdown' | 'block' = editorMode === 'rich' ? 'block' : editorMode;
    await router.push({
      name: 'page-edit',
      params: { spaceId, pageId: NEW_DRAFT_PAGE_ID },
      query: {
        new: '1',
        mode: resolvedMode,
        collab: wiki.getSpace(spaceId)?.isPersonal ? 'normal' : collabMode,
        ...(parentId ? { parent: parentId } : {}),
        type: pageType,
      },
    });
  }

  async function startNewDocument(
    spaceId?: string,
    parentId: string | null = null,
    editorMode: 'rich' | 'markdown' | 'block' = 'rich'
  ) {
    if (starting.value) return;
    const resolved = spaceId ?? resolveSpaceId();
    if (!resolved) return;

    starting.value = true;
    try {
      // 每次都让用户选类型：不能再让「上次遗留的本地草稿」静默决定类型，
      // 否则选了富文档却被带进上次的表格草稿，且菜单不再出现。
      const selected = await typeChoice.choose(Boolean(wiki.getSpace(resolved)?.isPersonal));
      if (!selected) return;

      const existing = loadLocalDraft(NEW_DRAFT_PAGE_ID, wiki.currentUser.id);
      const existingType = (existing?.pageType ?? 'doc') as PageType;
      const existingHasContent = Boolean((existing?.content ?? '').trim()) ||
        Object.keys(existing?.pageConfig ?? {}).length > 0;

      // 同一类型的未发布草稿直接续写（仍然是「同一时间最多一篇未发布草稿」）
      if (existing && existingHasContent && existingType === selected.type) {
        await openNewDraftEditor(
          existing.spaceId || resolved,
          existing.parentId ?? parentId,
          (existing.editorMode as 'rich' | 'markdown' | 'block') || editorMode,
          existing.collabMode === 'collab' ? 'collab' : selected.collabMode,
          existingType
        );
        return;
      }

      // 类型不同：草稿里有内容时先确认，避免静默丢弃；确认后按新类型重开
      if (existing && existingHasContent && existingType !== selected.type) {
        const label = PAGE_TYPE_OPTIONS.find((option) => option.type === existingType)?.label ?? '文档';
        const ok = window.confirm(
          `你还有一篇未发布的${label}草稿。继续新建会放弃该草稿，确定放弃并新建吗？`
        );
        if (!ok) return;
      }
      removeLocalDraft(NEW_DRAFT_PAGE_ID, wiki.currentUser.id);

      const mode = selected.type === 'md' ? 'markdown' : 'block';
      await openNewDraftEditor(resolved, parentId, mode, selected.collabMode, selected.type);
    } finally {
      starting.value = false;
    }
  }

  return { startNewDocument, starting, NEW_DRAFT_PAGE_ID };
}
