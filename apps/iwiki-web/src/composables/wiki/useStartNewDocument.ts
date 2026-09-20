import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import { usePageTypeChoice, type PageCreateAction } from '@/composables/wiki/usePageTypeChoice';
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

  /**
   * 打开「新建文档」菜单。
   * options.actions 是菜单里除文档类型之外的操作（新建子空间 / 新建知识库），
   * 用户选了这类操作时本函数直接把它返回，具体动作交给调用方（侧栏）。
   */
  async function startNewDocument(
    spaceId?: string,
    parentId: string | null = null,
    editorMode: 'rich' | 'markdown' | 'block' = 'rich',
    options: { anchor?: HTMLElement | null; actions?: PageCreateAction[] } = {}
  ): Promise<string | null> {
    if (starting.value) return null;
    const resolved = spaceId ?? resolveSpaceId();
    if (!resolved) return null;

    starting.value = true;
    try {
      // 每次都让用户选类型：不能再让「上次遗留的本地草稿」静默决定类型，
      // 否则选了富文档却被带进上次的表格草稿，且菜单不再出现。
      const selected = await typeChoice.choose(
        Boolean(wiki.getSpace(resolved)?.isPersonal),
        options.anchor,
        options.actions ?? []
      );
      if (!selected) return null;
      if ('action' in selected) return selected.action;

      // 新建必须是空白文档：不再用上一篇未发布草稿的内容「续写」，
      // 否则用户会以为系统给新文档塞了模板。草稿有内容时先确认，避免静默丢弃。
      const existing = loadLocalDraft(NEW_DRAFT_PAGE_ID, wiki.currentUser.id);
      const existingHasContent = Boolean((existing?.content ?? '').trim()) ||
        Object.keys(existing?.pageConfig ?? {}).length > 0;
      if (existing && existingHasContent) {
        const label = PAGE_TYPE_OPTIONS.find((option) => option.type === ((existing.pageType ?? 'doc') as PageType))?.label ?? '文档';
        const ok = window.confirm(`你还有一篇未写完的${label}草稿。继续新建会放弃它，确定吗？`);
        if (!ok) return null;
      }
      removeLocalDraft(NEW_DRAFT_PAGE_ID, wiki.currentUser.id);

      const mode = selected.type === 'md' ? 'markdown' : 'block';
      await openNewDraftEditor(resolved, parentId, mode, selected.collabMode, selected.type);
      return null;
    } finally {
      starting.value = false;
    }
  }

  return { startNewDocument, starting, NEW_DRAFT_PAGE_ID };
}
