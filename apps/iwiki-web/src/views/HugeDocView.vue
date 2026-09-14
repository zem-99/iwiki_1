<script setup lang="ts">
/**
 * 超长文本增量阅读器（题目4「无感加载」演示组件）。
 *
 * ─────────────────────────────────────────────────────────────────────────
 * 【工作原理】
 *   1. 首屏只拉 chunk 0（500 行，~18KB），秒开；
 *   2. 文档级滚动 + rAF 节流：视口中线所在块即「当前块」，
 *      每次滚动同步一次分块窗口 —— 预取当前块之后 2 块，渲染为新的 <section>，用户无感；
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
import { useWikiStore } from '@/stores/wiki';
import { tokenizeQuery } from '@/utils/search-highlight';
import { api } from '@/services/api';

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
/** 在途请求的块号集合（用 Set 而不是全局布尔锁：预取与 sentinel 并发时不会互相吞掉请求） */
const loadingIndexes = new Set<number>();
const loadingChunk = computed(() => loadingIndexes.size > 0);
const loadingMeta = ref(false);
const notFound = ref(false);
const loadError = ref('');
const longDoc = ref(false); // false = 普通文档，走常规 SlMarkdownView

/** 内存守卫窗口：当前块前后各保留 1 块的活跃 DOM，其余卸载 */
const CHUNK_WINDOW = 1;
/** 预取提前量：距底部还有这么多块时开始拉取 */
const PREFETCH_AHEAD = 1;

const CHUNK_LINES = 500;

const activeIndex = ref(0);
const containerRef = ref<HTMLElement | null>(null);

const loadedCount = computed(() => chunks.value.filter((c) => c.loaded).length);

/** 页面元信息（标题走常规链路；权限由各取数接口的服务端判断兜底） */
const page = computed(() => wiki.getPage(pageId.value));

/** 单块 markdown → HTML（含搜索高亮 terms 透传） */
function renderChunk(content: string): string {
  const terms = highlightTerms.value;
  return renderMarkdownToHtml(content, terms.length ? { highlightTerms: terms } : undefined);
}

/** 拉取一个块并渲染；已加载或已在途则跳过 */
async function loadChunk(index: number): Promise<void> {
  const c = chunks.value[index];
  if (!c || c.loaded || loadingIndexes.has(index)) return;
  loadingIndexes.add(index);
  try {
    const r = await api.getPageContentChunk(pageId.value, index);
    c.html = renderChunk(r.content);
    c.loaded = true;
  } catch {
    c.html = '<p>本块加载失败，滚动重试。</p>';
    c.loaded = true;
  } finally {
    loadingIndexes.delete(index);
  }
}

/** 某块的文档绝对顶边（回收时用作阅读锚点） */
function chunkTop(index: number): number {
  const el = containerRef.value?.querySelector<HTMLElement>(`[data-chunk-index="${index}"]`);
  return el ? el.getBoundingClientRect().top + window.scrollY : 0;
}

/**
 * 卸载远处块：DOM 与 HTML 释放，只留高度占位（防滚动条跳动）。
 * 占位高度是估算值，真块与占位不等高，回收会改变文档总高，
 * 因此以「当前块」为锚点做一次滚动补偿，避免阅读位置被顶走。
 */
async function evictDistantChunks(): Promise<void> {
  const anchorIndex = activeIndex.value;
  const before = chunkTop(anchorIndex);
  let changed = false;
  for (let i = 0; i < chunks.value.length; i++) {
    if (Math.abs(i - activeIndex.value) <= CHUNK_WINDOW) continue;
    const c = chunks.value[i];
    if (c.loaded) {
      c.loaded = false;
      c.html = '';
      changed = true;
    }
  }
  if (!changed) return;
  await nextTick();
  const delta = chunkTop(anchorIndex) - before;
  if (delta !== 0) window.scrollBy(0, delta);
}

/**
 * 视口中线所在的分块就是「当前块」，据此回收远处块并预取后续块。
 *
 * ⚠️ 滚动是**文档级**的：应用外壳是 `.iwiki-shell{min-height:100vh}` + 一路 flex:1，
 * 没有任何祖先把高度约束到视口，所以组件内部那个 overflow-y:auto 的容器永远
 * clientHeight == scrollHeight、既不产生滚动条也不派发 scroll 事件
 * （实测：滚到文档底部时 241 块仍只加载了 4 块）。故这里监听 window、按视口中线判定。
 */
function syncActiveChunk(): void {
  const root = containerRef.value;
  if (!root) return;
  const sections = root.querySelectorAll<HTMLElement>('[data-chunk-index]');
  if (sections.length === 0) return;
  const mid = window.innerHeight / 2;
  let current = 0;
  for (const s of sections) {
    if (s.getBoundingClientRect().top <= mid) current = Number(s.dataset.chunkIndex);
    else break; // 分块按文档顺序排列，越过中线即可停
  }
  if (current !== activeIndex.value) {
    activeIndex.value = current;
    void evictDistantChunks();
  }
  void prefetchAhead();
}

/** rAF 节流：一帧最多同步一次分块窗口 */
let rafId = 0;
function onScroll(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    syncActiveChunk();
  });
}

/** 预取当前块之后的 PREFETCH_AHEAD+1 块 */
async function prefetchAhead(): Promise<void> {
  for (let i = activeIndex.value; i <= activeIndex.value + PREFETCH_AHEAD + 1; i++) {
    if (i < chunks.value.length) await loadChunk(i);
  }
}

/* ── 初始化：首屏只拉 chunk 0（~40KB）探测规模，绝不整篇拉正文 ── */
async function initChunks(): Promise<void> {
  loadingMeta.value = true;
  notFound.value = false;
  loadError.value = '';
  longDoc.value = false;
  loadingIndexes.clear(); // 换文档时丢弃上一页的在途标记
  chunks.value = [];
  try {
    const r = await api.getPageContentChunk(pageId.value, 0);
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
  } catch (e) {
    // 403/404 是「看不到」，其余（网络/5xx）单独提示，避免把服务故障说成文档不存在
    const status = (e as { status?: number })?.status;
    if (status === 403 || status === 404) notFound.value = true;
    else loadError.value = `文档加载失败（${status ?? '网络异常'}），请刷新重试`;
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
    // 先用 chunk 0 探测规模（只有 ~40KB）：大文档到此为止，正文靠分块按需取，
    // 绝不在首屏把整篇正文（实测 12 万行 = 10.5MB）拉进内存与网络
    await initChunks();
    // 小文档不走分块渲染，才需要拿全文（≤1500 行，量级与普通阅读页一致）
    if (!longDoc.value) await wiki.loadPageContent(pageId.value).catch(() => undefined);
    await nextTick();
    syncActiveChunk(); // 首屏按视口中线定位当前块，并预取后续块
  },
  { immediate: true }
);

onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true });
});
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  if (rafId) cancelAnimationFrame(rafId);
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
  <div v-else-if="loadError" class="huge-doc__empty">
    <p>{{ loadError }}</p>
    <SlButton size="sm" @click="goBack">返回空间</SlButton>
  </div>
  <div v-else-if="loadingMeta" class="huge-doc__empty">
    <SlSpinner size="lg" />
    <p>正在加载文档…</p>
  </div>
  <div v-else class="huge-doc">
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
            :content="page?.content ?? ''"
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
  /* 滚动交给文档级滚动：应用壳是 min-height:100vh + 一路 flex:1，
     这里若设 overflow-y:auto 会永远 clientHeight==scrollHeight、不产生滚动条，
     组件内的 scroll 监听与 IntersectionObserver 的 root 也就不再有效 */
  padding: 1rem 0 3rem;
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
/* mark.sl-md-hl 的高亮样式定义在 @sse/ui 的 styles/markdown.css（全局一份） */
</style>
