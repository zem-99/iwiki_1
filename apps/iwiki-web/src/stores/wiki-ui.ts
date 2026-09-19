import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export type AiContext = 'global' | 'search' | 'document' | 'space';

export const useWikiUiStore = defineStore('wikiUi', () => {
  const searchOpen = ref(false);
  const searchQuery = ref('');
  const aiExpanded = ref(false);
  const aiInlineFocused = ref(false);
  // 默认模型由后端 GET /models 的 default 决定（面板 refreshAiStatus 会回填）；
  // 初始留空，避免把某个写死的模型 id 当成可用值
  const aiModel = ref('');
  const aiPromptSeed = ref(0);
  const aiPromptText = ref('');
  const routeName = ref<string>('spaces');
  const routePageId = ref<string | undefined>();
  const routeSpaceId = ref<string | undefined>();
  /** 最近一次展开时间戳：syncRoute 折叠竞态护栏用 */
  let aiExpandedAt = 0;

  /** ---- Agent 模式 / 浮窗形态偏好（localStorage 持久化） ---- */
  function loadBool(key: string, fallback: boolean): boolean {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v === '1';
    } catch {
      return fallback;
    }
  }
  function saveItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* 忽略隐私模式等存储失败 */
    }
  }

  /** Agent 工具模式（后端总开关关闭时面板自动隐藏该入口） */
  const agentMode = ref(loadBool('iwiki-ai-agent-mode', false));
  function setAgentMode(v: boolean) {
    agentMode.value = v;
    saveItem('iwiki-ai-agent-mode', v ? '1' : '0');
  }

  /** 浮窗收起时右缘 24px 图钉形态 */
  const aiPinned = ref(loadBool('iwiki-ai-pinned', false));
  function setAiPinned(v: boolean) {
    aiPinned.value = v;
    saveItem('iwiki-ai-pinned', v ? '1' : '0');
  }

  /** 浮窗宽度（可拖拽调整） */
  const aiFloatWidth = ref((() => {
    try {
      const n = Number(localStorage.getItem('iwiki-ai-float-width'));
      if (Number.isFinite(n) && n >= 320 && n <= 680) return Math.round(n);
    } catch {
      /* ignore */
    }
    return 420;
  })());
  function setAiFloatWidth(px: number) {
    aiFloatWidth.value = Math.min(680, Math.max(320, Math.round(px)));
    saveItem('iwiki-ai-float-width', String(aiFloatWidth.value));
  }

  const isReadingDoc = computed(
    () => routeName.value === 'page' || routeName.value === 'page-edit'
  );

  const isSpaceBrowse = computed(() => routeName.value === 'space');

  const currentPageId = computed(() =>
    isReadingDoc.value ? routePageId.value : undefined
  );

  const currentSpaceId = computed(() => {
    if (isReadingDoc.value || isSpaceBrowse.value) return routeSpaceId.value;
    return undefined;
  });

  /** 文档页、空间目录页、搜索时使用右下角浮窗 */
  const aiFloating = computed(
    () => searchOpen.value || isReadingDoc.value || isSpaceBrowse.value
  );

  const aiContext = computed((): AiContext => {
    if (searchOpen.value) return 'search';
    if (isReadingDoc.value) return 'document';
    if (isSpaceBrowse.value) return 'space';
    return 'global';
  });

  const aiPlacement = computed(() => (aiFloating.value ? 'float' : 'inline'));

  function syncRoute(
    name: string | symbol | undefined,
    pageId?: string,
    spaceId?: string
  ) {
    const prevFloating =
      searchOpen.value ||
      routeName.value === 'page' ||
      routeName.value === 'page-edit' ||
      routeName.value === 'space';

    routeName.value = String(name ?? '');
    routePageId.value = pageId;
    routeSpaceId.value = spaceId;
    searchOpen.value = false;
    searchQuery.value = '';

    const nextFloating =
      routeName.value === 'page' ||
      routeName.value === 'page-edit' ||
      routeName.value === 'space';

    // 离开浮窗场景时收起面板，避免残留；刚展开的 400ms 内不折叠（防路由 watcher 竞态把刚打开的面板立刻收起）
    if (prevFloating && !nextFloating) {
      if (aiExpanded.value && Date.now() - aiExpandedAt < 400) return;
      aiExpanded.value = false;
    }
  }

  function openSearch() {
    searchOpen.value = true;
    aiExpanded.value = false;
  }

  /** 顶部搜索框：聚焦即打开全屏搜索面板（不打断输入） */
  function focusSearchInput() {
    searchOpen.value = true;
    aiExpanded.value = false;
  }

  function closeSearch() {
    searchOpen.value = false;
    searchQuery.value = '';
  }

  function toggleSearch() {
    if (searchOpen.value) closeSearch();
    else openSearch();
  }

  function toggleAi() {
    aiExpanded.value = !aiExpanded.value;
    if (aiExpanded.value) aiExpandedAt = Date.now();
  }

  /** 明确「打开」语义：触发按钮/外部按钮一律走这里，避免 toggle 双击反向关闭 */
  function openAi() {
    aiExpanded.value = true;
    aiExpandedAt = Date.now();
  }

  function focusAiInline() {
    aiInlineFocused.value = true;
  }

  function blurAiInline() {
    /* 发送后保持展开以显示历史 */
  }

  function suggestAiPrompt(text: string) {
    aiPromptText.value = text;
    aiPromptSeed.value += 1;
    aiInlineFocused.value = true;
  }

  const sidebarMobileOpen = ref(false);

  function openSidebarMobile() {
    sidebarMobileOpen.value = true;
  }

  function closeSidebarMobile() {
    sidebarMobileOpen.value = false;
  }

  function toggleSidebarMobile() {
    sidebarMobileOpen.value = !sidebarMobileOpen.value;
  }

  return {
    searchOpen,
    searchQuery,
    aiExpanded,
    aiInlineFocused,
    aiModel,
    aiPromptSeed,
    aiPromptText,
    agentMode,
    setAgentMode,
    aiPinned,
    setAiPinned,
    aiFloatWidth,
    setAiFloatWidth,
    aiFloating,
    aiContext,
    aiPlacement,
    currentPageId,
    currentSpaceId,
    isReadingDoc,
    isSpaceBrowse,
    sidebarMobileOpen,
    syncRoute,
    openSearch,
    focusSearchInput,
    closeSearch,
    toggleSearch,
    toggleAi,
    openAi,
    focusAiInline,
    blurAiInline,
    suggestAiPrompt,
    openSidebarMobile,
    closeSidebarMobile,
    toggleSidebarMobile,
  };
});
