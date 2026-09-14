<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import { IWIKI_LOGO_URL } from '@/config/brand';

const route = useRoute();
const router = useRouter();
const wiki = useWikiStore();

interface RailItem {
  key: string;
  label: string;
  to: string;
  path: string;
}

/** 一级导航：只放「去哪」，搜索/通知/账号都收敛到顶栏，避免重复入口 */
const items = computed<RailItem[]>(() => [
  { key: 'spaces', label: '知识库', to: 'spaces', path: 'M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1V9.5z' },
  { key: 'my-documents', label: '我的文档', to: 'my-documents', path: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6' },
  { key: 'teams', label: '用户组', to: 'teams', path: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' },
]);

/** 文档相关路由都算「知识库」的激活态 */
const DOC_ROUTES = ['spaces', 'space', 'space-catalog', 'page', 'page-edit', 'page-conflict'];

const isActive = (item: RailItem) => {
  if (item.key === 'spaces') return DOC_ROUTES.includes(String(route.name));
  return route.name === item.to;
};

function go(item: RailItem) {
  router.push({ name: item.to });
}

const isAdmin = computed(() => wiki.isPlatformAdmin);
</script>

<template>
  <nav class="app-rail" aria-label="主导航">
    <RouterLink to="/spaces" class="app-rail__brand" aria-label="iWiki 首页">
      <img :src="IWIKI_LOGO_URL" alt="iWiki" class="app-rail__logo" />
    </RouterLink>

    <div class="app-rail__group">
      <button
        v-for="item in items"
        :key="item.key"
        type="button"
        class="app-rail__item"
        :class="{ 'app-rail__item--active': isActive(item) }"
        :aria-label="item.label"
        :aria-current="isActive(item) ? 'page' : undefined"
        @click="go(item)"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <path :d="item.path" />
        </svg>
        <span class="app-rail__tip">{{ item.label }}</span>
      </button>

      <span class="app-rail__divider" aria-hidden="true" />

      <button
        v-if="isAdmin"
        type="button"
        class="app-rail__item"
        :class="{ 'app-rail__item--active': route.name === 'admin' }"
        aria-label="平台设置"
        @click="router.push({ name: 'admin' })"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
        <span class="app-rail__tip">平台设置</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.app-rail {
  width: var(--iwiki-rail-w);
  flex-shrink: 0;
  height: 100vh;
  max-height: 100vh;
  position: sticky;
  top: 0;
  align-self: flex-start;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.25rem;
  padding: 0.75rem 0 0.625rem;
  background: var(--iwiki-card);
  border-right: 1px solid var(--iwiki-border-subtle);
  z-index: 41;
}

.app-rail__brand {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: var(--iwiki-radius);
  margin-bottom: 0.5rem;
  flex-shrink: 0;
  transition: background var(--iwiki-duration) var(--iwiki-ease);
}
.app-rail__brand:hover { background: var(--iwiki-muted); }
.app-rail__logo { width: 1.5rem; height: 1.5rem; object-fit: contain; }

.app-rail__group {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.125rem;
  width: 100%;
}

.app-rail__divider {
  width: 1.5rem;
  height: 1px;
  margin: 0.375rem 0;
  background: var(--iwiki-border-subtle);
}

.app-rail__item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  padding: 0;
  border: none;
  background: transparent;
  border-radius: var(--iwiki-radius);
  color: var(--iwiki-fg-secondary);
  cursor: pointer;
  transition: background var(--iwiki-duration) var(--iwiki-ease),
              color var(--iwiki-duration) var(--iwiki-ease);
}

.app-rail__item:hover {
  background: var(--iwiki-muted);
  color: var(--iwiki-fg);
}

.app-rail__item--active {
  background: var(--iwiki-primary-soft);
  color: var(--iwiki-primary);
}
.app-rail__item--active:hover {
  background: var(--iwiki-primary-soft-hover);
  color: var(--iwiki-primary);
}

/* 悬停浮出的名称提示 */
.app-rail__tip {
  position: absolute;
  left: calc(100% + 0.5rem);
  top: 50%;
  transform: translateY(-50%) scale(0.96);
  transform-origin: left center;
  padding: 0.25rem 0.5rem;
  background: rgba(31, 35, 41, 0.9);
  color: #fff;
  font-size: 0.75rem;
  line-height: 1.4;
  border-radius: var(--iwiki-radius-sm);
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--iwiki-duration) var(--iwiki-ease),
              transform var(--iwiki-duration) var(--iwiki-ease);
  z-index: 60;
}

.app-rail__item:hover .app-rail__tip {
  opacity: 1;
  transform: translateY(-50%) scale(1);
}

@media (max-width: 900px) {
  .app-rail { display: none; }
}
</style>
