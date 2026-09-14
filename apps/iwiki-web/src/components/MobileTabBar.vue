<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

/**
 * 移动端一级导航（对标飞书文档的底部标签栏）。
 * 桌面端的 AppRail 在 ≤900px 被隐藏，若不提供替代入口，手机上就无法在
 * 知识库 / 我的文档 / 用户组 / 个人设置 之间切换——只能看到当前空间的目录树。
 */
const route = useRoute();
const router = useRouter();

interface TabItem {
  key: string;
  label: string;
  to: string;
  path: string;
}

const DOC_ROUTES = ['spaces', 'space', 'space-catalog', 'page', 'page-edit', 'page-conflict'];

const items = computed<TabItem[]>(() => [
  {
    key: 'spaces',
    label: '知识库',
    to: 'spaces',
    path: 'M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1V9.5z',
  },
  {
    key: 'my-documents',
    label: '我的文档',
    to: 'my-documents',
    path: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
  },
  {
    key: 'teams',
    label: '用户组',
    to: 'teams',
    path: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  },
  {
    key: 'profile',
    label: '我的',
    to: 'profile',
    path: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  },
]);

function isActive(item: TabItem) {
  if (item.key === 'spaces') return DOC_ROUTES.includes(String(route.name));
  return route.name === item.to;
}

function go(item: TabItem) {
  if (isActive(item)) return;
  router.push({ name: item.to });
}
</script>

<template>
  <nav class="mobile-tabbar" aria-label="主导航">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="mobile-tabbar__item"
      :class="{ 'mobile-tabbar__item--active': isActive(item) }"
      :aria-label="item.label"
      :aria-current="isActive(item) ? 'page' : undefined"
      @click="go(item)"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path :d="item.path" />
      </svg>
      <span class="mobile-tabbar__label">{{ item.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.mobile-tabbar {
  display: none;
}

@media (max-width: 900px) {
  .mobile-tabbar {
    display: flex;
    align-items: stretch;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 42;
    background: var(--iwiki-card);
    border-top: 1px solid var(--iwiki-border-subtle);
    /* 触底留白：iOS 上让标签栏位于 Home 指示条之上 */
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  .mobile-tabbar__item {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.125rem;
    height: 3rem;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--iwiki-muted-fg);
    font-family: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: color var(--iwiki-duration) var(--iwiki-ease);
  }
  .mobile-tabbar__item--active {
    color: var(--iwiki-primary);
  }
  .mobile-tabbar__label {
    font-size: 0.625rem;
    line-height: 1.2;
    letter-spacing: 0.01em;
  }
}
</style>
