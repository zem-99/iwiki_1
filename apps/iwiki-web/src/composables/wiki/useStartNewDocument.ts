import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import { usePageTypeChoice } from '@/composables/wiki/usePageTypeChoice';
import { loadLocalDraft } from '@/services/local-draft';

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
    pageType: 'doc' | 'md' | 'diagram' | 'table' | 'slides' | 'canvas' | 'resume' = editorMode === 'markdown' ? 'md' : 'doc'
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

    // 已有未发布的本地草稿：跳过类型选择，直接恢复编辑。
    // 这样「同一时间最多一篇未发布草稿」，用户需先发布或删除该草稿才能开始新文档。
    const existing = loadLocalDraft(NEW_DRAFT_PAGE_ID, wiki.currentUser.id);
    if (existing && (existing.content ?? '').trim()) {
      await openNewDraftEditor(
        existing.spaceId || resolved,
        existing.parentId ?? parentId,
        (existing.editorMode as 'rich' | 'markdown' | 'block') || editorMode,
        (existing.collabMode as 'collab' | 'normal') || 'collab',
        (existing.pageType as 'doc' | 'md' | 'diagram' | 'table' | 'slides' | 'canvas' | 'resume') ||
          ((existing.editorMode as 'rich' | 'markdown' | 'block') === 'markdown' ? 'md' : 'doc')
      );
      return;
    }

    starting.value = true;
    try {
      const selected = await typeChoice.choose(Boolean(wiki.getSpace(resolved)?.isPersonal));
      if (!selected) return;
      const mode = selected.type === 'md' ? 'markdown' : 'block';
      await openNewDraftEditor(resolved, parentId, mode, selected.collabMode, selected.type);
    } finally {
      starting.value = false;
    }
  }

  return { startNewDocument, starting, NEW_DRAFT_PAGE_ID };
}
