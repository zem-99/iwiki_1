<script setup lang="ts">
/**
 * 搜索结果页 —— AC 搜索引擎版。
 *
 * 与旧版的差异：
 *  - results 是 SearchHit[]（带 line/col/snippet/matchCount），不再是完整 WikiPage；
 *  - 结果行渲染首个命中的 snippet，关键词用 <mark class="search-hl"> 高亮
 *    （splitSnippet 产出片段数组，**不拼 HTML 字符串**，无 XSS 面）；
 *  - 点击结果跳转阅读页并携带 ?q=<查询词>，阅读页据此做文档内高亮（Task 9 接线）。
 */
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useWikiStore } from '@/stores/wiki';
import type { SearchHit } from '@/types/search';
import { splitSnippet, tokenizeQuery, type SnippetSeg } from '@/utils/search-highlight';

const route = useRoute();
const router = useRouter();
const wiki = useWikiStore();

const query = ref((route.query.q as string) || '');
const results = ref<SearchHit[]>([]);
let timer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => route.query.q,
  (q) => {
    query.value = (q as string) || '';
  }
);

watch(
  query,
  (q) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const text = q.trim();
      results.value = text ? await wiki.searchPages(text) : [];
    }, 300);
  },
  { immediate: true }
);

function search() {
  router.replace({ name: 'search', query: { q: query.value } });
}

/** 跳转阅读页：带 q 参数 → 阅读页内高亮 + 定位首个命中 */
function go(hit: SearchHit) {
  router.push({
    name: 'page',
    params: { spaceId: hit.spaceId, pageId: hit.pageId },
    query: { q: query.value.trim() },
  });
}

/** 当前查询的关键词（snippet 高亮用），随 query 联动 */
function kwSegs(snippet: string | undefined): SnippetSeg[] {
  if (!snippet) return [];
  return splitSnippet(snippet, tokenizeQuery(query.value));
}
</script>

<template>
  <div class="iwiki-container search-page">
    <h1 class="search-page__title">搜索</h1>

    <div class="docs-search">
      <svg class="docs-search__icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
      </svg>
      <input
        v-model="query"
        class="docs-search__input"
        placeholder="输入关键词，搜索标题与正文..."
        @keydown.enter="search"
      />
      <SlButton size="sm" @click="search">搜索</SlButton>
    </div>

    <p v-if="query && results.length" class="search-page__count">
      找到 {{ results.length }} 篇文档
    </p>

    <!-- 结果列表：标题 + 首个命中片段（高亮）+ 命中数 -->
    <ul v-if="query && results.length" class="search-result-list">
      <li v-for="hit in results" :key="hit.pageId">
        <button type="button" class="search-result" @click="go(hit)">
          <span class="search-result__title">{{ hit.title }}</span>
          <span v-if="hit.matches.length" class="search-result__snippet">
            <template v-for="(seg, i) in kwSegs(hit.matches[0]?.snippet)" :key="i">
              <mark v-if="seg.hit" class="search-hl">{{ seg.text }}</mark>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
          <span class="search-result__meta">
            <span class="search-result__space">{{ wiki.getSpace(hit.spaceId)?.name }}</span>
            <span v-if="hit.matchCount" class="search-result__count">{{ hit.matchCount }} 处命中</span>
          </span>
        </button>
      </li>
    </ul>

    <div v-else-if="query" class="search-empty">
      <p>未找到「{{ query }}」相关文档</p>
    </div>

    <div v-else class="search-empty">
      <p>输入关键词开始全文搜索</p>
    </div>
  </div>
</template>

<style scoped>
.search-page { padding-bottom: 3rem; }
.search-page__title { font-size: 1.75rem; font-weight: 700; margin: 0 0 1.5rem; letter-spacing: -0.02em; }
.search-page__count { font-size: 0.875rem; color: var(--iwiki-muted-fg); margin: 0 0 1rem; }
.docs-search {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0.5rem 0.5rem 1rem;
  background: #fff;
  border: 1px solid var(--iwiki-border);
  border-radius: var(--iwiki-radius);
  margin-bottom: 1.5rem;
}
.docs-search__icon { color: var(--iwiki-muted-fg); }
.docs-search__input {
  flex: 1;
  border: none;
  outline: none;
  font-family: inherit;
  font-size: 0.9375rem;
  background: transparent;
}

/* 结果列表 */
.search-result-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--iwiki-border);
  border-radius: var(--iwiki-radius);
  background: var(--iwiki-card);
  overflow: hidden;
}
.search-result {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  width: 100%;
  padding: 0.875rem 1rem;
  border: none;
  border-bottom: 1px solid var(--iwiki-border);
  background: transparent;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}
.search-result-list li:last-child .search-result { border-bottom: none; }
.search-result:hover { background: var(--iwiki-muted); }
.search-result__title {
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--iwiki-fg);
}
.search-result__snippet {
  font-size: 0.8125rem;
  color: var(--iwiki-muted-fg);
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.search-result__meta {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
}
.search-result__space { color: var(--iwiki-primary); }
.search-result__count { opacity: 0.85; }

/* 关键词高亮（结果行与阅读页共用视觉） */
.search-hl {
  background: #fff1a8;
  color: inherit;
  padding: 0.05em 0.1em;
  border-radius: 0.2rem;
}

.search-empty {
  text-align: center;
  padding: 4rem 0;
  color: var(--iwiki-muted-fg);
}
</style>
