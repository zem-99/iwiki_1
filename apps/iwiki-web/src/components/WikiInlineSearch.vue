<script setup lang="ts">
/**
 * 顶栏内嵌搜索（Ctrl+K 面板）—— AC 搜索引擎版。
 *
 * 与旧版差异：
 *  - results 是 SearchHit[]（含 snippet/matchCount），不再是 WikiPage[]；
 *  - 下拉项展示首个命中片段（<mark> 高亮，不拼 HTML 字符串）与命中数；
 *  - 点击跳转阅读页携带 ?q=，配合阅读页文档内高亮。
 */
import { ref, watch, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import { useWikiUiStore } from '@/stores/wiki-ui';
import type { SearchHit } from '@/types/search';
import { splitSnippet, tokenizeQuery, type SnippetSeg } from '@/utils/search-highlight';

const router = useRouter();
const wiki = useWikiStore();
const ui = useWikiUiStore();
const inputRef = ref<HTMLInputElement | null>(null);
const results = ref<SearchHit[]>([]);
let timer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => ui.searchOpen,
  async (open) => {
    if (open) {
      await nextTick();
      inputRef.value?.focus();
    } else {
      results.value = [];
    }
  },
  { immediate: true }
);

watch(
  () => ui.searchQuery,
  (q) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const text = q.trim();
      results.value = text ? await wiki.searchPages(text) : [];
    }, 280);
  }
);

function openPage(hit: SearchHit) {
  ui.closeSearch();
  router.push({
    name: 'page',
    params: { spaceId: hit.spaceId, pageId: hit.pageId },
    query: { q: ui.searchQuery.trim() },
  });
}

/** snippet → 高亮片段序列（与 SearchView 共用工具） */
function kwSegs(snippet: string | undefined): SnippetSeg[] {
  if (!snippet) return [];
  return splitSnippet(snippet, tokenizeQuery(ui.searchQuery));
}

/** 跳到全文搜索页（带上当前关键词；那里还能按空间/作者/时间筛选看全部结果） */
function openSearchPage() {
  const q = ui.searchQuery.trim();
  ui.closeSearch();
  router.push({ name: 'search', query: q ? { q } : {} });
}
</script>

<template>
  <section class="wiki-inline-search" aria-label="文档搜索">
    <div class="wiki-inline-search__panel">
      <div class="wiki-inline-search__bar iwiki-search">
        <svg class="iwiki-search__icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <input
          ref="inputRef"
          v-model="ui.searchQuery"
          class="iwiki-search__input wiki-inline-search__input"
          placeholder="搜索文档标题与内容…"
          type="search"
          @keydown.esc="ui.closeSearch()"
        />
        <button type="button" class="wiki-inline-search__close" aria-label="关闭搜索" @click="ui.closeSearch()">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M6 6l12 12M18 6L6 18"/>
          </svg>
        </button>
      </div>

      <div v-if="ui.searchQuery.trim() && results.length" class="wiki-inline-search__results iwiki-surface">
        <button
          v-for="hit in results"
          :key="hit.pageId"
          type="button"
          class="wiki-inline-search__hit"
          @click="openPage(hit)"
        >
          <span class="wiki-inline-search__hit-main">
            <span class="wiki-inline-search__hit-title">{{ hit.title }}</span>
            <span v-if="hit.matches.length" class="wiki-inline-search__hit-snippet">
              <template v-for="(seg, i) in kwSegs(hit.matches[0]?.snippet)" :key="i">
                <mark v-if="seg.hit" class="search-hl">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </span>
          </span>
          <span class="wiki-inline-search__hit-meta">
            {{ wiki.getSpace(hit.spaceId)?.name }}<template v-if="hit.matchCount"> · {{ hit.matchCount }} 处</template>
          </span>
        </button>
      </div>
      <button
        v-if="ui.searchQuery.trim()"
        type="button"
        class="wiki-inline-search__all"
        @click="openSearchPage"
      >
        按空间 / 作者 / 更新时间筛选全部结果 <span aria-hidden="true">→</span>
      </button>
      <p v-if="ui.searchQuery.trim() && !results.length" class="wiki-inline-search__hint">未找到匹配文档</p>
      <p v-if="!ui.searchQuery.trim()" class="wiki-inline-search__hint">输入关键词搜索 · AI 将侧重全库检索</p>
    </div>
  </section>
</template>

<style scoped>
.wiki-inline-search {
  flex: 1;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  min-height: calc(100vh - var(--iwiki-header-h));
  padding: min(12vh, 5rem) 1.5rem 2rem;
  background: var(--iwiki-card);
  animation: wiki-search-in 0.18s var(--iwiki-ease);
}
@keyframes wiki-search-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
.wiki-inline-search__panel {
  width: 100%;
  max-width: 40rem;
}
.wiki-inline-search__bar {
  height: 2.75rem;
  padding: 0 0.875rem;
  background: var(--iwiki-card);
  border: 1px solid var(--iwiki-border);
  border-radius: var(--iwiki-radius-lg);
  box-shadow: var(--iwiki-shadow-sm);
}
.wiki-inline-search__input {
  font-size: 0.9375rem;
}
.wiki-inline-search__close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border: none;
  background: transparent;
  border-radius: var(--iwiki-radius);
  color: var(--iwiki-muted-fg);
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--iwiki-duration) var(--iwiki-ease),
              color var(--iwiki-duration) var(--iwiki-ease);
}
.wiki-inline-search__close:hover {
  background: var(--iwiki-muted);
  color: var(--iwiki-fg);
}
.wiki-inline-search__results {
  margin-top: 0.75rem;
  overflow: hidden;
  max-height: min(50vh, 24rem);
  overflow-y: auto;
  border: 1px solid var(--iwiki-border-subtle);
  border-radius: var(--iwiki-radius-lg);
  box-shadow: var(--iwiki-shadow-sm);
}
.wiki-inline-search__hit {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  width: 100%;
  padding: 0.75rem 1rem;
  border: none;
  border-bottom: 1px solid var(--iwiki-border-subtle);
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--iwiki-duration) var(--iwiki-ease);
}
.wiki-inline-search__hit:last-child { border-bottom: none; }
.wiki-inline-search__hit:hover { background: var(--iwiki-muted-hover); }
.wiki-inline-search__hit-main {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
.wiki-inline-search__hit-title {
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--iwiki-fg);
}
.wiki-inline-search__hit-snippet {
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.wiki-inline-search__hit-meta {
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  flex-shrink: 0;
}
.wiki-inline-search__hint {
  margin: 1rem 0 0;
  text-align: center;
  font-size: 0.8125rem;
  color: var(--iwiki-muted-fg);
}

/* 跳全文搜索页（筛选入口）：面板下拉结果之外的“看全部”出口 */
.wiki-inline-search__all {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  width: 100%;
  margin-top: 0.75rem;
  padding: 0.6rem 1rem;
  border: 1px dashed var(--iwiki-border);
  border-radius: var(--iwiki-radius);
  background: transparent;
  color: var(--iwiki-muted-fg);
  font-family: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease;
}
.wiki-inline-search__all:hover {
  color: var(--iwiki-primary);
  border-color: var(--iwiki-primary);
}
/* 关键词高亮样式定义在 @sse/ui 的 styles/markdown.css（全局一份，mark.search-hl） */
</style>
