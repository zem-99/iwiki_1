<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { emptyTableConfig, parseTableConfig } from '@/types/table';
const props = defineProps<{ config?: Record<string, unknown>; content?: string }>();
const parsed = computed(() => emptyTableConfig(props.config) ? null : parseTableConfig(props.config));
const sheets = computed(() => parsed.value?.ok ? parsed.value.value.sheets : []);
const activeId = ref('');
const sheet = computed(() => sheets.value.find((item) => item.id === activeId.value) ?? sheets.value[0]);
watch(sheets, (items) => { if (!items.some((item) => item.id === activeId.value)) activeId.value = items[0]?.id ?? ''; });
</script>

<template>
  <section class="table-viewer" aria-label="表格文档">
    <template v-if="sheet">
      <div class="table-viewer__sheets" aria-label="工作表">
        <button v-for="item in sheets" :key="item.id" type="button" :aria-pressed="item.id === sheet.id" @click="activeId = item.id">{{ item.name }}</button>
      </div>
      <div class="table-viewer__scroll" tabindex="0" :aria-label="`${sheet.name}表格，可横向滚动`">
        <table>
          <caption>{{ sheet.name }} · {{ sheet.rows.length - 1 }} 行数据 × {{ sheet.rows[0].length }} 列</caption>
          <thead><tr><th v-for="(cell, index) in sheet.rows[0]" :key="index" scope="col">{{ cell || `列 ${index + 1}` }}</th></tr></thead>
          <tbody><tr v-for="(row, index) in sheet.rows.slice(1)" :key="index"><td v-for="(cell, column) in row" :key="column">{{ cell }}</td></tr></tbody>
        </table>
      </div>
      <p v-if="sheet.rows.length === 1" class="table-viewer__hint">暂无数据行。</p>
    </template>
    <template v-else>
      <p v-if="parsed && !parsed.ok" role="alert">{{ parsed.error }}</p>
      <p v-else class="table-viewer__hint">尚未创建表格。</p>
      <pre v-if="content?.trim()">{{ content }}</pre>
    </template>
  </section>
</template>

<style scoped>
.table-viewer { min-width: 0; max-width: 100%; }
.table-viewer__sheets { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: .75rem; }
.table-viewer button { border: 1px solid var(--sl-color-gray-300); border-radius: 5px; background: var(--sl-color-bg); color: var(--sl-color-text); font: inherit; font-size: .8125rem; padding: .4rem .75rem; cursor: pointer; }
.table-viewer button[aria-pressed="true"] { background: var(--sl-color-primary-10); border-color: var(--sl-color-primary); font-weight: 600; }
.table-viewer__scroll { overflow: auto; max-height: 70vh; }
.table-viewer table { border-collapse: collapse; min-width: 100%; width: max-content; font-size: .875rem; }
.table-viewer caption { text-align: left; color: var(--sl-color-text-secondary); padding: .5rem 0; }
.table-viewer th, .table-viewer td { border: 1px solid var(--sl-color-gray-200); padding: .55rem .75rem; min-width: 8rem; max-width: 24rem; white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; }
.table-viewer th { background: var(--sl-color-gray-100); }
.table-viewer__hint { color: var(--sl-color-text-secondary); }
.table-viewer pre { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
