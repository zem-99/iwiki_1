<script setup lang="ts">
/**
 * 搜索结果页 —— 筛选器 + AC 引擎命中列表（合流版）。
 *
 * 上游的「空间/作者/更新时间筛选 + 作者下拉」与本次的「命中断片 <mark> 高亮 + 命中数」
 * 在这里合一：服务端先按筛选条件裁剪候选，再交给 AC 引擎定位命中，
 * 所以两种能力互不冲突（引擎只吃 candidates，不碰权限与筛选）。
 * 响应是瘦身结果（SearchHit，无全文 content）；空关键词 + 有筛选时服务端返回
 * 按更新时间倒序的浏览列表，形状一致（matches 为空）。
 */
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useWikiStore } from '@/stores/wiki';
import { api } from '@/services/api';
import type { SearchHit } from '@/types/search';
import { splitSnippet, tokenizeQuery, type SnippetSeg } from '@/utils/search-highlight';

const route = useRoute();
const router = useRouter();
const wiki = useWikiStore();

const query = ref((route.query.q as string) || '');
const results = ref<SearchHit[]>([]);
/** 作者候选（服务端按「权限 + 空间范围」返回，保证下拉稳定） */
const authors = ref<{ id: string; name: string }[]>([]);

// 筛选条件（from/to 为 datetime-local 本地时间字符串）
const fSpaceId = ref('');
const fAuthorId = ref('');
const fFrom = ref('');
const fTo = ref('');

let timer: ReturnType<typeof setTimeout> | null = null;

const spaceOptions = computed(() =>
  wiki.spaces
    .filter((s) => wiki.canViewSpace(s))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
);

const hasActiveFilters = computed(() =>
  Boolean(fSpaceId.value || fAuthorId.value || fFrom.value || fTo.value)
);

const showResults = computed(() => Boolean(query.value.trim() || hasActiveFilters.value));

function toIsoParam(value: string): string | undefined {
  // datetime-local 无时区，按本地时间解释后转 ISO，避免跨时区漂移
  return value ? new Date(value).toISOString() : undefined;
}

async function runSearch() {
  const text = query.value.trim();
  const filter = {
    spaceId: fSpaceId.value || undefined,
    authorId: fAuthorId.value || undefined,
    from: toIsoParam(fFrom.value),
    to: toIsoParam(fTo.value),
  };
  if (!text && !hasActiveFilters.value) {
    results.value = [];
    authors.value = [];
    return;
  }
  try {
    const data = await api.searchPages(text, filter);
    results.value = data.pages;
    authors.value = data.authors ?? [];
  } catch {
    results.value = [];
  }
}

watch(
  query,
  () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void runSearch(), 300);
  },
  { immediate: true }
);

function onFilterChange() {
  if (timer) clearTimeout(timer);
  void runSearch();
}

function resetFilters() {
  fSpaceId.value = '';
  fAuthorId.value = '';
  fFrom.value = '';
  fTo.value = '';
  void runSearch();
}

function search() {
  const nextQ = query.value.trim();
  const existing = (route.query.q as string) ?? '';
  if (nextQ === existing) {
    void runSearch();
    return;
  }
  router.replace({ name: 'search', query: { ...route.query, q: nextQ } });
}

watch(
  () => route.query.q,
  (q) => {
    const nq = (q as string) || '';
    if (nq !== query.value) query.value = nq;
  }
);

/** 跳转阅读页：带 q 参数 → 阅读页内高亮并滚动定位首个命中 */
function go(hit: SearchHit) {
  router.push({
    name: 'page',
    params: { spaceId: hit.spaceId, pageId: hit.pageId },
    query: { q: query.value.trim() },
  });
}

/** snippet → 高亮片段序列（与 WikiInlineSearch 共用工具；不拼 HTML 字符串，无 XSS 面） */
function kwSegs(snippet: string | undefined): SnippetSeg[] {
  if (!snippet) return [];
  return splitSnippet(snippet, tokenizeQuery(query.value));
}

/** 结果行更新时间（空关键词浏览时更需要） */
function fmtTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { hour12: false });
}
</script>

<template>
  <div class="iwiki-container iwiki-container--wide search-page">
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

    <div class="search-filters">
      <select v-model="fSpaceId" class="search-filters__select" title="按空间筛选" @change="onFilterChange">
        <option value="">全部空间</option>
        <option v-for="s in spaceOptions" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>

      <select v-model="fAuthorId" class="search-filters__select" title="按作者筛选" @change="onFilterChange">
        <option value="">全部作者</option>
        <option v-for="a in authors" :key="a.id" :value="a.id">{{ a.name }}</option>
      </select>

      <div class="search-filters__time">
        <span class="search-filters__label">更新时间</span>
        <input v-model="fFrom" type="datetime-local" class="search-filters__date" @change="onFilterChange" />
        <span class="search-filters__tilde">~</span>
        <input v-model="fTo" type="datetime-local" class="search-filters__date" @change="onFilterChange" />
      </div>

      <button v-if="hasActiveFilters" class="search-filters__reset" @click="resetFilters">重置</button>
    </div>

    <p v-if="showResults" class="search-page__count">找到 {{ results.length }} 篇文档</p>

    <!-- 结果列表：标题 + 首个命中片段（<mark> 高亮）+ 空间 / 命中数 / 更新时间 -->
    <ul v-if="showResults && results.length" class="search-result-list">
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
            <span v-if="fmtTime(hit.updatedAt)" class="search-result__time">{{ fmtTime(hit.updatedAt) }}</span>
          </span>
        </button>
      </li>
    </ul>

    <div v-else-if="showResults" class="search-empty">
      <p>没有符合条件的文档，试试更换关键词或筛选条件</p>
    </div>

    <div v-else class="search-empty">
      <p>输入关键词开始全文搜索，也可按空间 / 作者 / 更新时间筛选</p>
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
  margin-bottom: 0.75rem;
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

.search-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  padding: 0.625rem 0.75rem;
  background: #fff;
  border: 1px solid var(--iwiki-border);
  border-radius: var(--iwiki-radius);
  margin-bottom: 1.5rem;
}

.search-filters__select,
.search-filters__date {
  font-family: inherit;
  font-size: 0.875rem;
  color: var(--iwiki-fg, #333);
  background: #fff;
  border: 1px solid var(--iwiki-border);
  border-radius: calc(var(--iwiki-radius) - 2px);
  padding: 0.3rem 0.5rem;
  outline: none;
}

.search-filters__select:hover,
.search-filters__date:hover { border-color: var(--iwiki-accent, #4a6cf7); }

.search-filters__time { display: inline-flex; align-items: center; gap: 0.35rem; }

.search-filters__label { font-size: 0.8125rem; color: var(--iwiki-muted-fg); }

.search-filters__tilde { color: var(--iwiki-muted-fg); }

.search-filters__reset {
  border: none;
  background: transparent;
  color: var(--iwiki-muted-fg);
  font-size: 0.8125rem;
  cursor: pointer;
  padding: 0.2rem 0.4rem;
}

.search-filters__reset:hover { color: var(--iwiki-danger, #d9534f); }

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
.search-result:hover { background: var(--iwiki-muted-hover); }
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

/* 关键词高亮样式定义在 @sse/ui 的 styles/markdown.css（全局一份，mark.search-hl） */

.search-empty {
  text-align: center;
  padding: 4rem 0;
  color: var(--iwiki-muted-fg);
}
</style>
