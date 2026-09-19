<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { createTableSheet, emptyTableConfig, parseTableConfig, parseTableTsv, sortTableRows, tableToMarkdown, TABLE_LIMITS, type TableConfig } from '@/types/table';

const props = defineProps<{ modelValue?: Record<string, unknown>; content?: string }>();
const emit = defineEmits<{
  'update:modelValue': [value: Record<string, unknown>];
  'update:content': [value: string];
}>();
const config = ref<TableConfig | null>(null);
const parseError = ref('');
const message = ref('');
const activeId = ref('');
const selectedRow = ref(0);
const selectedColumn = ref(0);
const sheet = computed(() => config.value?.sheets.find((item) => item.id === activeId.value) ?? config.value?.sheets[0]);
watch(() => props.modelValue, (raw) => {
  if (emptyTableConfig(raw)) { config.value = null; parseError.value = ''; return; }
  const result = parseTableConfig(raw);
  config.value = result.ok ? result.value : null;
  parseError.value = result.ok ? '' : result.error;
  if (result.ok && !result.value.sheets.some((item) => item.id === activeId.value)) activeId.value = result.value.sheets[0].id;
  selectedRow.value = Math.min(selectedRow.value, (sheet.value?.rows.length ?? 1) - 1);
  selectedColumn.value = Math.min(selectedColumn.value, (sheet.value?.rows[0].length ?? 1) - 1);
}, { immediate: true });

function commit(next: TableConfig): boolean {
  const parsed = parseTableConfig(next);
  if (!parsed.ok) { message.value = parsed.error; return false; }
  config.value = parsed.value;
  message.value = '';
  emit('update:modelValue', { ...parsed.value });
  emit('update:content', tableToMarkdown(parsed.value));
  return true;
}
function initialize() {
  if (props.content?.trim() && !window.confirm('创建表格将替换现有正文。请先复制下方原文留存，是否继续？')) return;
  const first = createTableSheet();
  activeId.value = first.id;
  commit({ version: 1, sheets: [first] });
}
function changeSheet(id: string) {
  activeId.value = id; selectedRow.value = 0; selectedColumn.value = 0; message.value = '';
}
function mutate(change: (rows: string[][]) => void): boolean {
  if (!config.value || !sheet.value) return false;
  const next: TableConfig = { version: 1, sheets: config.value.sheets.map((item) => ({ ...item, rows: item.rows.map((row) => [...row]) })) };
  change(next.sheets.find((item) => item.id === sheet.value!.id)!.rows);
  return commit(next);
}
function editCell(event: Event, row: number, column: number) {
  const input = event.target as HTMLTextAreaElement;
  const previous = sheet.value?.rows[row][column] ?? '';
  if (!mutate((rows) => { rows[row][column] = input.value; })) input.value = previous;
}
function addRow() { mutate((rows) => rows.push(rows[0].map(() => ''))); }
function addColumn() { mutate((rows) => rows.forEach((row, index) => row.push(index ? '' : `列 ${row.length + 1}`))); }
function deleteRow() {
  if (!sheet.value || selectedRow.value === 0) return;
  if (!window.confirm(`删除第 ${selectedRow.value} 行数据？`)) return;
  if (mutate((rows) => rows.splice(selectedRow.value, 1))) selectedRow.value = 0;
}
function deleteColumn() {
  if (!sheet.value || sheet.value.rows[0].length <= 1) return;
  if (!window.confirm(`删除第 ${selectedColumn.value + 1} 列及其全部数据？`)) return;
  if (mutate((rows) => rows.forEach((row) => row.splice(selectedColumn.value, 1)))) selectedColumn.value = 0;
}
function sort(descending: boolean) {
  mutate((rows) => rows.splice(0, rows.length, ...sortTableRows(rows, selectedColumn.value, descending)));
  selectedRow.value = 0;
}
function addSheet() {
  if (!config.value) return;
  let number = 1;
  while (config.value.sheets.some((item) => item.name === `工作表 ${number}`)) number++;
  const added = createTableSheet(`工作表 ${number}`);
  if (commit({ ...config.value, sheets: [...config.value.sheets, added] })) changeSheet(added.id);
}
function renameSheet() {
  if (!sheet.value || !config.value) return;
  const name = window.prompt('工作表名称（最多 80 字，不可重复）', sheet.value.name);
  if (name === null) return;
  commit({ ...config.value, sheets: config.value.sheets.map((item) => item.id === sheet.value!.id ? { ...item, name: name.trim() } : item) });
}
function deleteSheet() {
  if (!sheet.value || !config.value || config.value.sheets.length <= 1) return;
  if (!window.confirm(`删除工作表「${sheet.value.name}」及其中全部数据？`)) return;
  const next = { ...config.value, sheets: config.value.sheets.filter((item) => item.id !== sheet.value!.id) };
  if (commit(next)) changeSheet(next.sheets[0].id);
}
function paste(event: ClipboardEvent, row: number, column: number) {
  const text = event.clipboardData?.getData('text/plain');
  if (text == null) return;
  if (!text.includes('\t') && !/[\r\n]/.test(text)) {
    const input = event.target as HTMLTextAreaElement;
    if (input.value.length - (input.selectionEnd - input.selectionStart) + text.length > TABLE_LIMITS.cellLength) {
      event.preventDefault();
      message.value = '粘贴后的单元格超过 10000 字，未修改表格。';
    }
    return;
  }
  event.preventDefault();
  try {
    const pasted = parseTableTsv(text);
    const width = Math.max(...pasted.map((item) => item.length)) + column;
    if (width > TABLE_LIMITS.columns || row + pasted.length > TABLE_LIMITS.rows) throw new Error('粘贴范围超过每表 501 行（含表头）、40 列的上限。');
    mutate((rows) => {
      const columns = Math.max(width, rows[0].length);
      while (rows.length < row + pasted.length) rows.push(Array(columns).fill(''));
      rows.forEach((item) => { while (item.length < columns) item.push(''); });
      pasted.forEach((item, r) => item.forEach((value, c) => { rows[row + r][column + c] = value; }));
    });
  } catch (error) { message.value = error instanceof Error ? error.message : '粘贴失败，未修改表格。'; }
}
</script>

<template>
  <section class="table-editor" aria-label="表格编辑器">
    <template v-if="config && sheet">
      <div class="table-editor__toolbar" aria-label="表格操作">
        <button type="button" :disabled="sheet.rows.length >= TABLE_LIMITS.rows" @click="addRow">添加行</button>
        <button type="button" :disabled="selectedRow === 0" @click="deleteRow">删除所选行</button>
        <button type="button" :disabled="sheet.rows[0].length >= TABLE_LIMITS.columns" @click="addColumn">添加列</button>
        <button type="button" :disabled="sheet.rows[0].length <= 1" @click="deleteColumn">删除所选列</button>
        <label>排序列 <select v-model.number="selectedColumn" aria-label="排序列"><option v-for="(heading, index) in sheet.rows[0]" :key="index" :value="index">{{ index + 1 }} · {{ heading || '未命名' }}</option></select></label>
        <button type="button" @click="sort(false)">升序</button>
        <button type="button" @click="sort(true)">降序</button>
      </div>
      <p class="table-editor__hint">首行为表头；排序移动整行并保留表头。点击单元格选中行列，可粘贴 Excel / Sheets 的多行多列数据（覆盖粘贴范围）。</p>
      <p v-if="message" role="alert" class="table-editor__error">{{ message }}</p>
      <div class="table-editor__scroll">
        <table>
          <caption>{{ sheet.name }} · {{ sheet.rows.length - 1 }} 行数据 × {{ sheet.rows[0].length }} 列</caption>
          <tbody>
            <tr v-for="(row, rowIndex) in sheet.rows" :key="rowIndex" :class="{ 'table-editor__header': rowIndex === 0 }">
              <th scope="row" :class="{ selected: selectedRow === rowIndex }">{{ rowIndex === 0 ? '表头' : rowIndex }}</th>
              <td v-for="(cell, columnIndex) in row" :key="columnIndex" :class="{ selected: selectedRow === rowIndex && selectedColumn === columnIndex }">
                <textarea :value="cell" rows="1" :maxlength="TABLE_LIMITS.cellLength" :aria-label="`${sheet.name}，${rowIndex === 0 ? '表头' : `第 ${rowIndex} 行`}，第 ${columnIndex + 1} 列`" @focus="selectedRow = rowIndex; selectedColumn = columnIndex" @input="editCell($event, rowIndex, columnIndex)" @paste="paste($event, rowIndex, columnIndex)" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-editor__sheets" aria-label="工作表">
        <button v-for="item in config.sheets" :key="item.id" type="button" :aria-pressed="item.id === sheet.id" @click="changeSheet(item.id)">{{ item.name }}</button>
        <button type="button" :disabled="config.sheets.length >= TABLE_LIMITS.sheets" @click="addSheet">＋ 工作表</button>
        <button type="button" @click="renameSheet">重命名</button>
        <button type="button" :disabled="config.sheets.length <= 1" @click="deleteSheet">删除工作表</button>
      </div>
    </template>
    <div v-else class="table-editor__empty">
      <p v-if="parseError" role="alert" class="table-editor__error">{{ parseError }} 当前禁止编辑，以免覆盖原始数据。</p>
      <template v-else><h3>多工作表</h3><p>编辑单元格、增删行列、排序与粘贴表格数据。</p><button type="button" @click="initialize">创建表格</button></template>
      <p v-if="content?.trim()">现有正文（创建表格前请留存）</p>
      <pre v-if="content?.trim()">{{ content }}</pre>
    </div>
  </section>
</template>

<style scoped>
.table-editor { display: flex; flex-direction: column; height: 100%; color: var(--sl-color-text); background: var(--sl-color-bg); }
.table-editor__toolbar, .table-editor__sheets { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; padding: .75rem; flex-shrink: 0; }
.table-editor button, .table-editor select { padding: .35rem .6rem; border: 1px solid var(--sl-color-gray-300); border-radius: 5px; background: var(--sl-color-bg); color: inherit; font: inherit; font-size: .8rem; }
.table-editor button { cursor: pointer; }
.table-editor button:disabled { opacity: .45; cursor: not-allowed; }
.table-editor button[aria-pressed="true"] { background: var(--sl-color-primary-10); border-color: var(--sl-color-primary); font-weight: 600; }
.table-editor__hint { margin: 0; padding: 0 .75rem .6rem; font-size: .75rem; color: var(--sl-color-text-secondary); }
.table-editor__scroll { overflow: auto; flex: 1; min-height: 0; border-block: 1px solid var(--sl-color-gray-200); }
.table-editor table { border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%; font-size: .8125rem; }
.table-editor caption { padding: .5rem; text-align: left; color: var(--sl-color-text-secondary); }
.table-editor th, .table-editor td { border-right: 1px solid var(--sl-color-gray-200); border-bottom: 1px solid var(--sl-color-gray-200); padding: 0; }
.table-editor th { min-width: 3.5rem; background: var(--sl-color-gray-100); }
.table-editor td { width: 180px; min-width: 150px; }
.table-editor textarea { display: block; box-sizing: border-box; width: 100%; min-height: 2.4rem; padding: .55rem; border: 0; resize: vertical; font: inherit; color: inherit; background: transparent; }
.table-editor textarea:focus { outline: 2px solid var(--sl-color-primary); outline-offset: -2px; }
.table-editor__header { background: var(--sl-color-gray-100); font-weight: 600; position: sticky; top: 0; z-index: 1; }
.table-editor .selected { background: var(--sl-color-primary-10); }
.table-editor__error { color: var(--sl-color-red-700); padding: .5rem .75rem; margin: 0; }
.table-editor__empty { overflow: auto; padding: 2rem; }
.table-editor pre { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
