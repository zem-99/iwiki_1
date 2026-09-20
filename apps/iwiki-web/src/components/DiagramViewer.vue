<script setup lang="ts">
/**
 * 流程图阅读端：直接渲染画布上的图形（和编辑器里看到的一模一样）。
 * 旧版 Mermaid 源码文档继续按 Mermaid 渲染，转换过之后才会走画布。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import mermaid from 'mermaid';
import DiagramCanvas from '@/components/diagram/DiagramCanvas.vue';
import { DIAGRAM_FONT } from '@/components/diagram/text-metrics';
import { emptyDiagram, parseDiagramConfig } from '@/types/diagram';

const props = defineProps<{ config?: Record<string, unknown> }>();

const parsed = computed(() => (props.config ? parseDiagramConfig(props.config) : emptyDiagram()));
const hasNodes = computed(() => parsed.value.nodes.length > 0);
const legacyCode = computed(() => parsed.value.legacyCode ?? '');

/* 网格：有人觉得带网格更好看、有人觉得干扰，给个开关并记住选择 */
const GRID_KEY = 'iwiki-diagram-grid';
const showGrid = ref(readGridPref());
function readGridPref(): boolean {
  try {
    return window.localStorage.getItem(GRID_KEY) !== 'off';
  } catch {
    return false;
  }
}
function toggleGrid() {
  showGrid.value = !showGrid.value;
  try {
    window.localStorage.setItem(GRID_KEY, showGrid.value ? 'on' : 'off');
  } catch {
    /* 隐私模式下写不了，忽略 */
  }
}

/** 画布尺寸按内容外扩一圈，导出的图形不会贴边 */
const size = computed(() => {
  let width = 320;
  let height = 200;
  for (const node of parsed.value.nodes) {
    width = Math.max(width, node.x + node.width);
    height = Math.max(height, node.y + node.height + (node.shape === 'actor' ? 30 : 0));
  }
  return { width: width + 48, height: height + 48 };
});

/* ---------- 旧版 Mermaid 兼容渲染 ---------- */
const host = ref<HTMLElement | null>(null);
const error = ref('');
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default', flowchart: { htmlLabels: false } });
const instanceId = `diagram-view-${crypto.randomUUID()}`;
let renderSeq = 0;

watch([host, legacyCode, hasNodes], async () => {
  const seq = ++renderSeq;
  const target = host.value;
  if (!target || hasNodes.value) return;
  error.value = '';
  target.replaceChildren();
  if (!legacyCode.value.trim()) return;
  try {
    const { svg } = await mermaid.render(`${instanceId}-${seq}`, legacyCode.value);
    if (seq === renderSeq) target.innerHTML = svg;
  } catch {
    if (seq === renderSeq) error.value = '流程图渲染失败，请检查 Mermaid 语法';
  }
}, { flush: 'post' });
onBeforeUnmount(() => { ++renderSeq; });
</script>

<template>
  <div class="diagram-viewer">
    <!-- 可视化画布 -->
    <template v-if="hasNodes">
      <div class="diagram-viewer__bar">
        <button
          type="button"
          class="diagram-viewer__grid-toggle"
          :aria-pressed="showGrid"
          :title="showGrid ? '隐藏背景网格' : '显示背景网格'"
          @click="toggleGrid"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M4 4h16v16H4z" />
            <path d="M4 10h16M4 16h16M10 4v16M16 4v16" />
          </svg>
          {{ showGrid ? '隐藏网格' : '显示网格' }}
        </button>
      </div>
      <svg
        class="diagram-viewer__svg"
        :width="size.width"
        :height="size.height"
        :viewBox="`0 0 ${size.width} ${size.height}`"
        :style="{ fontFamily: DIAGRAM_FONT }"
        role="img"
        aria-label="流程图"
      >
        <DiagramCanvas :config="parsed" :grid="showGrid" />
      </svg>
      <details v-if="legacyCode.trim()" class="diagram-viewer__source">
        <summary>原 Mermaid 源码</summary>
        <pre>{{ legacyCode }}</pre>
      </details>
    </template>

    <!-- 旧版文档：继续用 Mermaid 渲染 -->
    <template v-else-if="legacyCode.trim()">
      <div v-if="error" class="diagram-viewer__error">{{ error }}</div>
      <div ref="host" class="diagram-viewer__mermaid" />
    </template>

    <p v-else class="diagram-viewer__empty">该流程图还没有内容。</p>
  </div>
</template>

<style scoped>
.diagram-viewer { width: 100%; overflow: auto; }
.diagram-viewer__bar { display: flex; justify-content: flex-end; padding: 0 .25rem .35rem; }
.diagram-viewer__grid-toggle {
  display: inline-flex; align-items: center; gap: .3rem;
  padding: .28rem .55rem; border: 1px solid var(--iwiki-border-subtle, #e5e7eb); border-radius: 6px;
  background: var(--iwiki-card, #fff); color: var(--iwiki-muted-fg, #64748b);
  font: inherit; font-size: .72rem; cursor: pointer;
}
.diagram-viewer__grid-toggle[aria-pressed="true"] { color: var(--iwiki-primary, #2563eb); border-color: color-mix(in srgb, var(--iwiki-primary, #2563eb) 35%, transparent); }
.diagram-viewer__grid-toggle:hover { color: var(--iwiki-primary, #2563eb); }
.diagram-viewer__svg { display: block; max-width: 100%; height: auto; margin: .5rem auto; }
.diagram-viewer__mermaid { display: flex; justify-content: center; padding: 1rem 0; }
.diagram-viewer__mermaid :deep(svg) { max-width: 100%; height: auto; }
.diagram-viewer__error { margin: .75rem 0; padding: .5rem .75rem; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; font-size: .82rem; }
.diagram-viewer__empty { color: var(--iwiki-muted-fg, #6b7280); }
.diagram-viewer__source { margin-top: .75rem; font-size: .78rem; color: var(--iwiki-muted-fg, #6b7280); }
.diagram-viewer__source summary { cursor: pointer; }
.diagram-viewer__source pre {
  max-height: 16rem; overflow: auto; margin: .5rem 0 0; padding: .5rem .6rem;
  border-radius: 6px; background: #f8fafc; border: 1px solid var(--iwiki-border-subtle, #e5e7eb);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap;
}
</style>
