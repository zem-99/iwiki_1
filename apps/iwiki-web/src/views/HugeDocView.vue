<script setup lang="ts">
/**
 * 超长文本增量阅读器（题目4「无感加载」演示组件）。
 *
 * ─────────────────────────────────────────────────────────────────────────
 * 【工作原理】
 *   1. 首屏只拉 chunk 0（500 行，~18KB），秒开；
 *   2. 底部 sentinel 进入视口（IntersectionObserver）→ 预取下一块，
 *      渲染为新的 <section>，用户无感（滚动到底之前下一块已就位）；
 *   3. 内存守卫（题目5 缓存淘汰思想的应用）：
 *      仅保留「当前块 ± CHUNK_WINDOW」个块的 DOM 与 HTML，
 *      远处块替换为等高占位（保持滚动条不跳），滚动回去时再重新拉取。
 *
 * 【PoC 边界（生产化前需补，与计划文档一致）】
 *   - 预取与渲染都在主线程，500 行 markdown-it 单块 ~5ms，无感；百万行级
 *     若单块耗时上涨，需移入 Web Worker 或改按视口绝对定位的完整虚拟列表；
 *   - 编辑器侧未接入（编辑超长文档是另一个题目，此处只做阅读）。
 * ─────────────────────────────────────────────────────────────────────────
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { renderMarkdownToHtml } from '@sse/ui';
import DocNavPanel from '@/components/DocNavPanel.vue';
import { useWikiStore } from '@/stores/wiki';
import { tokenizeQuery } from '@/utils/search-highlight';
import { getToken } from '@/services/api';
import { apiUrl } from '@/config/api-base';

/** 分块取数：fetch + apiUrl（api.ts 的 request 是模块私有，这里用同款鉴权头） */
async function fetchChunk<T>(pageId: string, index: number): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(apiUrl(`/pages/${pageId}/content-chunk?chunkIndex=${index}`), { headers });
  if (!res.ok) throw new Error(`chunk ${index} HTTP ${res.status}`);
  return (await res.json()) as T;
}

const route = useRoute();
const router = useRouter();
const wiki = useWikiStore();

const spaceId = computed(() => route.params.spaceId as string);
const pageId = computed(() => route.params.pageId as string);

/* ── 分块状态 ── */
type Chunk = {
  index: number;
  html: string; // 渲染后的 HTML（由 markdown-it 产出，本项目信任链内的安全输出）
  height: number; // 占位高度（卸载时用最后测得值）
  loaded: boolean;
};

const chunks = ref<Chunk[]>([]);
const chunkCount = ref(0);
const totalLines = ref(0);
const loadingChunk = ref(false);
const loadingMeta = ref(false);
const notFound = ref(false);
const longDoc = ref(false); // false = 普通文档，走常规 SlMarkdownView
const normalContent = ref('');

/** 内存守卫窗口：当前块前后各保留 1 块的活跃 DOM，其余卸载 */
const CHUNK_WINDOW = 1;
/** 预取提前量：距底部还有这么多块时开始拉取 */
const PREFETCH_AHEAD = 1;

const CHUNK_LINES = 500;

const activeIndex = ref(0);
const containerRef = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

const loadedCount = computed(() => chunks.value.filter((c) => c.loaded).length);

/* ── 页面元信息（标题/权限判断走常规链路）── */
const page = computed(() => wiki.getPage(pageId.value));
const canView = computed(() => (page.value ? wiki.canViewPage(page.value) : false));

/** 单块 markdown → HTML（含搜索高亮 terms 透传） */
function renderChunk(content: string): string {
  const terms = highlightTerms.value;
  return renderMarkdownToHtml(content, terms.length ? { highlightTerms: terms } : undefined);
}

/** 拉取一个块并渲染；已加载则跳过 */
async function loadChunk(index: number): Promise<void> {
  const c = chunks.value[index];
  if (!c || c.loaded || loadingChunk.value) return;
  loadingChunk.value = true;
  try {
    const r = await fetchChunk<{ content: string }>(pageId.value, index);
    c.html = renderChunk(r.content);
    c.loaded = true;
  } catch {
    c.html = '<p>本块加载失败，滚动重试。</p>';
    c.loaded = true;
  } finally {
    loadingChunk.value = false;
  }
}

/** 卸载远处块：DOM 与 HTML 释放，只留高度占位（防滚动条跳动） */
function evictDistantChunks(): void {
  for (let i = 0; i < chunks.value.length; i++) {
    if (Math.abs(i - activeIndex.value) <= CHUNK_WINDOW) continue;
    const c = chunks.value[i];
    if (c.loaded) {
      c.loaded = false;
      c.html = '';
    }
  }
}

/** 滚动时更新 activeIndex 并调度 预取/淘汰 */
function onScroll(): void {
  const el = containerRef.value;
  if (!el) return;
  const sections = el.querySelectorAll<HTMLElement>('[data-chunk-index]');
  const viewportMid = el.scrollTop + el.clientHeight / 2;
  let current = 0;
  sections.forEach((s) => {
    if (s.offsetTop <= viewportMid) current = Number(s.dataset.chunkIndex);
  });
  if (current !== activeIndex.value) {
    activeIndex.value = current;
    evictDistantChunks();
    void prefetchAhead();
  }
}

/** 预取当前块之后的 PREFETCH_AHEAD+1 块 */
async function prefetchAhead(): Promise<void> {
  for (let i = activeIndex.value; i <= activeIndex.value + PREFETCH_AHEAD + 1; i++) {
    if (i < chunks.value.length) await loadChunk(i);
  }
}

/** 底部 sentinel：触达即顺序加载下一块（兼容快速滚动跳块） */
function setupObserver(): void {
  observer?.disconnect();
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        void (async () => {
          const firstUnloaded = chunks.value.findIndex((c) => !c.loaded);
          if (firstUnloaded >= 0) await loadChunk(firstUnloaded);
        })();
      }
    },
    { root: containerRef.value, rootMargin: '800px' } // 提前 800px 开始拉
  );
  const sentinel = containerRef.value?.querySelector('[data-sentinel]');
  if (sentinel) observer.observe(sentinel);
}

/* ── 初始化：先取 chunk 0 探测文档规模 ── */
async function initChunks(): Promise<void> {
  loadingMeta.value = true;
  notFound.value = false;
  longDoc.value = false;
  chunks.value = [];
  try {
    const r = await fetchChunk<{
      pageId: string;
      chunkIndex: number;
      chunkCount: number;
      totalLines: number;
      content: string;
    }>(pageId.value, 0);

    chunkCount.value = r.chunkCount;
    totalLines.value = r.totalLines;
    chunks.value = Array.from({ length: r.chunkCount }, (_, i) => ({
      index: i,
      html: '',
      height: 0,
      loaded: false,
    }));
    chunks.value[0]!.html = renderChunk(r.content);
    chunks.value[0]!.loaded = true;
    longDoc.value = r.chunkCount > 3; // ≤3 块的小文档不值得分块，走常规渲染
    if (longDoc.value) await prefetchAhead();
  } catch {
    notFound.value = true;
  } finally {
    loadingMeta.value = false;
  }
}

/* ── 搜索高亮（与 PageView 同语义）── */
const highlightTerms = computed<string[]>(() => {
  const q = route.query.q;
  if (typeof q !== 'string') return [];
  return tokenizeQuery(q);
});

/* ── 生命周期 ── */
watch(
  [pageId],
  async () => {
    if (!pageId.value || !spaceId.value) return;
    await wiki.loadSpaceTree(spaceId.value);
    const p = wiki.getPage(pageId.value);
    if (!p) {
      notFound.value = true;
      return;
    }
    // 只对小文档取全量元数据；大文档 chunk 接口自带 updatedAt
    if (p.updatedAt) await wiki.loadPageContent(pageId.value).catch(() => undefined);
    await initChunks();
    await nextTick();
    setupObserver();
  },
  { immediate: true }
);

onMounted(() => {
  containerRef.value?.addEventListener('scroll', onScroll, { passive: true });
});
onBeforeUnmount(() => {
  containerRef.value?.removeEventListener('scroll', onScroll);
  observer?.disconnect();
});

function goBack() {
  router.push({ name: 'space', params: { spaceId: spaceId.value } });
}

/** 占位块高度：未测得时用估算值（500 行 × 29px 行高 ≈ 14.5k px） */
function placeholderHeight(c: Chunk): string {
  return c.height > 0 ? `${c.height}px` : '14500px';
}

/** 块内容渲染后测高（供卸载占位用） */
function onChunkMounted(el: Element | null, index: number): void {
  if (!el) return;
  const c = chunks.value[index];
  if (c && c.height === 0) c.height = el.getBoundingClientRect().height;
}
</script>

<template>
  <div v-if="notFound" class="huge-doc__empty">
    <p>文档不存在或无权查看</p>
    <SlButton size="sm" @click="goBack">返回空间</SlButton>
  </div>
  <div v-else-if="loadingMeta" class="huge-doc__empty">
    <SlSpinner size="lg" />
    <p>正在加载文档…</p>
  </div>
  <div v-else class="huge-doc">
      <DocNavPanel @back="goBack" />

      <article class="huge-doc__article iwiki-prose">
        <header class="huge-doc__header">
          <h1 class="huge-doc__title">{{ page?.title ?? '加载中…' }}</h1>
          <div v-if="longDoc" class="huge-doc__stats">
            <span>{{ totalLines.toLocaleString() }} 行</span>
            <span class="huge-doc__dot">·</span>
            <span>{{ chunkCount }} 块</span>
            <span class="huge-doc__dot">·</span>
            <span>已渲染 {{ loadedCount }} 块</span>
            <span class="huge-doc__dot">·</span>
            <span>内存活跃 {{ Math.min(loadedCount, CHUNK_WINDOW * 2 + 1) }} 块</span>
          </div>
        </header>

        <!-- 分块渲染区 -->
        <div ref="containerRef" class="huge-doc__body">
          <template v-if="longDoc">
            <section
              v-for="c in chunks"
              :key="c.index"
              :data-chunk-index="c.index"
              class="huge-doc__chunk"
            >
              <!-- 已加载：真实内容 -->
              <div
                v-if="c.loaded"
                :ref="(el) => onChunkMounted(el as Element, c.index)"
                class="huge-doc__chunk-content"
                v-html="c.html"
              />
              <!-- 未加载：等高占位（保持滚动条稳定） -->
              <div v-else class="huge-doc__chunk-placeholder" :style="{ height: placeholderHeight(c) }">
                <span class="huge-doc__chunk-hint">第 {{ c.index + 1 }}/{{ chunkCount }} 块 · 滚动到此处自动加载</span>
              </div>
            </section>
            <div data-sentinel class="huge-doc__sentinel">
              <span v-if="loadingChunk">正在加载下一块…</span>
              <span v-else-if="loadedCount < chunkCount">继续滚动加载 · 已就绪 {{ loadedCount }}/{{ chunkCount }} 块</span>
              <span v-else>已到达文档末尾 ✓</span>
            </div>
          </template>

          <!-- 小文档：常规渲染（含搜索高亮） -->
          <SlMarkdownView
            v-else-if="!loadingMeta"
            :content="normalContent || (page?.content ?? '')"
            :highlight-terms="highlightTerms"
          />
        </div>
      </article>
    </div>
</template>

<style scoped>
.huge-doc {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.huge-doc__empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  color: var(--iwiki-muted-fg);
  font-size: 0.875rem;
}
.huge-doc__article {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0 2rem;
}
.huge-doc__header {
  padding: 1.25rem 0 0.75rem;
  border-bottom: 1px solid var(--iwiki-border-subtle);
}
.huge-doc__title {
  font-size: 1.5rem;
  font-weight: 700;
  margin: 0 0 0.5rem;
}
.huge-doc__stats {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  font-variant-numeric: tabular-nums;
}
.huge-doc__dot { opacity: 0.5; }

.huge-doc__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 1rem 0 3rem;
  scroll-behavior: auto;
}
.huge-doc__chunk { position: relative; }
.huge-doc__chunk-content :deep(h1) { font-size: 1.6rem; }
.huge-doc__chunk-content :deep(h2) {
  font-size: 1.25rem;
  margin: 1.5rem 0 0.6rem;
  color: var(--iwiki-fg);
}
.huge-doc__chunk-content :deep(p) { margin: 0.3rem 0; }

.huge-doc__chunk-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: repeating-linear-gradient(
    180deg,
    transparent,
    transparent 27px,
    var(--iwiki-border-subtle) 27px,
    var(--iwiki-border-subtle) 28px
  );
  border-radius: 0.5rem;
}
.huge-doc__chunk-hint {
  position: sticky;
  top: 50%;
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  background: var(--iwiki-card);
  padding: 0.25rem 0.75rem;
  border-radius: 1rem;
  border: 1px solid var(--iwiki-border-subtle);
}

.huge-doc__sentinel {
  display: flex;
  justify-content: center;
  padding: 1.5rem 0;
  font-size: 0.8125rem;
  color: var(--iwiki-muted-fg);
}

/* mark 样式（分块内容不走 SlMarkdownView 的 scoped 样式，这里补一份） */
.huge-doc__chunk-content :deep(mark.sl-md-hl) {
  background: #fff1a8;
  color: inherit;
  padding: 0.05em 0.1em;
  border-radius: 0.2rem;
}
</style>
