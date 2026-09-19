<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { usePageTypeChoice } from '@/composables/wiki/usePageTypeChoice';
import { PAGE_TYPE_OPTIONS } from '@/types/page-type';
import type { CollabMode, PageType } from '@/stores/wiki';
const choice = usePageTypeChoice();
const mode = ref<CollabMode>('normal');
const menu = ref<HTMLElement | null>(null);
const options = computed(() => PAGE_TYPE_OPTIONS.filter(option => mode.value === 'normal'
  ? ['doc', 'md', 'table', 'slides', 'diagram', 'resume'].includes(option.type)
  : ['doc', 'table', 'slides', 'diagram'].includes(option.type)));
let previousFocus: HTMLElement | null = null;
function pick(type: PageType) { choice.finish({ type, collabMode: choice.personal.value ? 'normal' : mode.value }); }
function close() { choice.finish(null); }
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); close(); return; }
  if (event.key === 'ArrowLeft' && !choice.personal.value) { menu.value?.querySelector<HTMLButtonElement>('[data-create-group]')?.focus(); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...(menu.value?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
watch(choice.visible, async (open) => {
  if (open) {
    previousFocus = document.activeElement as HTMLElement;
    mode.value = 'normal';
    await nextTick();
    menu.value?.querySelector<HTMLButtonElement>('button')?.focus();
  } else { previousFocus?.focus(); }
});
onBeforeUnmount(close);
</script>

<template>
  <Teleport to="body">
    <div v-if="choice.visible.value" class="create-menu-backdrop" @pointerdown.self="close">
      <div ref="menu" class="create-menu" :class="{ 'create-menu--personal': choice.personal.value }" :style="{ top: `${choice.position.value.top}px`, left: `${choice.position.value.left}px` }" role="menu" aria-label="新建文档" @keydown="keydown">
        <div v-if="!choice.personal.value" class="create-menu__groups">
          <button data-create-group type="button" role="menuitem" aria-haspopup="menu" :aria-expanded="mode === 'normal'" :class="{ active: mode === 'normal' }" @mouseenter="mode = 'normal'" @click="mode = 'normal'" @keydown.right.prevent="menu?.querySelector<HTMLButtonElement>('[data-create-type]')?.focus()">普通文档 <span aria-hidden="true">›</span></button>
          <button data-create-group type="button" role="menuitem" aria-haspopup="menu" :aria-expanded="mode === 'collab'" :class="{ active: mode === 'collab' }" @mouseenter="mode = 'collab'" @click="mode = 'collab'" @keydown.right.prevent="menu?.querySelector<HTMLButtonElement>('[data-create-type]')?.focus()">在线共同编辑 <span aria-hidden="true">›</span></button>
        </div>
        <div class="create-menu__types" role="menu" :aria-label="mode === 'normal' ? '普通文档类型' : '在线文档类型'">
          <p>{{ choice.personal.value ? '新建个人文档' : mode === 'normal' ? '普通文档' : '在线共同编辑' }}</p>
          <button v-for="option in options" :key="option.type" data-create-type type="button" role="menuitem" @click="pick(option.type)"><span class="create-menu__icon" aria-hidden="true">{{ option.icon }}</span>{{ option.label }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 与侧栏右键菜单（.tree-ctx）保持同一套视觉语言：细边、浅阴影、无彩色装饰 */
.create-menu-backdrop { position: fixed; inset: 0; z-index: 1100; }
.create-menu {
  position: absolute;
  display: flex;
  width: 360px;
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
.create-menu--personal { width: 200px; }
.create-menu__groups {
  width: 148px;
  flex: 0 0 148px;
  padding-right: 0.3125rem;
  border-right: 1px solid var(--iwiki-border-subtle);
}
.create-menu__types { flex: 1; min-width: 0; padding-left: 0.3125rem; }
.create-menu__types p {
  margin: 0.3rem 0.5rem 0.35rem;
  color: var(--iwiki-muted-fg);
  font-size: 0.6875rem;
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
.create-menu__groups button.active { background: var(--iwiki-muted); }
.create-menu__groups button > span:last-child { margin-left: auto; color: var(--iwiki-muted-fg); }
.create-menu__icon {
  width: 1rem;
  flex: 0 0 1rem;
  text-align: center;
  color: var(--iwiki-muted-fg);
  font-size: 0.75rem;
}
@media (max-width: 480px) {
  .create-menu { width: 300px; }
  .create-menu__groups { width: 124px; flex-basis: 124px; }
}
</style>
