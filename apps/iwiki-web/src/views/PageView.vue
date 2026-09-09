<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import DocNavPanel from '@/components/DocNavPanel.vue';
import EditRequestButton from '@/components/EditRequestButton.vue';
import PermissionGate from '@/components/PermissionGate.vue';
import PageStaleBanner from '@/components/PageStaleBanner.vue';
import { usePageReader } from '@/composables/wiki/usePageReader';
import { formatPageEditorsSummary } from '@/utils/page-editors';
import { tokenizeQuery } from '@/utils/search-highlight';
import { normalizeAppRoute } from '@/config/app-base';
import { appPath } from '@/utils/app-path';
import ResourceNotFound from '@/components/ResourceNotFound.vue';

const {
  wiki,
  space,
  page,
  canView,
  canEdit,
  resolving,
  notFound,
  staleUpdate,
  reloadForUpdate,
  goSpaces,
  goEdit,
} = usePageReader();

const router = useRouter();
const route = useRoute();
const staleDismissed = ref(false);
const showStaleBanner = computed(() => staleUpdate.value && !staleDismissed.value);

/* ── 搜索跳转高亮（?q=关键词）─────────────────────────────────────
 * 搜索结果点击跳转时带 ?q=，这里切词后传给 SlMarkdownView，
 * 正文中的关键词会被 <mark class="sl-md-hl"> 包裹并滚动到首个命中。
 * 无 q 参数时数组为空，渲染与普通阅读完全一致（零开销）。 */

/** 高亮词：与后端 tokenize 同语义的切词（英文词元 + 中文整段） */
const highlightTerms = computed<string[]>(() => {
  const q = route.query.q;
  if (typeof q !== 'string') return [];
  return tokenizeQuery(q);
});

watch(
  () => page.value?.id,
  () => {
    staleDismissed.value = false;
  }
);

const editorsModalOpen = ref(false);
const readersModalOpen = ref(false);
const pageReaders = ref<{ userId: string; name: string; avatarUrl?: string; readAt: string }[]>([]);
const loadingReaders = ref(false);

const pageEditors = computed(() => {
  const p = page.value;
  if (!p) return [];
  if (p.editors?.length) return p.editors;
  return [{ id: p.editorId, name: p.editor }];
});

const editorsSummary = computed(() =>
  formatPageEditorsSummary(pageEditors.value, wiki.allUsers.length || undefined)
);

/** 当前页的直接子文档（可读） */
const childPages = computed(() => {
  const p = page.value;
  if (!p) return [];
  return wiki
    .getPagesBySpace(p.spaceId)
    .filter((c) => c.parentId === p.id && wiki.canViewPage(c))
    .sort((a, b) => a.title.localeCompare(b.title, 'zh'));
});

/** 用户未实质撰写：空正文 / 仅标题 / 占位文案 */
function isUnwrittenContent(content: string, title: string): boolean {
  const raw = (content || '').trim();
  if (!raw) return true;
  if (/生成中[，,].*稍候/.test(raw) && raw.length < 120) return true;

  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return true;

  // 去掉与页面标题相同的一级标题后，若无实质内容则视为未写
  const rest = lines.filter((line) => {
    const m = line.match(/^#\s+(.+)$/);
    if (!m) return true;
    return m[1].trim() !== title.trim();
  });
  if (!rest.length) return true;

  // 仅有「子文档」空壳标题也算未写
  if (rest.every((l) => /^##?\s*子文档\s*$/.test(l) || l === '---')) return true;

  return false;
}

/** 去掉与页面标题重复的文首一级标题（阅读页已有 h1） */
function stripRedundantLeadingH1(content: string, title: string): string {
  const raw = (content || '').replace(/^\uFEFF/, '');
  const m = raw.match(/^(\s*)#\s+(.+?)(\r?\n|$)/);
  if (!m) return content;
  if (m[2].trim() !== (title || '').trim()) return content;
  return raw.slice(m[0].length).replace(/^\s*\n/, '');
}

function buildChildIndexMarkdown(
  _title: string,
  spaceId: string,
  children: { id: string; title: string }[]
) {
  const links = children
    .map((c) => `- [${c.title}](${appPath(`/space/${spaceId}/page/${c.id}`)})`)
    .join('\n');
  return `## 子文档\n\n以下为本目录下的文档，点击即可打开：\n\n${links}\n`;
}

const displayContent = computed(() => {
  const p = page.value;
  if (!p) return '';
  const kids = childPages.value;
  if (kids.length && isUnwrittenContent(p.content, p.title)) {
    return buildChildIndexMarkdown(p.title, p.spaceId, kids);
  }
  return stripRedundantLeadingH1(p.content, p.title);
});

/** 高亮/正文就绪后滚动到首个 mark（防抖 400ms，等渲染与图片占位稳定） */
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  [displayContent, highlightTerms],
  async () => {
    if (highlightTerms.value.length === 0) return;
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(async () => {
      await nextTick();
      document
        .querySelector('.doc-article__body mark.sl-md-hl')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 400);
  },
  { immediate: true }
);

watch(
  () => page.value?.id,
  () => {
    if (wiki.allUsers.length === 0) {
      void wiki.loadUsers();
    }
  },
  { immediate: true }
);

function openEditorsModal() {
  if (editorsSummary.value.expandable) {
    editorsModalOpen.value = true;
  }
}

async function openReadersModal() {
  if (!page.value || !wiki.canViewReaders(page.value)) return;
  
  loadingReaders.value = true;
  try {
    pageReaders.value = await wiki.getPageReaders(page.value.id);
    readersModalOpen.value = true;
  } catch (error) {
    console.error('Failed to load readers:', error);
    // 可以在这里添加用户友好的错误提示，例如使用 toast notification
    // SlMessage.error('加载读者列表失败，请稍后重试');
  } finally {
    loadingReaders.value = false;
  }
}

function onMarkdownNavigate(path: string) {
  const clean = path.split('?')[0].split('#')[0];
  // 附件/上传文件下载链接：直接走浏览器下载，不走 SPA 路由
  if (clean.startsWith('/api/uploads/')) {
    window.location.href = clean;
    return;
  }
  // /iwiki/space/:spaceId/page/:pageId 或 /space/...
  const m = clean.match(/\/space\/([^/]+)\/page\/([^/]+)\/?$/);
  if (m) {
    router.push({ name: 'page', params: { spaceId: m[1], pageId: m[2] } });
    return;
  }
  const routePath = normalizeAppRoute(path.startsWith('/') ? path : `/${path}`);
  router.push(routePath);
}

function formatReadTime(readAt: string): string {
  const date = new Date(readAt);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  
  // 1小时内显示"刚刚"
  if (diff < 60 * 60 * 1000) {
    return '刚刚';
  }
  
  // 24小时内显示"X小时前"
  if (diff < 24 * 60 * 60 * 1000) {
    const hours = Math.floor(diff / (60 * 60 * 1000));
    return `${hours}小时前`;
  }
  
  // 30天内显示"X天前"
  if (diff < 30 * 24 * 60 * 60 * 1000) {
    const days = Math.floor(diff / (24 * 60 * 60 * 1000));
    return `${days}天前`;
  }
  
  // 超过30天显示具体日期
  return date.toLocaleDateString('zh-CN');
}
</script>

<template>
  <PageStaleBanner
    :visible="showStaleBanner"
    @reload="reloadForUpdate"
    @dismiss="staleDismissed = true"
  />
  <div v-if="notFound" class="doc-page__empty">
    <ResourceNotFound
      title="页面不存在"
      description="该文档不存在、已被删除，或链接中的空间与文档不匹配。"
    >
      <SlButton @click="goSpaces">返回文档首页</SlButton>
    </ResourceNotFound>
  </div>
  <div v-else-if="page" class="doc-page">
    <div class="doc-page__scroll">
      <PermissionGate v-if="!canView" :page="page" />
      <article v-else-if="space" class="doc-article iwiki-animate-in">
        <nav class="doc-article__breadcrumb" aria-label="面包屑">
          <button type="button" class="doc-article__crumb" @click="goSpaces">文档</button>
          <span class="doc-article__sep">/</span>
          <span class="doc-article__crumb-text">{{ space.name }}</span>
        </nav>

        <header class="doc-article__header">
          <div class="doc-article__header-main">
            <h1 class="doc-article__title">{{ page.title }}</h1>
            <div class="doc-article__meta">
              <button
                type="button"
                class="doc-article__editors"
                :class="{ 'doc-article__editors--link': editorsSummary.expandable }"
                @click="openEditorsModal"
              >
                编辑人：{{ editorsSummary.label }}
              </button>
              <span class="doc-article__dot" />
              <time>{{ page.updatedAt }}</time>
              <span class="doc-article__dot" />
              <span>{{ page.viewCount }} 次阅读</span>
              <button
                v-if="page && wiki.canViewReaders(page)"
                type="button"
                class="doc-article__readers"
                @click="openReadersModal"
              >
                查看读者
              </button>
              <SlTag>{{ wiki.visibilityLabel(page.visibility) }}</SlTag>
            </div>
          </div>
          <SlButton
            v-if="canEdit"
            variant="secondary"
            size="sm"
            class="doc-article__edit"
            @click="goEdit"
          >
            编辑
          </SlButton>
          <EditRequestButton v-else :page="page" class="doc-article__edit" />
        </header>

        <div class="doc-article__body iwiki-prose">
          <p v-if="resolving && !page.content" class="doc-article__loading">正在加载文档…</p>
          <SlMarkdownView
            v-else
            :content="displayContent"
            :highlight-terms="highlightTerms"
            @navigate="onMarkdownNavigate"
          />
        </div>
      </article>
    </div>
    <DocNavPanel v-if="canView" />

    <SlModal v-model="editorsModalOpen" title="文档编辑人" width="420px">
      <ul class="doc-editors-list">
        <li v-for="editor in pageEditors" :key="editor.id" class="doc-editors-list__item">
          <span class="doc-editors-list__name">{{ editor.name }}</span>
          <span v-if="editor.id === page?.editorId" class="doc-editors-list__tag">创建者</span>
        </li>
      </ul>
    </SlModal>

    <SlModal v-model="readersModalOpen" title="文档读者" width="520px">
      <div v-if="loadingReaders" class="doc-readers-loading">加载中...</div>
      <div v-else-if="pageReaders.length === 0" class="doc-readers-empty">
        暂无读者记录
      </div>
      <div v-else class="doc-readers-list">
        <div class="doc-readers-list__header">
          <div class="doc-readers-list__count">
            {{ pageReaders.length }} 人阅读过
            <span v-if="pageReaders.length >= 50" class="doc-readers-list__note">（仅显示最近50位）</span>
          </div>
          <div class="doc-readers-list__subtitle">按最近阅读时间排序</div>
        </div>
        <ul class="doc-readers-list__items">
          <li v-for="reader in pageReaders" :key="reader.userId" class="doc-readers-list__item">
            <div class="doc-readers-list__avatar">
              <img v-if="reader.avatarUrl" :src="reader.avatarUrl" :alt="reader.name" />
              <div v-else class="doc-readers-list__avatar-placeholder">{{ reader.name.charAt(0) }}</div>
            </div>
            <div class="doc-readers-list__info">
              <div class="doc-readers-list__name">{{ reader.name }}</div>
              <div class="doc-readers-list__time">{{ formatReadTime(reader.readAt) }}</div>
            </div>
          </li>
        </ul>
      </div>
    </SlModal>
  </div>
  <div v-else-if="resolving" class="doc-page__empty">
    <p class="doc-page__loading">正在加载文档…</p>
  </div>
  <div v-else class="doc-page__empty">
    <ResourceNotFound title="页面不存在">
      <SlButton @click="goSpaces">返回文档首页</SlButton>
    </ResourceNotFound>
  </div>
</template>

<style scoped>
.doc-page {
  position: relative;
  min-height: calc(100vh - var(--iwiki-header-h));
  background: var(--iwiki-bg);
}
.doc-page__scroll {
  min-height: calc(100vh - var(--iwiki-header-h));
  padding: 2rem 1.5rem 6rem;
  display: flex;
  justify-content: center;
}
.doc-page__empty {
  padding: 4rem 1.25rem;
  display: flex;
  justify-content: center;
}
.doc-page__loading {
  margin: 0;
  font-size: 0.875rem;
  color: var(--iwiki-muted-fg);
}
.doc-article {
  width: 100%;
  max-width: var(--iwiki-prose-width);
}
.doc-article__breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.375rem;
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  margin-bottom: 1.25rem;
}
.doc-article__crumb {
  border: none;
  background: none;
  padding: 0;
  font-family: inherit;
  font-size: inherit;
  color: var(--iwiki-primary);
  cursor: pointer;
}
.doc-article__crumb:hover { text-decoration: underline; }
.doc-article__crumb-text { color: var(--iwiki-muted-fg); }
.doc-article__sep { opacity: 0.4; }
.doc-article__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 1.5rem;
  margin-bottom: 2rem;
  border-bottom: 1px solid var(--iwiki-border-subtle);
}
.doc-article__header-main { min-width: 0; flex: 1; }
.doc-article__title {
  font-size: 2rem;
  font-weight: 700;
  letter-spacing: -0.035em;
  line-height: 1.2;
  margin: 0 0 0.875rem;
  color: var(--iwiki-fg);
}
.doc-article__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  font-size: 0.8125rem;
  color: var(--iwiki-muted-fg);
}
.doc-article__editors {
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: inherit;
}
.doc-article__editors--link {
  color: var(--iwiki-primary);
  cursor: pointer;
}
.doc-article__editors--link:hover {
  text-decoration: underline;
}
.doc-article__readers {
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--iwiki-primary);
  cursor: pointer;
  font-size: 0.8125rem;
}
.doc-article__readers:hover {
  text-decoration: underline;
}
.doc-article__dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.45;
}
.doc-article__edit { flex-shrink: 0; margin-top: 0.25rem; }
.doc-article__body {
  padding: 0 0.125rem;
}
.doc-article__loading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 2rem 0;
  font-size: 0.875rem;
  color: var(--iwiki-muted-fg);
}
.doc-article__loading::before {
  content: '';
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  border: 2px solid var(--iwiki-border-subtle);
  border-top-color: var(--iwiki-primary);
  border-radius: 50%;
  animation: doc-spin 0.8s linear infinite;
}
@keyframes doc-spin {
  to { transform: rotate(360deg); }
}
.doc-editors-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}
.doc-editors-list__item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.doc-editors-list__name {
  font-size: 0.9375rem;
  color: var(--iwiki-fg);
}
.doc-editors-list__tag {
  font-size: 0.6875rem;
  color: var(--iwiki-primary);
  background: var(--iwiki-primary-soft);
  padding: 0.125rem 0.375rem;
  border-radius: 999px;
}
.doc-readers-loading {
  padding: 2rem 0;
  text-align: center;
  color: var(--iwiki-muted-fg);
}
.doc-readers-empty {
  padding: 2rem 0;
  text-align: center;
  color: var(--iwiki-muted-fg);
}
.doc-readers-list {
  padding: 0.5rem 0;
}
.doc-readers-list__header {
  margin-bottom: 1rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--iwiki-border-subtle);
}
.doc-readers-list__count {
  font-size: 1rem;
  font-weight: 500;
  color: var(--iwiki-fg);
}
.doc-readers-list__count .doc-readers-list__note {
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--iwiki-muted-fg);
  margin-left: 0.25rem;
}
.doc-readers-list__subtitle {
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  margin-top: 0.25rem;
}
.doc-readers-list__items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.doc-readers-list__item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem;
  border-radius: 0.375rem;
  transition: background-color 0.2s;
}
.doc-readers-list__item:hover {
  background: var(--iwiki-bg-hover);
}
.doc-readers-list__avatar {
  flex-shrink: 0;
  width: 2rem;
  height: 2rem;
  border-radius: 50%;
  overflow: hidden;
  background: var(--iwiki-primary-soft);
  display: flex;
  align-items: center;
  justify-content: center;
}
.doc-readers-list__avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.doc-readers-list__avatar-placeholder {
  color: var(--iwiki-primary);
  font-size: 0.75rem;
  font-weight: 500;
}
.doc-readers-list__info {
  flex: 1;
  min-width: 0;
}
.doc-readers-list__name {
  font-size: 0.875rem;
  color: var(--iwiki-fg);
  margin-bottom: 0.125rem;
}
.doc-readers-list__time {
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
}
@media (max-width: 900px) {
  .doc-page__scroll { padding: 1.5rem 1.125rem 5rem; }
  .doc-article__title { font-size: 1.625rem; }
  .doc-article__header {
    flex-direction: column;
    align-items: stretch;
  }
  .doc-article__edit { align-self: flex-start; }
  /* 宽表格/代码块等在窄屏内横向滚动，不撑破页面 */
  .doc-article { min-width: 0; }
  .doc-article__body { overflow-x: auto; }
}
@media (max-width: 640px) {
  .doc-page__scroll { padding: 1.25rem 1rem 4rem; }
  .doc-article__title { font-size: 1.375rem; }
  .doc-article__breadcrumb { margin-bottom: 1rem; }
}
</style>