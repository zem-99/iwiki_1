<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useWikiUiStore } from '@/stores/wiki-ui';
import AppRail from '@/components/AppRail.vue';
import MobileTabBar from '@/components/MobileTabBar.vue';
import WikiHeader from '@/components/WikiHeader.vue';
import WikiTreeSidebar from '@/components/WikiTreeSidebar.vue';
import WikiInlineSearch from '@/components/WikiInlineSearch.vue';
import AiChatPanel from '@/components/AiChatPanel.vue';
import OnboardingGuide from '@/components/OnboardingGuide.vue';
import PageCreateMenu from '@/components/PageCreateMenu.vue';
import { useOnboardingStore } from '@/stores/onboarding';

const route = useRoute();
const ui = useWikiUiStore();
const onboarding = useOnboardingStore();
const showOnboardingAi = computed(
  () => onboarding.open && onboarding.step === 4 && !ui.aiFloating
);

watch(
  () => [route.name, route.params.pageId, route.params.spaceId] as const,
  ([name, pageId, spaceId]) => {
    ui.syncRoute(name, pageId as string | undefined, spaceId as string | undefined);
    ui.closeSidebarMobile();
    void onboarding.load().then(() => onboarding.maybeAutoStart(String(name ?? '')));
  },
  { immediate: true }
);

/** 文档场景才带上下文侧栏；设置类页面用整幅画布 */
const showSidebar = computed(() =>
  ['spaces', 'my-documents', 'team-templates', 'page', 'page-edit', 'space', 'space-catalog'].includes(
    String(route.name)
  )
);

const isDocPage = computed(() => route.name === 'page' || route.name === 'page-edit');

/**
 * 移动端底部标签栏：只在「浏览型」页面出现。
 * 阅读/编辑文档时让位给正文（沉浸阅读，对齐飞书文档手机版），
 * 此时靠顶栏的返回键回到上一级。
 */
const showMobileTabBar = computed(
  () =>
    !ui.searchOpen &&
    !['page', 'page-edit', 'page-conflict'].includes(String(route.name))
);
</script>

<template>
  <div class="iwiki-app" :class="{ 'iwiki-app--tabbar': showMobileTabBar }">
    <div class="iwiki-shell">
      <AppRail />
      <WikiTreeSidebar v-if="showSidebar" />
      <div
        v-if="showSidebar && ui.sidebarMobileOpen"
        class="iwiki-sidebar-backdrop"
        aria-hidden="true"
        @click="ui.closeSidebarMobile()"
      />
      <div class="iwiki-column">
        <WikiHeader :show-sidebar-toggle="showSidebar" />
        <main
          class="iwiki-main"
          :class="{
            'iwiki-main--doc': isDocPage,
            'iwiki-main--with-sidebar': showSidebar,
            'iwiki-main--search': ui.searchOpen,
            'iwiki-main--tabbar': showMobileTabBar,
          }"
        >
          <WikiInlineSearch v-if="ui.searchOpen" />
          <div v-else class="iwiki-main__view">
            <RouterView />
          </div>
        </main>
      </div>
    </div>

    <AiChatPanel v-if="ui.aiFloating || showOnboardingAi" placement="float" />
    <MobileTabBar v-if="showMobileTabBar" />
    <OnboardingGuide />
    <PageCreateMenu />
  </div>
</template>

<style scoped>
.iwiki-app {
  min-height: 100vh;
  background: var(--iwiki-bg);
}
.iwiki-shell {
  display: flex;
  min-height: 100vh;
}
.iwiki-column {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.iwiki-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 1.5rem 0 2.5rem;
}
.iwiki-main--with-sidebar {
  padding: 0;
  background: var(--iwiki-card);
}
.iwiki-main--doc {
  padding: 0;
}
.iwiki-main--search {
  padding: 0;
  background: var(--iwiki-card);
}
.iwiki-main__view {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.iwiki-sidebar-backdrop {
  display: none;
}
@media (max-width: 900px) {
  .iwiki-sidebar-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 45;
    background: rgba(31, 35, 41, 0.4);
  }

  /* 移动浏览器地址栏伸缩会改变 100vh，用 dvh 保证能滚到底部 */
  .iwiki-app,
  .iwiki-shell,
  .iwiki-column {
    min-height: 100dvh;
  }

  /* 给固定底部标签栏让出高度，避免最后一项被遮住（含 iOS 安全区） */
  .iwiki-main--tabbar {
    padding-bottom: calc(3rem + env(safe-area-inset-bottom, 0px));
  }
}
</style>
