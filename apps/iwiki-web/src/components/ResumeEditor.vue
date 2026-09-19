<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '@/services/api';
import {
  CONTACT_KINDS,
  emptyEntry,
  newId,
  parseResumeConfig,
  type ResumeConfig,
  type ResumeContactKind,
  type ResumeItemType,
  type ResumeTemplate,
} from '@/types/resume';

const props = defineProps<{ modelValue?: Record<string, unknown> }>();
const emit = defineEmits<{ 'update:modelValue': [value: Record<string, unknown>] }>();

/**
 * 表单按文档顺序自上而下排列，与右侧/发布后的排版一致：
 * 姓名 → 联系方式 → 每个分区（含条目）。不再用一层层带边框的卡片包起来。
 */
const config = computed(() => parseResumeConfig(props.modelValue));

function update(patch: Partial<ResumeConfig>) {
  emit('update:modelValue', { ...config.value, ...patch });
}
function sections() {
  return config.value.sections.map((section) => ({ ...section }));
}
function patchSection(index: number, patch: Partial<ResumeConfig['sections'][number]>) {
  update({ sections: sections().map((section, i) => (i === index ? { ...section, ...patch } : section)) });
}
function addSection() {
  update({ sections: [...sections(), { id: newId('sec'), title: '新分区', items: [emptyEntry('item')] }] });
}
function removeSection(index: number) {
  if (config.value.sections.length <= 1) return;
  update({ sections: sections().filter((_, i) => i !== index) });
}
function moveSection(index: number, delta: number) {
  const list = sections();
  const target = index + delta;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target], list[index]];
  update({ sections: list });
}

function patchItem(sectionIndex: number, itemIndex: number, patch: Record<string, string>) {
  patchSection(sectionIndex, {
    items: sections()[sectionIndex].items.map((item, i) => (i === itemIndex ? { ...item, ...patch } : item)),
  });
}
function addItem(sectionIndex: number, type: ResumeItemType) {
  patchSection(sectionIndex, { items: [...sections()[sectionIndex].items, emptyEntry(type)] });
}
function removeItem(sectionIndex: number, itemIndex: number) {
  patchSection(sectionIndex, { items: sections()[sectionIndex].items.filter((_, i) => i !== itemIndex) });
}
function moveItem(sectionIndex: number, itemIndex: number, delta: number) {
  const items = [...sections()[sectionIndex].items];
  const target = itemIndex + delta;
  if (target < 0 || target >= items.length) return;
  [items[itemIndex], items[target]] = [items[target], items[itemIndex]];
  patchSection(sectionIndex, { items });
}

function patchContact(index: number, patch: Record<string, string>) {
  update({ contacts: config.value.contacts.map((contact, i) => (i === index ? { ...contact, ...patch } : contact)) });
}
function addContact() {
  update({ contacts: [...config.value.contacts, { id: newId('c'), kind: 'link', text: '' }] });
}
function removeContact(index: number) {
  update({ contacts: config.value.contacts.filter((_, i) => i !== index) });
}

/** 导出 PDF：用打印管线，浏览器会把中文字体子集嵌进 PDF */
function exportPdf() {
  window.print();
}

/* ---------- 照片：抬头右上角 ---------- */
const photoInput = ref<HTMLInputElement | null>(null);
const photoUploading = ref(false);
const photoError = ref('');

function pickPhoto() {
  photoError.value = '';
  photoInput.value?.click();
}

async function onPhotoChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    photoError.value = '请选择图片文件';
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    photoError.value = '图片请不要超过 5MB';
    return;
  }
  photoUploading.value = true;
  try {
    const uploaded = await api.uploadImage(file);
    update({ profile: { ...config.value.profile, photoUrl: uploaded.url } });
  } catch (e) {
    photoError.value = e instanceof Error ? e.message : '上传失败';
  } finally {
    photoUploading.value = false;
  }
}

function clearPhoto() {
  update({ profile: { name: config.value.profile.name } });
}
</script>

<template>
  <div class="resume-edit">
    <div class="resume-edit__bar">
      <label class="resume-edit__layout">
        版式
        <select
          :value="config.template"
          @change="update({ template: ($event.target as HTMLSelectElement).value as ResumeTemplate })"
        >
          <option value="single">单栏</option>
          <option value="double">双栏</option>
          <option value="academic">学术</option>
        </select>
      </label>
      <span class="resume-edit__hint">切换版式不会改变内容</span>
      <button type="button" class="resume-edit__export" @click="exportPdf">导出 A4 PDF</button>
    </div>

    <div class="resume-edit__body">
      <div class="resume-edit__head">
        <input
          class="resume-edit__name"
          :value="config.profile.name"
          placeholder="姓名"
          @input="update({ profile: { ...config.profile, name: ($event.target as HTMLInputElement).value } })"
        />
        <div class="resume-edit__photo">
          <img v-if="config.profile.photoUrl" :src="config.profile.photoUrl" alt="简历照片" />
          <div v-else class="resume-edit__photo-empty">照片</div>
          <div class="resume-edit__photo-actions">
            <button type="button" :disabled="photoUploading" @click="pickPhoto">
              {{ photoUploading ? '上传中…' : config.profile.photoUrl ? '更换' : '上传照片' }}
            </button>
            <button v-if="config.profile.photoUrl" type="button" @click="clearPhoto">移除</button>
          </div>
          <input ref="photoInput" type="file" accept="image/*" class="resume-edit__photo-input" @change="onPhotoChange" />
        </div>
      </div>
      <p v-if="photoError" class="resume-edit__photo-error" role="alert">{{ photoError }}</p>

      <!-- 联系方式：图标类型 + 显示文本 + 可点击地址 -->
      <ul class="resume-edit__contacts">
        <li v-for="(contact, index) in config.contacts" :key="contact.id">
          <select
            class="resume-edit__kind"
            :value="contact.kind"
            aria-label="联系方式类型"
            @change="patchContact(index, { kind: ($event.target as HTMLSelectElement).value as ResumeContactKind })"
          >
            <option v-for="item in CONTACT_KINDS" :key="item.kind" :value="item.kind">{{ item.label }}</option>
          </select>
          <input
            class="resume-edit__text"
            :value="contact.text"
            placeholder="显示文本，如 me@example.com"
            @input="patchContact(index, { text: ($event.target as HTMLInputElement).value })"
          />
          <input
            class="resume-edit__text"
            :value="contact.href ?? ''"
            placeholder="链接地址（可留空）"
            @input="patchContact(index, { href: ($event.target as HTMLInputElement).value })"
          />
          <button type="button" class="resume-edit__icon-btn" title="删除" @click="removeContact(index)">×</button>
        </li>
      </ul>
      <button v-if="config.contacts.length < 8" type="button" class="resume-edit__add" @click="addContact">＋ 联系方式</button>

      <!-- 分区：标题 + 条目，顺序即文档顺序 -->
      <section v-for="(section, sectionIndex) in config.sections" :key="section.id" class="resume-edit__section">
        <div class="resume-edit__section-head">
          <input
            class="resume-edit__section-title"
            :value="section.title"
            placeholder="分区标题，如 Education"
            @input="patchSection(sectionIndex, { title: ($event.target as HTMLInputElement).value })"
          />
          <button type="button" class="resume-edit__icon-btn" title="上移" :disabled="sectionIndex === 0" @click="moveSection(sectionIndex, -1)">↑</button>
          <button type="button" class="resume-edit__icon-btn" title="下移" :disabled="sectionIndex === config.sections.length - 1" @click="moveSection(sectionIndex, 1)">↓</button>
          <button type="button" class="resume-edit__icon-btn" title="删除分区" :disabled="config.sections.length <= 1" @click="removeSection(sectionIndex)">×</button>
        </div>

        <div v-for="(entry, itemIndex) in section.items" :key="entry.id" class="resume-edit__item">
          <!-- item：机构 / 学位 / 专业 / 时间 -->
          <template v-if="entry.type === 'item'">
            <div class="resume-edit__row">
              <input :value="entry.title" placeholder="机构 / 项目名" @input="patchItem(sectionIndex, itemIndex, { title: ($event.target as HTMLInputElement).value })" />
              <input :value="entry.subtitle" placeholder="学位 / 角色" @input="patchItem(sectionIndex, itemIndex, { subtitle: ($event.target as HTMLInputElement).value })" />
            </div>
            <div class="resume-edit__row">
              <input :value="entry.detail" placeholder="专业 / 方向" @input="patchItem(sectionIndex, itemIndex, { detail: ($event.target as HTMLInputElement).value })" />
              <input :value="entry.period" placeholder="时间，如 2024.09 -- 2027.07" @input="patchItem(sectionIndex, itemIndex, { period: ($event.target as HTMLInputElement).value })" />
            </div>
          </template>

          <!-- desc：标签 + 内容 -->
          <template v-else-if="entry.type === 'desc'">
            <div class="resume-edit__row">
              <input :value="entry.title" placeholder="标签，如 Programming Languages" @input="patchItem(sectionIndex, itemIndex, { title: ($event.target as HTMLInputElement).value })" />
            </div>
            <textarea :value="entry.text" rows="2" placeholder="内容" @input="patchItem(sectionIndex, itemIndex, { text: ($event.target as HTMLTextAreaElement).value })" />
          </template>

          <!-- 自由条目 -->
          <template v-else>
            <textarea :value="entry.text" rows="2" placeholder="这一条的内容" @input="patchItem(sectionIndex, itemIndex, { text: ($event.target as HTMLTextAreaElement).value })" />
          </template>

          <div class="resume-edit__item-actions">
            <button type="button" class="resume-edit__icon-btn" title="上移" :disabled="itemIndex === 0" @click="moveItem(sectionIndex, itemIndex, -1)">↑</button>
            <button type="button" class="resume-edit__icon-btn" title="下移" :disabled="itemIndex === section.items.length - 1" @click="moveItem(sectionIndex, itemIndex, 1)">↓</button>
            <button type="button" class="resume-edit__icon-btn" title="删除" @click="removeItem(sectionIndex, itemIndex)">×</button>
          </div>
        </div>

        <div class="resume-edit__add-row">
          <button type="button" class="resume-edit__add" @click="addItem(sectionIndex, 'item')">＋ 条目（机构 / 学位 / 时间）</button>
          <button type="button" class="resume-edit__add" @click="addItem(sectionIndex, 'desc')">＋ 要点（标签：内容）</button>
          <button type="button" class="resume-edit__add" @click="addItem(sectionIndex, 'bullet')">＋ 自由条目</button>
        </div>
      </section>

      <button type="button" class="resume-edit__add resume-edit__add--section" @click="addSection">＋ 新分区</button>
    </div>
  </div>
</template>

<style scoped>
.resume-edit { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--iwiki-bg, #f7f8fa); }
.resume-edit__bar {
  display: flex; align-items: center; gap: .75rem; flex-shrink: 0;
  padding: .5rem .9rem; background: var(--iwiki-card, #fff);
  border-bottom: 1px solid var(--iwiki-border-subtle, #e5e7eb);
}
.resume-edit__layout { display: inline-flex; align-items: center; gap: .35rem; font-size: .8rem; }
.resume-edit__hint { color: var(--iwiki-muted-fg); font-size: .75rem; }
.resume-edit__export {
  margin-left: auto; padding: .35rem .7rem;
  border: 1px solid var(--iwiki-primary); border-radius: 5px;
  background: var(--iwiki-primary); color: #fff; font: inherit; font-size: .78rem; cursor: pointer;
}
.resume-edit__body {
  flex: 1; min-height: 0; overflow: auto;
  width: 100%; max-width: 720px; margin: 0 auto;
  padding: 1.25rem 1.5rem 3rem;
  background: #fff;
}
.resume-edit__body input, .resume-edit__body textarea, .resume-edit__kind {
  width: 100%; box-sizing: border-box; padding: .4rem .5rem;
  border: 1px solid transparent; border-radius: 4px;
  background: transparent; color: inherit; font: inherit; font-size: .82rem;
}
.resume-edit__body input:hover, .resume-edit__body textarea:hover { border-color: var(--iwiki-border-subtle, #e5e7eb); }
.resume-edit__body input:focus, .resume-edit__body textarea:focus {
  outline: none; border-color: var(--iwiki-primary); background: #fff;
}
.resume-edit__body textarea { resize: vertical; line-height: 1.5; }

.resume-edit__head { position: relative; display: flex; align-items: flex-start; gap: 1rem; margin-bottom: .5rem; }
.resume-edit__name { flex: 1; font-size: 1.6rem !important; font-weight: 700 !important; text-align: center; padding-top: 1rem !important; }
.resume-edit__photo { flex: 0 0 6rem; display: flex; flex-direction: column; align-items: center; gap: .3rem; }
.resume-edit__photo img { width: 5rem; height: 6.5rem; object-fit: cover; border: 1px solid var(--iwiki-border-subtle, #e5e7eb); border-radius: 3px; }
.resume-edit__photo-empty {
  width: 5rem; height: 6.5rem; display: grid; place-items: center;
  border: 1px dashed var(--iwiki-border-subtle, #d7dbe2); border-radius: 3px;
  color: var(--iwiki-muted-fg); font-size: .75rem;
}
.resume-edit__photo-actions { display: flex; gap: .25rem; }
.resume-edit__photo-actions button {
  padding: .15rem .45rem; border: 1px solid var(--iwiki-border-subtle, #e5e7eb); border-radius: 4px;
  background: #fff; color: var(--iwiki-muted-fg); font: inherit; font-size: .7rem; cursor: pointer;
}
.resume-edit__photo-actions button:hover:not(:disabled) { border-color: var(--iwiki-primary); color: var(--iwiki-primary); }
.resume-edit__photo-input { display: none; }
.resume-edit__photo-error { margin: 0 0 .5rem; color: #b42318; font-size: .75rem; text-align: right; }
.resume-edit__contacts { list-style: none; margin: 0 0 .4rem; padding: 0; }
.resume-edit__contacts li { display: flex; align-items: center; gap: .35rem; }
.resume-edit__kind { flex: 0 0 6.5rem; border-color: var(--iwiki-border-subtle, #e5e7eb); }

.resume-edit__section { margin-top: 1.1rem; }
.resume-edit__section-head { display: flex; align-items: center; gap: .3rem; border-bottom: 1px solid var(--iwiki-border-subtle, #e5e7eb); }
.resume-edit__section-title { font-weight: 700 !important; font-size: .95rem !important; }
.resume-edit__item { position: relative; padding: .35rem 0; }
.resume-edit__row { display: flex; gap: .5rem; }
.resume-edit__item-actions { display: flex; justify-content: flex-end; gap: .2rem; opacity: 0; transition: opacity .12s; }
.resume-edit__item:hover .resume-edit__item-actions, .resume-edit__item:focus-within .resume-edit__item-actions { opacity: 1; }

.resume-edit__icon-btn {
  width: 1.5rem; height: 1.5rem; padding: 0; border: 1px solid transparent; border-radius: 4px;
  background: transparent; color: var(--iwiki-muted-fg); font: inherit; font-size: .8rem; cursor: pointer;
}
.resume-edit__icon-btn:hover:not(:disabled) { border-color: var(--iwiki-border-subtle, #e5e7eb); background: #fff; }
.resume-edit__icon-btn:disabled { opacity: .3; cursor: not-allowed; }
.resume-edit__add {
  padding: .3rem .6rem; border: 1px dashed var(--iwiki-border-subtle, #d7dbe2); border-radius: 4px;
  background: transparent; color: var(--iwiki-muted-fg); font: inherit; font-size: .75rem; cursor: pointer;
}
.resume-edit__add:hover { border-color: var(--iwiki-primary); color: var(--iwiki-primary); }
.resume-edit__add-row { display: flex; flex-wrap: wrap; gap: .35rem; margin-top: .3rem; }
.resume-edit__add--section { display: block; width: 100%; margin-top: 1.2rem; }

@media screen { .resume-edit__body { box-shadow: 0 1px 3px rgb(15 23 42 / 6%); } }
@media print {
  .resume-edit__bar, .resume-edit__icon-btn, .resume-edit__add, .resume-edit__add-row { display: none !important; }
  .resume-edit__body { max-width: none; padding: 0; box-shadow: none; }
}
</style>
