<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import mermaid from 'mermaid';

const props = defineProps<{ config?: Record<string, unknown> }>();

const host = ref<HTMLElement | null>(null);
const error = ref('');

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default', flowchart: { htmlLabels: false } });
const instanceId = `diagram-view-${crypto.randomUUID()}`;
let renderSeq = 0;
watch([host, () => props.config?.code], async () => {
  const seq = ++renderSeq;
  const target = host.value;
  if (!target) return;
  error.value = '';
  target.replaceChildren();
  const code = typeof props.config?.code === 'string' ? props.config.code : '';
  if (!code.trim()) {
    target.textContent = '该流程图暂无内容';
    return;
  }
  try {
    const { svg } = await mermaid.render(`${instanceId}-${seq}`, code);
    if (seq === renderSeq) target.innerHTML = svg;
  } catch {
    if (seq === renderSeq) error.value = '流程图渲染失败，请检查 Mermaid 语法';
  }
}, { flush: 'post' });
onBeforeUnmount(() => { ++renderSeq; });
</script>

<template>
  <div class="diagram-viewer">
    <div v-if="error" class="diagram-viewer__error">{{ error }}</div>
    <div ref="host" class="diagram-viewer__host" />
  </div>
</template>

<style scoped>
.diagram-viewer { width: 100%; overflow: auto; }
.diagram-viewer__host { display: flex; justify-content: center; padding: 1rem 0; }
.diagram-viewer__host :deep(svg) { max-width: 100%; height: auto; }
.diagram-viewer__error { margin: .75rem 0; padding: .5rem .75rem; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; font-size: .82rem; }
</style>
