<script setup lang="ts">
import { computed, ref } from 'vue';
import type { SlidesConfig, Slide } from '@/types/slides';
const props = defineProps<{ config?: Record<string, unknown> }>();
const index = ref(0);
const slides = computed<Slide[]>(() => Array.isArray(props.config?.slides) ? props.config!.slides as Slide[] : []);
</script>
<template><div v-if="slides.length" class="slides-viewer"><article class="slides-viewer__slide"><h1>{{ slides[index]?.title }}</h1><div class="slides-viewer__body">{{ slides[index]?.body }}</div><p v-if="slides[index]?.notes" class="slides-viewer__notes">演讲备注：{{ slides[index]?.notes }}</p></article><nav><button v-for="(_,i) in slides" :key="i" :class="{active:i===index}" @click="index=i">{{ i+1 }}</button></nav></div><p v-else class="slides-viewer__empty">暂无页面</p></template>
<style scoped>.slides-viewer{max-width:1000px;margin:auto}.slides-viewer__slide{min-height:520px;padding:clamp(1.5rem,8vw,6rem);background:#fff;border:1px solid var(--iwiki-border);box-shadow:0 12px 35px #0f172a14}.slides-viewer h1{font-size:clamp(1.5rem,4vw,3rem)}.slides-viewer__body{white-space:pre-wrap;font-size:1.15rem;line-height:1.9}.slides-viewer__notes{margin-top:3rem;color:var(--iwiki-muted-fg);font-size:.85rem}.slides-viewer nav{display:flex;gap:.35rem;justify-content:center;margin:1rem}.slides-viewer nav button{min-width:2rem;border:1px solid var(--iwiki-border);background:var(--iwiki-card);border-radius:4px;padding:.35rem}.slides-viewer nav button.active{background:var(--iwiki-primary);color:#fff}.slides-viewer__empty{color:var(--iwiki-muted-fg)}@media print{.slides-viewer nav,.slides-viewer__notes{display:none}.slides-viewer__slide{box-shadow:none;page-break-after:always}}</style>
