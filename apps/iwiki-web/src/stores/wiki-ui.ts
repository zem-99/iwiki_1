import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export type AiContext = 'global' | 'search' | 'document' | 'space';

export const useWikiUiStore = defineStore('wikiUi', () => {
  const searchOpen = ref(false);
  const searchQuery = ref('');
  const aiExpanded = ref(false);
  const aiInlineFocused = ref(false);
  const aiModel = ref('deepseek-v4-flash');
  const aiPromptSeed = ref(0);
  const aiPromptText = ref('');
  const routeName = ref<string>('spaces');
  const routePageId = ref<string | undefined>();
  const routeSpaceId = ref<string | undefined>();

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

    // 离开浮窗场景时收起面板，避免残留
    if (prevFloating && !nextFloating) {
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
    focusAiInline,
    blurAiInline,
    suggestAiPrompt,
    openSidebarMobile,
    closeSidebarMobile,
    toggleSidebarMobile,
  };
});
