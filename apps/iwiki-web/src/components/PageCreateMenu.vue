<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { usePageTypeChoice } from '@/composables/wiki/usePageTypeChoice';
import { PAGE_TYPE_OPTIONS } from '@/types/page-type';
import type { CollabMode, PageType } from '@/stores/wiki';

const choice = usePageTypeChoice();
/** 只有「共享文档」需要再选一次类型，普通文档类型直接一级铺开 */
const sharePanelOpen = ref(false);
const menu = ref<HTMLElement | null>(null);

const NORMAL_TYPES: PageType[] = ['doc', 'md', 'diagram', 'table', 'slides', 'resume'];
const SHARED_TYPES: PageType[] = ['doc', 'table', 'slides', 'diagram'];

const normalOptions = computed(() =>
  NORMAL_TYPES.map((type) => PAGE_TYPE_OPTIONS.find((option) => option.type === type)).filter(
    (option): option is (typeof PAGE_TYPE_OPTIONS)[number] => Boolean(option)
  )
);
const sharedOptions = computed(() =>
  SHARED_TYPES.map((type) => PAGE_TYPE_OPTIONS.find((option) => option.type === type)).filter(
    (option): option is (typeof PAGE_TYPE_OPTIONS)[number] => Boolean(option)
  )
);

let previousFocus: HTMLElement | null = null;

function pick(type: PageType, collabMode: CollabMode) {
  choice.finish({ type, collabMode: choice.personal.value ? 'normal' : collabMode });
}
function close() {
  choice.finish(null);
}
function openSharePanel() {
  sharePanelOpen.value = true;
  void nextTick(() => menu.value?.querySelector<HTMLButtonElement>('[data-share-type]')?.focus());
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    // 二级面板先退回一级，再按一次才关闭整个菜单
    if (sharePanelOpen.value) sharePanelOpen.value = false;
    else close();
    return;
  }
  if (event.key === 'ArrowLeft' && sharePanelOpen.value) {
    sharePanelOpen.value = false;
    void nextTick(() => menu.value?.querySelector<HTMLButtonElement>('[data-share-entry]')?.focus());
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...(menu.value?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

watch(choice.visible, async (open) => {
  if (open) {
    previousFocus = document.activeElement as HTMLElement;
    sharePanelOpen.value = false;
    await nextTick();
    menu.value?.querySelector<HTMLButtonElement>('button')?.focus();
  } else {
    previousFocus?.focus();
  }
});
onBeforeUnmount(close);
</script>

<template>
  <Teleport to="body">
    <div v-if="choice.visible.value" class="create-menu-backdrop" @pointerdown.self="close">
      <div
        ref="menu"
        class="create-menu"
        :style="{ top: `${choice.position.value.top}px`, left: `${choice.position.value.left}px` }"
        role="menu"
        aria-label="新建文档"
        @keydown="keydown"
      >
        <template v-if="!sharePanelOpen">
          <p class="create-menu__title">{{ choice.personal.value ? '新建文档' : '新建文档' }}</p>
          <button
            v-for="option in normalOptions"
            :key="option.type"
            data-create-type
            type="button"
            role="menuitem"
            @click="pick(option.type, 'normal')"
          >
            <span class="create-menu__icon" aria-hidden="true">{{ option.icon }}</span>
            {{ option.label }}
          </button>
          <template v-if="!choice.personal.value">
            <div class="create-menu__divider" role="separator" />
            <button
              data-share-entry
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded="false"
              @click="openSharePanel"
              @mouseenter="openSharePanel"
            >
              <span class="create-menu__icon" aria-hidden="true">⇄</span>
              共享文档（多人实时协作）
              <span class="create-menu__chevron" aria-hidden="true">›</span>
            </button>
          </template>
        </template>

        <template v-else>
          <p class="create-menu__title">共享文档 · 选择类型</p>
          <button
            v-for="option in sharedOptions"
            :key="option.type"
            data-share-type
            type="button"
            role="menuitem"
            @click="pick(option.type, 'collab')"
          >
            <span class="create-menu__icon" aria-hidden="true">{{ option.icon }}</span>
            {{ option.label }}
          </button>
          <p class="create-menu__hint">多人同时在线编辑，内容实时同步</p>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 与侧栏右键菜单（.tree-ctx）保持同一套视觉语言：细边、浅阴影、无彩色装饰 */
.create-menu-backdrop { position: fixed; inset: 0; z-index: 1100; }
.create-menu {
  position: absolute;
  width: 214px;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 24px);
  overflow: auto;
  padding: 0.3125rem;
  border: 1px solid var(--iwiki-border-subtle);
  border-radius: var(--iwiki-radius);
  background: var(--iwiki-card);
  box-shadow: 0 8px 24px rgb(15 23 42 / 12%);
  color: var(--iwiki-fg);
}
.create-menu__title {
  margin: 0.3rem 0.5rem 0.35rem;
  color: var(--iwiki-muted-fg);
  font-size: 0.6875rem;
}
.create-menu__hint {
  margin: 0.35rem 0.5rem 0.2rem;
  color: var(--iwiki-muted-fg);
  font-size: 0.6875rem;
  line-height: 1.4;
}
.create-menu button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.4375rem 0.5rem;
  border: 0;
  border-radius: calc(var(--iwiki-radius) - 2px);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.create-menu button:hover,
.create-menu button:focus-visible { background: var(--iwiki-muted); outline: none; }
.create-menu__icon {
  width: 1rem;
  flex: 0 0 1rem;
  text-align: center;
  color: var(--iwiki-muted-fg);
  font-size: 0.75rem;
}
.create-menu__chevron { margin-left: auto; color: var(--iwiki-muted-fg); }
.create-menu__divider {
  height: 1px;
  margin: 0.25rem 0.375rem;
  background: var(--iwiki-border-subtle);
}
</style>
