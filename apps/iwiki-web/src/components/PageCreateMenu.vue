<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import PageTypeIcon from '@/components/PageTypeIcon.vue';
import UserMultiSelect, { type SelectedUser } from '@/components/UserMultiSelect.vue';
import { usePageTypeChoice } from '@/composables/wiki/usePageTypeChoice';
import { clampPopupToViewport } from '@/utils/dom-clamp';
import { PAGE_TYPE_OPTIONS } from '@/types/page-type';
import type { CollabMode, PageType, PageVisibility } from '@/stores/wiki';

const choice = usePageTypeChoice();
const menu = ref<HTMLElement | null>(null);

/**
 * 仍然是一级列表（不做二级下拉），只是按用途分段：
 * 每项给出图标、名称和一句说明，扫一眼就知道该选哪个。
 */
const GROUPS: { title: string; types: PageType[] }[] = [
  { title: '文档', types: ['doc', 'md'] },
  { title: '结构化内容', types: ['table', 'slides', 'diagram', 'resume'] },
  { title: '其他', types: ['canvas'] },
];
/** 支持多人实时协作的类型：富文本、表格、PPT、流程图 */
const SHARED_TYPES: PageType[] = ['doc', 'table', 'slides', 'diagram'];

type PageTypeOption = (typeof PAGE_TYPE_OPTIONS)[number];
const isOption = (value: PageTypeOption | undefined): value is PageTypeOption => Boolean(value);
function optionOf(type: PageType): PageTypeOption | undefined {
  return PAGE_TYPE_OPTIONS.find((option) => option.type === type);
}
const groups = computed(() =>
  GROUPS
    .map((group) => ({ title: group.title, options: group.types.map(optionOf).filter(isOption) }))
    .filter((group) => group.options.length)
);
const sharedOptions = computed(() => SHARED_TYPES.map(optionOf).filter(isOption));

/* ---- 创建时选权限（对标腾讯文档）：私密 / 所有人可查看 / 所有人可编辑 / 指定人可编辑 ---- */
const permVisibility = ref<PageVisibility>('private');
const permAllowAllEdit = ref(false);
const permEditors = ref<SelectedUser[]>([]);

/** 权限四档 → 选择器展示 */
const PERM_OPTIONS: { key: string; label: string; desc: string }[] = [
  { key: 'private', label: '私密', desc: '仅指定的人可见（默认仅自己）' },
  { key: 'public-view', label: '所有人可查看', desc: '能进入该空间的人可查看' },
  { key: 'public-edit', label: '所有人可编辑', desc: '能进入该空间的人可编辑' },
  { key: 'restricted', label: '指定人可编辑', desc: '只有指定成员可编辑，其他不可见' },
];

function currentPermKey(): string {
  if (permVisibility.value === 'public') return permAllowAllEdit.value ? 'public-edit' : 'public-view';
  if (permVisibility.value === 'restricted') return 'restricted';
  return 'private';
}
function applyPermKey(key: string) {
  if (key === 'public-edit') {
    permVisibility.value = 'public';
    permAllowAllEdit.value = true;
  } else if (key === 'public-view') {
    permVisibility.value = 'public';
    permAllowAllEdit.value = false;
  } else if (key === 'restricted') {
    permVisibility.value = 'restricted';
    permAllowAllEdit.value = false;
  } else {
    permVisibility.value = 'private';
    permAllowAllEdit.value = false;
  }
}

let previousFocus: HTMLElement | null = null;
let resizeCleanup: (() => void) | null = null;

/** 用菜单真实尺寸重新钳制位置：覆盖 usePageTypeChoice 里的初值估算 */
function clampMenuToViewport() {
  const el = menu.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width && !rect.height) return;
  const { left, top } = clampPopupToViewport(rect.left, rect.top, rect.width, rect.height);
  if (left !== rect.left || top !== rect.top) {
    choice.position.value = { left, top };
  }
}

function pick(type: PageType, collabMode: CollabMode) {
  choice.finish({
    type,
    collabMode,
    visibility: permVisibility.value,
    allowAllEdit: permAllowAllEdit.value,
    editorUserIds: permEditors.value.map((u) => u.id),
  });
}
/** 空间类操作（新建子空间 / 新建知识库）：交给调用方执行 */
function runAction(id: string) {
  choice.finish({ action: id });
}
function close() {
  choice.finish(null);
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    close();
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
    // 每次打开重置权限选择：个人空间默认私密，团队空间默认「所有人可查看」
    permVisibility.value = choice.personal.value ? 'private' : 'public';
    permAllowAllEdit.value = false;
    permEditors.value = [];
    await nextTick();
    clampMenuToViewport();
    if (!resizeCleanup) {
      const onResize = () => clampMenuToViewport();
      window.addEventListener('resize', onResize);
      resizeCleanup = () => window.removeEventListener('resize', onResize);
    }
    menu.value?.querySelector<HTMLButtonElement>('button')?.focus();
  } else {
    previousFocus?.focus();
    resizeCleanup?.();
    resizeCleanup = null;
  }
});
onBeforeUnmount(() => {
  resizeCleanup?.();
  close();
});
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
        <header class="create-menu__head">
          <p class="create-menu__title">新建文档</p>
          <p class="create-menu__sub">选择类型后进入编辑，随时可以改名或移动</p>
        </header>

        <section v-for="group in groups" :key="group.title" class="create-menu__group">
          <p class="create-menu__group-title">{{ group.title }}</p>
          <button
            v-for="option in group.options"
            :key="option.type"
            type="button"
            role="menuitem"
            @click="pick(option.type, 'normal')"
          >
            <span class="create-menu__icon" aria-hidden="true"><PageTypeIcon :type="option.type" /></span>
            <span class="create-menu__text">
              <span class="create-menu__label">{{ option.label }}</span>
              <span class="create-menu__desc">{{ option.description }}</span>
            </span>
          </button>
        </section>

        <section v-if="choice.actions.value.length" class="create-menu__group">
          <p class="create-menu__group-title">空间</p>
          <button
            v-for="action in choice.actions.value"
            :key="action.id"
            type="button"
            role="menuitem"
            @click="runAction(action.id)"
          >
            <span class="create-menu__icon create-menu__icon--space" aria-hidden="true">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3.5 6.5a2 2 0 0 1 2-2h3.2l1.8 2.2h8a2 2 0 0 1 2 2v8.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
              </svg>
            </span>
            <span class="create-menu__text">
              <span class="create-menu__label">{{ action.label }}</span>
              <span class="create-menu__desc">{{ action.description }}</span>
            </span>
          </button>
        </section>

        <section v-if="!choice.personal.value && sharedOptions.length" class="create-menu__group">
          <p class="create-menu__group-title">
            多人协同
            <span class="create-menu__badge">实时</span>
          </p>
          <button
            v-for="option in sharedOptions"
            :key="`shared-${option.type}`"
            type="button"
            role="menuitem"
            @click="pick(option.type, 'collab')"
          >
            <span class="create-menu__icon create-menu__icon--shared" aria-hidden="true"><PageTypeIcon :type="option.type" /></span>
            <span class="create-menu__text">
              <span class="create-menu__label">协同{{ option.label }}</span>
              <span class="create-menu__desc">多人同时编辑，光标实时可见</span>
            </span>
          </button>
        </section>

        <section class="create-menu__group create-menu__perm">
          <p class="create-menu__group-title">权限</p>
          <div class="create-menu__perm-options">
            <label
              v-for="option in PERM_OPTIONS"
              :key="option.key"
              class="create-menu__perm-item"
              :class="{ 'create-menu__perm-item--active': currentPermKey() === option.key }"
            >
              <input
                type="radio"
                name="create-perm"
                :value="option.key"
                :checked="currentPermKey() === option.key"
                @change="applyPermKey(option.key)"
              />
              <span class="create-menu__perm-label">{{ option.label }}</span>
              <span class="create-menu__perm-desc">{{ option.desc }}</span>
            </label>
          </div>
          <div v-if="permVisibility === 'restricted'" class="create-menu__perm-editors">
            <UserMultiSelect
              v-model="permEditors"
              placeholder="搜索用户名添加可编辑成员…"
            />
          </div>
        </section>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.create-menu-backdrop { position: fixed; inset: 0; z-index: 1100; }
.create-menu {
  position: absolute;
  width: 302px;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 24px);
  overflow: auto;
  padding: 0.375rem;
  border: 1px solid var(--iwiki-border-subtle);
  border-radius: 10px;
  background: var(--iwiki-card);
  box-shadow: 0 12px 32px rgb(15 23 42 / 16%), 0 2px 6px rgb(15 23 42 / 6%);
  color: var(--iwiki-fg);
}

.create-menu__head { padding: 0.4rem 0.5rem 0.5rem; border-bottom: 1px solid var(--iwiki-border-subtle); }
.create-menu__title { margin: 0; font-size: 0.8125rem; font-weight: 600; }
.create-menu__sub { margin: 0.15rem 0 0; color: var(--iwiki-muted-fg); font-size: 0.6875rem; }

.create-menu__group { padding-top: 0.35rem; }
.create-menu__group + .create-menu__group { margin-top: 0.15rem; border-top: 1px solid var(--iwiki-border-subtle); }
.create-menu__group-title {
  display: flex; align-items: center; gap: 0.35rem;
  margin: 0.15rem 0.5rem 0.25rem;
  color: var(--iwiki-muted-fg);
  font-size: 0.6875rem; font-weight: 500;
}
.create-menu__badge {
  padding: 0 0.25rem; border: 1px solid var(--iwiki-border-subtle); border-radius: 999px;
  font-size: 0.625rem; line-height: 1.5;
}

.create-menu button {
  display: flex;
  align-items: flex-start;
  gap: 0.55rem;
  width: 100%;
  padding: 0.4rem 0.5rem;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.create-menu button:hover,
.create-menu button:focus-visible { background: var(--iwiki-muted); outline: none; }
.create-menu button:focus-visible { box-shadow: inset 0 0 0 1px var(--iwiki-primary, #2563eb); }

.create-menu__icon {
  display: grid; place-items: center;
  flex: 0 0 30px; width: 30px; height: 30px; margin-top: 1px;
  border: 1px solid var(--iwiki-border-subtle); border-radius: 8px;
  background: var(--iwiki-muted, #f6f7f9);
  color: #475569;
}
.create-menu__icon--space { color: #b45309; border-color: color-mix(in srgb, #f59e0b 40%, transparent); background: #fffbeb; }
.create-menu__icon--shared { color: var(--iwiki-primary, #2563eb); border-color: color-mix(in srgb, var(--iwiki-primary, #2563eb) 35%, transparent); background: var(--iwiki-primary-soft, #eef2ff); }
.create-menu__text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.create-menu__label { font-size: 0.8125rem; line-height: 1.3; }
.create-menu__desc {
  color: var(--iwiki-muted-fg); font-size: 0.6875rem; line-height: 1.35;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 创建时选权限：四档单选（对标腾讯文档） */
.create-menu__perm { padding-bottom: 0.25rem; }
.create-menu__perm-options { display: flex; flex-direction: column; gap: 2px; padding: 0 0.25rem; }
.create-menu__perm-item {
  display: grid;
  grid-template-columns: auto 1fr;
  grid-template-areas:
    "radio label"
    "radio desc";
  align-items: center;
  gap: 0.05rem 0.45rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid transparent;
  border-radius: 7px;
  cursor: pointer;
}
.create-menu__perm-item:hover { background: var(--iwiki-muted); }
.create-menu__perm-item--active {
  border-color: color-mix(in srgb, var(--iwiki-primary, #2563eb) 45%, transparent);
  background: var(--iwiki-primary-soft, #eef2ff);
}
.create-menu__perm-item input {
  grid-area: radio;
  accent-color: var(--iwiki-primary, #2563eb);
}
.create-menu__perm-label { grid-area: label; font-size: 0.8125rem; line-height: 1.3; }
.create-menu__perm-desc {
  grid-area: desc;
  color: var(--iwiki-muted-fg);
  font-size: 0.6875rem; line-height: 1.35;
}
.create-menu__perm-editors { padding: 0.4rem 0.25rem 0; }
</style>
