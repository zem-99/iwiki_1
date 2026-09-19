<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import mermaid from 'mermaid';

const props = defineProps<{ modelValue?: Record<string, unknown> }>();
const emit = defineEmits<{ 'update:modelValue': [value: Record<string, unknown>] }>();

interface DiagramConfig {
  version: number;
  code: string;
}

const DEFAULT_CODE = `flowchart TD
    开始([开始]) --> 处理[处理数据]
    处理 --> 判断{是否有效?}
    判断 -- 是 --> 结束([结束])
    判断 -- 否 --> 处理`;

function readConfig(raw: Record<string, unknown> | undefined): DiagramConfig {
  const code = typeof raw?.code === 'string' ? raw.code : '';
  return { version: 1, code };
}

const code = ref(readConfig(props.modelValue).code);
const previewError = ref('');
const rendering = ref(false);
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let renderSeq = 0;
const host = ref<HTMLElement | null>(null);
const instanceId = `diagram-${crypto.randomUUID()}`;

mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default', flowchart: { htmlLabels: false } });

async function renderPreview() {
  const seq = ++renderSeq;
  const target = host.value;
  if (!target) return;
  target.replaceChildren();
  previewError.value = '';
  if (!code.value.trim()) { rendering.value = false; return; }
  rendering.value = true;
  try {
    const { svg } = await mermaid.render(`${instanceId}-${seq}`, code.value);
    if (seq !== renderSeq) return;
    target.innerHTML = svg;
    previewError.value = '';
  } catch (e) {
    if (seq !== renderSeq) return;
    previewError.value = e instanceof Error ? e.message.split('\n')[0] : '语法错误';
  } finally {
    if (seq === renderSeq) rendering.value = false;
  }
}

function onInput(value: string) {
  code.value = value;
  ++renderSeq;
  rendering.value = true;
  emit('update:modelValue', { version: 1, code: value });
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(renderPreview, 500);
}

watch(
  () => props.modelValue,
  (raw) => {
    const next = readConfig(raw).code;
    if (next !== code.value) {
      code.value = next;
      void renderPreview();
    }
  },
  { deep: false }
);

const TEMPLATES: { name: string; code: string }[] = [
  {
    name: '流程图',
    code: DEFAULT_CODE,
  },
  {
    name: '时序图',
    code: `sequenceDiagram
    用户->>前端: 提交表单
    前端->>服务端: POST /api/submit
    服务端-->>前端: 200 OK
    前端-->>用户: 提示成功`,
  },
  {
    name: '状态图',
    code: `stateDiagram-v2
    [*] --> 草稿
    草稿 --> 审核中: 提交
    审核中 --> 已发布: 通过
    审核中 --> 草稿: 驳回
    已发布 --> [*]`,
  },
  {
    name: '甘特图',
    code: `gantt
    title 项目排期
    dateFormat YYYY-MM-DD
    section 设计
    需求梳理 :a1, 2026-09-01, 7d
    原型设计 :a2, after a1, 5d
    section 开发
    接口开发 :b1, after a2, 10d`,
  },
];

function useTemplate(code: string) {
  onInput(code);
  void nextTick(renderPreview);
}

function download(blob: Blob, ext: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `diagram-${Date.now()}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportSvg() {
  const svg = host.value?.querySelector('svg');
  if (!svg) return;
  const source = new XMLSerializer().serializeToString(svg);
  download(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }), 'svg');
}

async function exportPng() {
  try {
    await downloadPng();
  } catch (e) {
    window.alert(e instanceof Error ? e.message : 'PNG 导出失败');
  }
}

async function downloadPng() {
  const svg = host.value?.querySelector('svg');
  if (!svg) return;
  const rect = svg.getBoundingClientRect();
  const scale = 2;
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  const source = new XMLSerializer().serializeToString(copy);
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG 渲染失败'));
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => {
    if (blob) download(blob, 'png');
  }, 'image/png');
}

onMounted(() => { void renderPreview(); });
onBeforeUnmount(() => {
  ++renderSeq;
  if (renderTimer) clearTimeout(renderTimer);
});
</script>

<template>
  <div class="diagram-editor">
    <aside class="diagram-editor__tools">
      <strong>模板</strong>
      <button v-for="t in TEMPLATES" :key="t.name" type="button" @click="useTemplate(t.code)">{{ t.name }}</button>
      <strong class="diagram-editor__gap">导出</strong>
      <button type="button" :disabled="rendering || !!previewError || !code.trim()" @click="exportSvg">导出 SVG</button>
      <button type="button" :disabled="rendering || !!previewError || !code.trim()" @click="exportPng">导出 PNG</button>
    </aside>
    <div class="diagram-editor__code">
      <textarea
        :value="code"
        spellcheck="false"
        aria-label="Mermaid 源码"
        placeholder="输入 Mermaid 语法，例如 flowchart TD"
        @input="onInput(($event.target as HTMLTextAreaElement).value)"
      />
    </div>
    <div class="diagram-editor__preview">
      <div v-if="previewError" class="diagram-editor__error">语法错误：{{ previewError }}</div>
      <div ref="host" class="diagram-editor__host" />
    </div>
  </div>
</template>

<style scoped>
.diagram-editor { display: flex; min-height: 0; height: 100%; background: #fff; }
.diagram-editor__tools { display: flex; flex-direction: column; gap: .35rem; width: 8.5rem; flex: 0 0 8.5rem; padding: 1rem .75rem; border-right: 1px solid #dbe2ea; background: #fff; overflow: auto; }
.diagram-editor__tools strong { font-size: .75rem; color: #475569; }
.diagram-editor__gap { margin-top: .6rem; }
.diagram-editor__tools button { padding: .4rem .5rem; border: 1px solid #dbe2ea; border-radius: 5px; background: #fff; text-align: left; font: inherit; font-size: .75rem; cursor: pointer; }
.diagram-editor__tools button:hover:not(:disabled) { border-color: #6366f1; background: #eef2ff; }
.diagram-editor__tools button:disabled { opacity: .5; cursor: not-allowed; }
.diagram-editor__code { flex: 1 1 40%; min-width: 0; display: flex; border-right: 1px solid #e5e7eb; }
.diagram-editor__code textarea { flex: 1; min-height: 0; padding: 1rem; border: 0; outline: none; resize: none; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .8rem; line-height: 1.6; color: #1f2937; background: #f8fafc; }
.diagram-editor__preview { flex: 1 1 60%; min-width: 0; overflow: auto; padding: 1.5rem; position: relative; }
.diagram-editor__host { display: flex; align-items: center; justify-content: center; min-height: 100%; }
.diagram-editor__host :deep(svg) { max-width: 100%; height: auto; }
.diagram-editor__error { position: sticky; top: 0; margin-bottom: .75rem; padding: .5rem .75rem; border-radius: 6px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; font-size: .78rem; }
</style>
