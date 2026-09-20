<script setup lang="ts">
import { computed, ref } from 'vue';
import type { CanvasConfig, CanvasElement, CanvasElementKind } from '@/types/canvas';

const props = defineProps<{ modelValue?: Record<string, unknown> }>();
const emit = defineEmits<{ 'update:modelValue': [value: Record<string, unknown>] }>();

const config = computed<CanvasConfig>(() => {
  const raw = props.modelValue as Partial<CanvasConfig> | undefined;
  return {
    version: 1,
    pageSize: raw?.pageSize ?? { width: 794, height: 1123 },
    grid: raw?.grid ?? 8,
    elements: Array.isArray(raw?.elements) ? raw.elements as CanvasElement[] : [],
  };
});
const selectedId = ref<string | null>(null);
const dragging = ref<{ id: string; dx: number; dy: number } | null>(null);

function update(elements: CanvasElement[]) {
  emit('update:modelValue', { ...config.value, elements });
}

function add(kind: CanvasElementKind) {
  const id = `canvas-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const defaults: Record<CanvasElementKind, Partial<CanvasElement>> = {
    text: { width: 320, height: 80, content: '', fontSize: 18, fontWeight: 500 },
    image: { width: 180, height: 120, content: '图片占位' },
    shape: { width: 180, height: 100, color: '#e0e7ff' },
    divider: { width: 320, height: 2, color: '#cbd5e1' },
    icon: { width: 64, height: 64, content: '✦' },
    skill: { width: 240, height: 36, content: '技能名称 · 80%' },
  };
  const el: CanvasElement = {
    id,
    kind,
    x: 48,
    y: 48 + config.value.elements.length * 24,
    z: config.value.elements.length + 1,
    ...defaults[kind],
  } as CanvasElement;
  selectedId.value = id;
  update([...config.value.elements, el]);
}

function startDrag(event: PointerEvent, el: CanvasElement) {
  selectedId.value = el.id;
  dragging.value = { id: el.id, dx: event.clientX - el.x, dy: event.clientY - el.y };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function moveDrag(event: PointerEvent) {
  if (!dragging.value) return;
  const grid = config.value.grid;
  const elements = config.value.elements.map((el) => {
    if (el.id !== dragging.value?.id) return el;
    return {
      ...el,
      x: Math.max(0, Math.round((event.clientX - dragging.value.dx) / grid) * grid),
      y: Math.max(0, Math.round((event.clientY - dragging.value.dy) / grid) * grid),
    };
  });
  update(elements);
}

function stopDrag() {
  dragging.value = null;
}

function updateText(el: CanvasElement, value: string) {
  update(config.value.elements.map((item) => item.id === el.id ? { ...item, content: value } : item));
}
</script>

<template>
  <div class="canvas-editor">
    <aside class="canvas-editor__tools">
      <strong>组件</strong>
      <button type="button" @click="add('text')">文本</button>
      <button type="button" @click="add('image')">图片</button>
      <button type="button" @click="add('shape')">形状</button>
      <button type="button" @click="add('divider')">分割线</button>
      <button type="button" @click="add('icon')">图标</button>
      <button type="button" @click="add('skill')">技能条</button>
    </aside>
    <div class="canvas-editor__viewport">
      <div
        class="canvas-editor__page"
        :style="{ width: `${config.pageSize.width}px`, height: `${config.pageSize.height}px` }"
        @pointermove="moveDrag"
        @pointerup="stopDrag"
        @pointercancel="stopDrag"
      >
        <div
          v-for="el in config.elements"
          :key="el.id"
          class="canvas-editor__element"
          :class="[`canvas-editor__element--${el.kind}`, { 'canvas-editor__element--selected': selectedId === el.id }]"
          :style="{ left: `${el.x}px`, top: `${el.y}px`, width: `${el.width}px`, height: `${el.height}px`, zIndex: el.z, color: el.color, fontSize: `${el.fontSize ?? 14}px`, fontWeight: el.fontWeight ?? 400 }"
          @pointerdown.stop="startDrag($event, el)"
        >
          <textarea
            v-if="el.kind === 'text'"
            :value="el.content"
            placeholder="输入文字"
            @input="updateText(el, ($event.target as HTMLTextAreaElement).value)"
          />
          <span v-else>{{ el.content }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.canvas-editor { display: flex; min-height: 0; height: 100%; background: #f1f5f9; }
.canvas-editor__tools { display: flex; flex-direction: column; gap: .35rem; width: 8rem; flex: 0 0 8rem; padding: 1rem .75rem; border-right: 1px solid #dbe2ea; background: #fff; }
.canvas-editor__tools strong { margin-bottom: .35rem; font-size: .75rem; color: #475569; }
.canvas-editor__tools button { padding: .45rem .55rem; border: 1px solid #dbe2ea; border-radius: 5px; background: #fff; text-align: left; font: inherit; font-size: .75rem; cursor: pointer; }
.canvas-editor__tools button:hover { border-color: #6366f1; background: #eef2ff; }
.canvas-editor__viewport { flex: 1; min-width: 0; overflow: auto; padding: 2rem; }
.canvas-editor__page { position: relative; margin: 0 auto; background: #fff; box-shadow: 0 8px 30px rgb(15 23 42 / 12%); background-image: linear-gradient(#f1f5f9 1px, transparent 1px), linear-gradient(90deg, #f1f5f9 1px, transparent 1px); background-size: 8px 8px; }
.canvas-editor__element { position: absolute; display: flex; align-items: center; overflow: hidden; padding: .4rem; border: 1px solid transparent; cursor: move; user-select: none; }
.canvas-editor__element--selected { border-color: #6366f1; outline: 2px solid rgb(99 102 241 / 15%); }
.canvas-editor__element--text { align-items: flex-start; }
.canvas-editor__element--text textarea { width: 100%; height: 100%; resize: none; border: 0; outline: 0; background: transparent; font: inherit; }
.canvas-editor__element--text textarea::placeholder { color: #b6bec9; }
.canvas-editor__element--image { justify-content: center; background: #e2e8f0; color: #64748b; }
.canvas-editor__element--shape { border-radius: 8px; background: #e0e7ff; }
.canvas-editor__element--divider { padding: 0; background: #cbd5e1; }
.canvas-editor__element--icon { justify-content: center; font-size: 2rem; }
.canvas-editor__element--skill { border-radius: 4px; background: #dbeafe; color: #1d4ed8; }
</style>
