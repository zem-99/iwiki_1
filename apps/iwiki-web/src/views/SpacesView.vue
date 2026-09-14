<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import { useWikiUiStore } from '@/stores/wiki-ui';
import AiChatPanel from '@/components/AiChatPanel.vue';
import { useSpacesHome } from '@/composables/wiki/useSpacesHome';
import { useCreateSpace } from '@/composables/wiki/useCreateSpace';
import { useStartNewDocument } from '@/composables/wiki/useStartNewDocument';

type TabKey = 'recent' | 'owned' | 'shared';

const ui = useWikiUiStore();
const router = useRouter();
const { wiki, recentRead, formatReadTime, openPage } = useSpacesHome();
const { showModal: showCreate, name: newName, openModal, closeModal, submit: createSpace } =
  useCreateSpace();
const { startNewDocument, starting } = useStartNewDocument();

const tab = ref<TabKey>('recent');
const RECENT_PAGE_SIZE = 8;
const recentPage = ref(1);

const tabs: { key: TabKey; label: string }[] = [
  { key: 'recent', label: '最近访问' },
  { key: 'owned', label: '归我所有' },
  { key: 'shared', label: '与我共享' },
];

/** 归我所有：我是创建者的可见文档 */
const ownedDocs = computed(() =>
  wiki
    .getAccessiblePages()
    .filter((p) => p.editorId === wiki.currentUser.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
);

/** 与我共享：非我创建、但当前可见的文档 */
const sharedDocs = computed(() =>
  wiki
    .getAccessiblePages()
    .filter((p) => p.editorId !== wiki.currentUser.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
);

interface DocRow {
  key: string;
  pageId: string;
  spaceId: string;
  title: string;
  location: string;
  editor: string;
  updatedAt: string;
  readAt?: string;
  viewCount: number;
}

function locationOf(spaceId: string) {
  const space = wiki.getSpace(spaceId);
  if (!space) return '—';
  if (space.isPersonal) return '我的文档';
  let cur = space;
  let guard = 0;
  while (cur.parentId && guard++ < 50) {
    const parent = wiki.getSpace(cur.parentId);
    if (!parent) break;
    cur = parent;
  }
  return cur.name;
}

const rows = computed<DocRow[]>(() => {
  if (tab.value === 'recent') {
    return recentRead.value
      .filter((r) => r.page && r.space)
      .map((r) => ({
        key: r.record.pageId,
        pageId: r.record.pageId,
        spaceId: r.page!.spaceId,
        title: r.page!.title,
        location: locationOf(r.page!.spaceId),
        editor: r.page!.editor,
        updatedAt: r.page!.updatedAt,
        readAt: r.record.readAt,
        viewCount: r.page!.viewCount,
      }));
  }
  const list = tab.value === 'owned' ? ownedDocs.value : sharedDocs.value;
  return list.map((p) => ({
    key: p.id,
    pageId: p.id,
    spaceId: p.spaceId,
    title: p.title,
    location: locationOf(p.spaceId),
    editor: p.editor,
    updatedAt: p.updatedAt,
    viewCount: p.viewCount,
  }));
});

const pagedRows = computed(() =>
  tab.value === 'recent'
    ? rows.value.slice((recentPage.value - 1) * RECENT_PAGE_SIZE, recentPage.value * RECENT_PAGE_SIZE)
    : rows.value
);

const showPager = computed(() => tab.value === 'recent' && rows.value.length > RECENT_PAGE_SIZE);

function switchTab(key: TabKey) {
  tab.value = key;
  recentPage.value = 1;
}

function openRow(row: DocRow) {
  openPage(row.spaceId, row.pageId);
}

async function newDocument() {
  const personal = wiki.getPersonalSpace();
  await startNewDocument(personal?.id, null, 'rich');
}

const greetingHint = computed(() => {
  const n = wiki.getAccessiblePages().length;
  return n ? `共 ${n} 篇可访问文档，继续上次的阅读或开始新的协作` : '从一个知识库开始，或新建你的第一篇文档';
});
</script>

<template>
  <div class="home iwiki-animate-in">
    <div class="home__inner">
      <header class="home__head">
        <div class="home__head-main">
          <h1 class="home__title">你好，{{ wiki.currentUser.name }}</h1>
          <p class="home__subtitle">{{ greetingHint }}</p>
        </div>
        <div class="home__head-actions">
          <SlButton variant="secondary" size="sm" @click="router.push({ name: 'my-documents' })">
            我的文档
          </SlButton>
          <SlButton variant="secondary" size="sm" @click="openModal">
            {{ wiki.isPlatformAdmin ? '新建知识库' : '新建我的知识库' }}
          </SlButton>
          <SlButton size="sm" :disabled="starting" @click="newDocument">新建文档</SlButton>
        </div>
      </header>

      <!-- AI 助手：整页唯一入口 -->
      <section v-if="!ui.aiFloating" class="home__ai">
        <AiChatPanel size="hero" />
      </section>

      <!-- 文档列表：主体区域，横向铺满 -->
      <section class="home__list iwiki-surface">
        <header class="home__list-head">
          <nav class="home__tabs" aria-label="文档分类">
            <button
              v-for="t in tabs"
              :key="t.key"
              type="button"
              class="home__tab"
              :class="{ 'home__tab--active': tab === t.key }"
              @click="switchTab(t.key)"
            >
              {{ t.label }}
            </button>
          </nav>
          <span class="home__list-count">{{ rows.length }} 篇</span>
        </header>

        <div class="home__table-head" aria-hidden="true">
          <span>标题</span>
          <span>位置</span>
          <span>所有者</span>
          <span>{{ tab === 'recent' ? '最近访问' : '更新时间' }}</span>
        </div>

        <ul v-if="pagedRows.length" class="home__rows">
          <li
            v-for="row in pagedRows"
            :key="row.key"
            class="home__row"
            @click="openRow(row)"
          >
            <span class="home__cell home__cell--title">
              <span class="home__doc-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <path d="M14 2v6h6" />
                </svg>
              </span>
              <span class="home__title-text">{{ row.title }}</span>
            </span>
            <span class="home__cell home__cell--loc">{{ row.location }}</span>
            <span class="home__cell home__cell--editor">{{ row.editor }}</span>
            <span class="home__cell home__cell--time">
              {{ row.readAt ? formatReadTime(row.readAt) : row.updatedAt }}
            </span>
          </li>
        </ul>

        <p v-else class="home__empty">
          {{ tab === 'recent' ? '还没有访问记录，从左侧知识库进入后即可看到' : '暂无文档' }}
        </p>

        <div v-if="showPager" class="home__pager">
          <SlPagination
            :page="recentPage"
            :page-size="RECENT_PAGE_SIZE"
            :total="rows.length"
            @update:page="(p: number) => (recentPage = p)"
          />
        </div>
      </section>
    </div>

    <SlModal v-model="showCreate" :title="wiki.isPlatformAdmin ? '新建知识库' : '新建我的知识库'" width="440px">
      <p v-if="!wiki.isPlatformAdmin" class="home__create-hint">
        个人知识库默认仅自己可见，可在创建后添加协作者。
      </p>
      <SlInput v-model="newName" label="知识库名称" placeholder="例如：研发知识库" />
      <template #footer>
        <SlButton variant="secondary" @click="closeModal">取消</SlButton>
        <SlButton @click="createSpace">创建</SlButton>
      </template>
    </SlModal>
  </div>
</template>

<style scoped>
/* 首页：列表型页面，横向铺满（对标飞书的宽表格） */
.home {
  flex: 1;
  min-height: calc(100vh - var(--iwiki-header-h));
  background: var(--iwiki-card);
}
.home__inner {
  width: 100%;
  max-width: var(--iwiki-content-wide);
  margin: 0 auto;
  padding: 1.5rem 1.75rem 3rem;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}
.home__head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}
.home__head-main { min-width: 0; }
.home__title {
  font-family: var(--iwiki-font-display);
  font-size: 1.375rem;
  font-weight: 700;
  font-style: italic;
  font-synthesis: style;
  letter-spacing: -0.025em;
  color: var(--iwiki-fg);
  margin: 0 0 0.25rem;
}
.home__subtitle {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--iwiki-muted-fg);
}
.home__head-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-shrink: 0;
}

/* AI 助手：压缩纵向占位，把空间让给列表 */
.home__ai { padding: 0; }
.home__ai :deep(.ai-panel--inline-compact) {
  background: transparent;
  border: none;
  box-shadow: none;
}
.home__ai :deep(.ai-panel__compact) {
  border-color: var(--iwiki-border-subtle);
  background: var(--iwiki-muted);
}
.home__create-hint {
  margin: 0 0 0.875rem;
  font-size: 0.8125rem;
  line-height: 1.6;
  color: var(--iwiki-muted-fg);
}

/* 文档列表：页面主体 */
.home__list { overflow: hidden; }
.home__list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid var(--iwiki-border-subtle);
}
.home__tabs { display: flex; align-items: center; gap: 0.25rem; }
.home__tab {
  padding: 0.3125rem 0.625rem;
  border: none;
  border-radius: var(--iwiki-radius);
  background: transparent;
  font-family: inherit;
  font-size: 0.8125rem;
  color: var(--iwiki-fg-secondary);
  cursor: pointer;
  transition: background var(--iwiki-duration) var(--iwiki-ease),
              color var(--iwiki-duration) var(--iwiki-ease);
}
.home__tab:hover { background: var(--iwiki-muted); color: var(--iwiki-fg); }
.home__tab--active { background: var(--iwiki-primary-soft); color: var(--iwiki-primary); font-weight: 600; }
.home__list-count { font-size: 0.75rem; color: var(--iwiki-muted-fg); }

/* 列宽：标题占大头，其余紧凑，横向利用率最大化 */
.home__table-head,
.home__row {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 1.2fr) 7rem 8rem;
  gap: 1rem;
}
.home__table-head {
  padding: 0.4375rem 1rem;
  background: var(--iwiki-muted);
  border-bottom: 1px solid var(--iwiki-border-subtle);
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
}
.home__rows { list-style: none; margin: 0; padding: 0; }
.home__row {
  align-items: center;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid var(--iwiki-border-subtle);
  cursor: pointer;
  transition: background var(--iwiki-duration) var(--iwiki-ease);
}
.home__row:last-child { border-bottom: none; }
.home__row:hover { background: var(--iwiki-muted-hover); }
.home__cell {
  min-width: 0;
  font-size: 0.8125rem;
  color: var(--iwiki-fg-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.home__cell--title { display: flex; align-items: center; gap: 0.5rem; }
.home__doc-icon { display: flex; flex-shrink: 0; color: var(--iwiki-primary); }
.home__title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--iwiki-fg);
}
.home__cell--time { color: var(--iwiki-muted-fg); font-size: 0.75rem; }
.home__empty {
  margin: 0;
  padding: 2rem 1rem;
  text-align: center;
  font-size: 0.8125rem;
  color: var(--iwiki-muted-fg);
}
.home__pager {
  display: flex;
  justify-content: flex-end;
  padding: 0.625rem 1rem;
  border-top: 1px solid var(--iwiki-border-subtle);
}

@media (max-width: 900px) {
  .home__table-head { display: none; }
  .home__row { grid-template-columns: 1fr; gap: 0.25rem; }
  .home__cell--loc,
  .home__cell--editor { display: none; }
}
@media (max-width: 560px) {
  .home__inner { padding: 1.25rem 1rem 2rem; gap: 1rem; }
  .home__head { align-items: flex-start; }
  .home__head-actions { width: 100%; }
  .home__head-actions > * { flex: 1; }
}
</style>
