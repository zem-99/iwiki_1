import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWikiStore, type PageVisibility, type EditorMode } from '@/stores/wiki';
import { api } from '@/services/api';
import { MARKDOWN_TEMPLATES } from '@/constants/markdown-templates';
import { formatDraftTime } from '@/utils/format';
import { saveConflictSession } from '@/utils/conflict-session';
import {
  loadLocalDraft,
  saveLocalDraft,
  removeLocalDraft,
  formatLocalDraftTime,
} from '@/services/local-draft';
import { useYjsCollab } from './useYjsCollab';

const VISIBILITY_OPTIONS: PageVisibility[] = ['public', 'private', 'restricted'];

export function usePageEditor() {
  const route = useRoute();
  const router = useRouter();
  const wiki = useWikiStore();

  const pageId = computed(() => route.params.pageId as string);
  const spaceId = computed(() => route.params.spaceId as string);
  const page = computed(() => wiki.getPage(pageId.value));
  const space = computed(() => wiki.getSpace(spaceId.value));
  const canEdit = computed(() => (page.value ? wiki.canEditPage(page.value) : false));
  const isNew = computed(() => route.query.new === '1');

  const title = ref('');
  const content = ref('');
  const editorMode = ref<EditorMode>('rich');
  const visibility = ref<PageVisibility>('public');
  const editorMembers = ref<{ id: string; name: string }[]>([]);
  const viewerMembers = ref<{ id: string; name: string }[]>([]);
  /** 文档级用户组授权（组成员动态生效，不是成员快照） */
  const pageTeams = ref<{ teamId: string; name: string; role: 'viewer' | 'editor' }[]>([]);
  const creatorId = computed(() => page.value?.editorId ?? '');
  const draftSavedAt = ref<string | null>(null);
  const published = ref(false);
  const hasDraft = ref(false);
  /** 本地草稿（localStorage 自动保存）：与云草稿分开计数/展示 */
  const hasLocalDraft = ref(false);
  const localDraftSavedAt = ref<string | null>(null);
  const activeTemplateId = ref<string | null>(null);
  const baseRevNo = ref(0);

  let draftTimer: ReturnType<typeof setTimeout> | null = null;
  let editorReady = false;
  /** 正文/元数据加载完成后才为 true —— 编辑区据此延迟挂载，避免先以默认模式渲染再切换造成正文丢失 */
  const ready = ref(false);

  /** 实时协同编辑（Yjs）：正文与协作文档双向实时同步；不可编辑或普通文档（normal）时不启用 */
  const collab = useYjsCollab({
    pageId,
    content,
    enabled: computed(
      () => canEdit.value && Boolean(pageId.value) && page.value?.collabMode !== 'normal'
    ),
    user: () => ({ id: wiki.currentUser.id, name: wiki.currentUser.name }),
  });

  function nameForUser(id: string): string {
    const fromEditors = page.value?.editors?.find((u) => u.id === id)?.name;
    return fromEditors ?? id;
  }

  function toMembers(ids: string[]): { id: string; name: string }[] {
    return [...new Set(ids.filter(Boolean))].map((id) => ({ id, name: nameForUser(id) }));
  }

  function parseAllowedIds() {
    return viewerMembers.value.map((u) => u.id);
  }

  /** 提交给后端的用户组授权（不含展示用的 name 字段） */
  function parseAllowedTeams() {
    return pageTeams.value.map((t) => ({ teamId: t.teamId, role: t.role }));
  }

  /** 用草稿里的组授权覆盖当前状态（草稿优先于服务端最新值） */
  function applyDraftTeams(teams: { teamId: string; role: 'viewer' | 'editor' }[]) {
    pageTeams.value = teams.map((t) => ({
      teamId: t.teamId,
      name: teamNameCache.value.get(t.teamId) ?? t.teamId,
      role: t.role,
    }));
    void refreshTeamNames();
  }

  /** 用户组 id → 名称。管理员能拿到全部；普通用户只能拿到自己所在的组，取不到时回退显示 id */
  const teamNameCache = ref(new Map<string, string>());
  async function refreshTeamNames() {
    const need = pageTeams.value.filter((t) => !teamNameCache.value.has(t.teamId));
    if (!need.length) return;
    try {
      const { teams } = await api.listTeams();
      const next = new Map(teamNameCache.value);
      for (const t of teams) next.set(t.id, t.name);
      teamNameCache.value = next;
      pageTeams.value = pageTeams.value.map((t) => ({
        ...t,
        name: t.name || next.get(t.teamId) || t.teamId,
      }));
    } catch {
      /* 名称拿不到不影响授权本身，保留 id 展示 */
    }
  }

  function editorMemberIds() {
    return editorMembers.value.map((u) => u.id).filter((id) => id !== creatorId.value);
  }

  const savingMembers = ref(false);

  /** 打开权限弹窗前刷新一次成员：避免本地快照过旧，保存时误删刚被加入的协同者 */
  async function refreshMembers() {
    if (!pageId.value) return;
    try {
      const p = await wiki.loadPageContent(pageId.value, { force: true });
      if (p) editorMembers.value = toMembers([p.editorId, ...(p.editorUserIds ?? [])]);
    } catch {
      /* 刷新失败沿用当前列表 */
    }
  }

  /** 保存成员管理（覆盖式，允许移除）：创建者与操作者由后端始终保留 */
  async function saveMembers() {
    if (!pageId.value) return;
    savingMembers.value = true;
    try {
      const updated = await wiki.setPageMembers(pageId.value, editorMemberIds());
      if (updated) {
        editorMembers.value = toMembers([updated.editorId, ...(updated.editorUserIds ?? [])]);
      }
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '保存成员失败');
    } finally {
      savingMembers.value = false;
    }
  }

  /**
   * 编辑模式在创建时二选一，此后锁定不可再切换。
   * 富文本（doc）与 Markdown 的渲染并不兼容，二者不能混用；这里只认创建时写入的 editorMode。
   */
  function resolveEditorMode(p: { editorMode?: EditorMode }): EditorMode {
    if (p.editorMode === 'markdown' || p.editorMode === 'rich') return p.editorMode;
    return 'rich';
  }

  async function loadEditor() {
    editorReady = false;
    ready.value = false;
    if (!pageId.value) return;
    if (!wiki.getPage(pageId.value)) {
      await wiki.ensurePage(pageId.value);
    }
    const p = wiki.getPage(pageId.value);
    if (!p) return;

    try {
      const info = await wiki.loadWikiEditInfo(pageId.value);
      baseRevNo.value = info.baseRevNo;
      title.value = info.title || p.title;
      content.value = info.content;
      visibility.value = p.visibility;
    } catch {
      title.value = p.title;
      content.value = p.content;
      visibility.value = p.visibility;
      baseRevNo.value = 0;
    }
    editorMode.value = resolveEditorMode({ editorMode: p.editorMode });
    viewerMembers.value = toMembers(p.allowedUserIds.filter((id) => id !== p.editorId));
    editorMembers.value = toMembers([p.editorId, ...(p.editorUserIds ?? [])]);
    pageTeams.value = (p.allowedTeams ?? []).map((t) => ({
      teamId: t.teamId,
      name: t.teamId,
      role: t.role,
    }));
    void refreshTeamNames();

    // 1) 云草稿（服务端「暂存」）：显式暂存过才存在
    // 草稿接口失败（如 token 失效 / 权限不足）不能中断正文加载，否则编辑页会一直卡在「正在载入正文」
    let draft: Awaited<ReturnType<typeof wiki.loadDraft>> = null;
    try {
      draft = await wiki.loadDraft(pageId.value);
    } catch {
      draft = null;
    }
    // 草稿可能来自历史脏数据（例如组件误挂载时写入的空草稿）：正文为空时直接忽略，
    // 否则会把已经加载好的正式正文清空，表现为「重新进编辑页内容消失」。
    if (draft && (draft.content ?? '').trim()) {
      title.value = draft.title;
      content.value = draft.content;
      visibility.value = draft.visibility;
      viewerMembers.value = toMembers(draft.allowedUserIds.filter((id) => id !== p.editorId));
      if (draft.allowedTeams?.length) applyDraftTeams(draft.allowedTeams);
      hasDraft.value = true;
      draftSavedAt.value = draft.updatedAt;
    } else {
      hasDraft.value = false;
      draftSavedAt.value = null;
    }

    // 2) 本地草稿（浏览器自动保存）：比云草稿更新时才覆盖（它是最近一次的输入状态）
    const local = loadLocalDraft(pageId.value, wiki.currentUser.id);
    if (local && (local.content ?? '').trim()) {
      const localNewer = !draft || (local.savedAt ?? '') > (draft.updatedAt ?? '');
      if (localNewer) {
        title.value = local.title;
        content.value = local.content;
        visibility.value = (local.visibility as PageVisibility) || visibility.value;
        viewerMembers.value = toMembers(local.allowedUserIds.filter((id) => id !== p.editorId));
        if (local.allowedTeams?.length) applyDraftTeams(local.allowedTeams);
        hasLocalDraft.value = true;
        localDraftSavedAt.value = local.savedAt;
      }
    } else {
      hasLocalDraft.value = false;
      localDraftSavedAt.value = null;
    }

    try {
      const pending = await wiki.getWikiConflictDraft(pageId.value);
      if (pending) {
        saveConflictSession({
          pageId: pageId.value,
          spaceId: spaceId.value,
          baseRevNo: pending.baseRevNo,
          mergedDraft: pending.mergedDraft,
          title: title.value,
          visibility: visibility.value,
          allowedUserIds: parseAllowedIds(),
          allowedTeams: parseAllowedTeams(),
        });
        await router.push({
          name: 'page-conflict',
          params: { spaceId: spaceId.value, pageId: pageId.value },
        });
        return;
      }
    } catch {
      // 冲突草稿加载失败不阻塞编辑器
    }

    published.value = false;
    activeTemplateId.value = null;
    editorReady = true;
    ready.value = true;
    // 正文就绪后启动实时协同（不可编辑或非编辑页会被 enabled 拦截）
    collab.start();
  }

  function applyTemplate(templateId: string) {
    const tpl = MARKDOWN_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    if (content.value.trim() && !window.confirm('将替换当前正文，是否继续？')) return;
    content.value = tpl.content;
    activeTemplateId.value = tpl.id;
  }

  async function collabSave(): Promise<'ok' | 'conflict'> {
    // 双重保险：正文为空且页面本来有正文时拒绝提交，避免误清空
    if (!content.value.trim() && (page.value?.content ?? '').trim()) return 'ok';
    const result = await wiki.saveWikiPageCollab(
      pageId.value,
      baseRevNo.value,
      content.value,
      {
        title: title.value,
        visibility: visibility.value,
        allowedUserIds: parseAllowedIds(),
        allowedTeams: parseAllowedTeams(),
        editorUserIds: editorMemberIds(),
        editorMode: editorMode.value,
      }
    );

    if (result.conflict) {
      saveConflictSession({
        pageId: pageId.value,
        spaceId: spaceId.value,
        baseRevNo: baseRevNo.value,
        mergedDraft: result.mergedDraft,
        title: title.value,
        visibility: visibility.value,
        allowedUserIds: parseAllowedIds(),
        allowedTeams: parseAllowedTeams(),
      });
      await router.push({
        name: 'page-conflict',
        params: { spaceId: spaceId.value, pageId: pageId.value },
      });
      return 'conflict';
    }

    baseRevNo.value = result.newRevNo;
    hasDraft.value = false;
    draftSavedAt.value = new Date().toISOString();
    // 正式保存成功：本地/云草稿使命完成，清掉避免下次打开误恢复旧内容
    removeLocalDraft(pageId.value, wiki.currentUser.id);
    hasLocalDraft.value = false;
    localDraftSavedAt.value = null;
    // 清除待触发的自动暂存：防止发布后防抖仍在跳转前把本地草稿写回
    if (draftTimer) {
      clearTimeout(draftTimer);
      draftTimer = null;
    }
    // 云草稿清理兜底：后端发布时已 DELETE，此处覆盖「暂存 PUT 在途」与删除并发的窗口（幂等）
    void wiki.deleteDraft(pageId.value).catch(() => {});
    return 'ok';
  }

  /** 自动保存：只写本地（localStorage），零请求。点「暂存」才进服务端云草稿 */
  async function persistDraft() {
    // 正文为空时不落草稿：空草稿没有任何恢复价值，却会在下次打开时覆盖正式正文。
    if (!content.value.trim()) return { updatedAt: localDraftSavedAt.value ?? new Date().toISOString() };
    const entry = saveLocalDraft(pageId.value, wiki.currentUser.id, {
      title: title.value,
      content: content.value,
      visibility: visibility.value,
      allowedUserIds: parseAllowedIds(),
      allowedTeams: parseAllowedTeams(),
    });
    localDraftSavedAt.value = entry.savedAt;
    hasLocalDraft.value = true;
    return { updatedAt: entry.savedAt };
  }

  /** 暂存：仅保存本地草稿，不提交正文/不改版本号（发布才提交正文） */
  async function saveDraftNow() {
    try {
      await persistDraft();
    } catch {
      /* ignore */
    }
  }

  function scheduleDraftSave() {
    if (!editorReady) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(async () => {
      try {
        await persistDraft();
      } catch {
        /* ignore autosave errors */
      }
    }, 800);
  }

  /** 发布：保存正式版并跳转到阅读页（发布并查看） */
  async function publish() {
    // 正文尚未加载完成时不允许发布，否则会把空正文写入正式版
    if (!ready.value) return;
    if (!content.value.trim() && (page.value?.content ?? '').trim()) return;
    const status = await collabSave();
    if (status === 'conflict') return;

    published.value = true;
    // 发布成功：本地草稿清掉，阅读页不再提示恢复
    removeLocalDraft(pageId.value, wiki.currentUser.id);
    hasLocalDraft.value = false;
    localDraftSavedAt.value = null;
    if (!route.name?.toString().includes('conflict')) {
      await router.push({ name: 'page', params: { spaceId: spaceId.value, pageId: pageId.value } });
    }
  }

  function goBack() {
    router.back();
  }

  function goToReader() {
    router.push({ name: 'page', params: { spaceId: spaceId.value, pageId: pageId.value } });
  }

  // 权限变更（如审批通过）后 page.editorUserIds 变化时，同步「可编辑成员」列表，无需刷新页面
  watch(
    () => page.value?.editorUserIds,
    (ids) => {
      const p = page.value;
      if (!p || !ids) return;
      editorMembers.value = toMembers([p.editorId, ...ids]);
    }
  );

  watch(pageId, loadEditor, { immediate: true });
watch(
  [title, content, visibility, viewerMembers, editorMembers, pageTeams],
  scheduleDraftSave,
  {
    deep: true,
  }
);

  onBeforeUnmount(() => {
    if (draftTimer) clearTimeout(draftTimer);
  });

  return {
    wiki,
    page,
    space,
    spaceId,
    pageId,
    canEdit,
    isNew,
    ready,
    title,
    content,
    editorMode,
    visibility,
    editorMembers,
    viewerMembers,
    pageTeams,
    savingMembers,
    saveMembers,
    refreshMembers,
    creatorId,
    draftSavedAt,
    published,
    hasDraft,
    hasLocalDraft,
    localDraftSavedAt,
    formatLocalDraftTime,
    baseRevNo,
    activeTemplateId,
    markdownTemplates: MARKDOWN_TEMPLATES,
    visibilityOptions: VISIBILITY_OPTIONS,
    formatDraftTime,
    applyTemplate,
    saveDraftNow,
    publish,
    goBack,
    goToReader,
    collabConnected: collab.connected,
    collabSynced: collab.synced,
    collabPeers: collab.peers,
    collabTick: collab.awarenessTick,
    setLocalCursor: collab.setLocalCursor,
    clearLocalCursor: collab.clearLocalCursor,
  };
}
