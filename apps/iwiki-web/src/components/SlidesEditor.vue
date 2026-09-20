<script setup lang="ts">
/**
 * 演示文稿（PPT）编辑端：左侧页面列表，右侧一页 16:9 的画布。
 *
 * 每页有标题、内容要点、演讲备注，以及可选的一组图片。
 * 图片支持三种进入方式——**直接粘贴**、把图片拖进来、点「＋ 图片」选文件——
 * 都会自动上传（带百分比进度条），成功后落到当前页，随页面一起保存、
 * 一起进入演示和导出的 PDF，也写进 Markdown 投影供检索。
 */
import { computed, onMounted, ref } from 'vue';
import { api } from '@/services/api';
import { parseSlides, type Slide } from '@/types/slides';

const props = defineProps<{ modelValue?: Record<string, unknown> }>();
const emit = defineEmits<{
  'update:modelValue': [value: Record<string, unknown>];
  'update:content': [value: string];
}>();

const stored = computed<Slide[]>(() => parseSlides(props.modelValue));
// 旧数据或外部来源可能是空 deck：兜底一页，避免打开编辑器只有空列表
const config = computed<{ version: 1; slides: Slide[] }>(() => ({
  version: 1,
  slides: stored.value.length
    ? stored.value
    : [{ id: 'slide-1', title: '标题', body: '在这里输入内容', notes: '', images: [] }],
}));
const selected = ref(0);

// 空 deck（新建或外部来源）先落一页进模型，避免打开编辑器是空列表、保存下来也是空的
onMounted(() => {
  if (!stored.value.length) update(config.value.slides);
});

/** 每页的 Markdown 投影：标题 + 要点 + 图片（图片进投影才能被检索到、也能导出） */
function toMarkdown(slides: Slide[]): string {
  return slides
    .map((slide, index) => {
      const parts = [`## ${slide.title || `第 ${index + 1} 页`}`];
      if (slide.body.trim()) parts.push(slide.body);
      if (slide.images?.length) parts.push(slide.images.map((url) => `![](${url})`).join('\n'));
      return parts.join('\n\n');
    })
    .join('\n\n');
}

function update(slides: Slide[]) {
  emit('update:modelValue', { version: 1, slides });
  emit('update:content', toMarkdown(slides));
}
function add() {
  const slides = [...config.value.slides, { id: `slide-${Date.now()}`, title: '新页面', body: '', notes: '', images: [] }];
  selected.value = slides.length - 1;
  update(slides);
}
function patch(field: 'title' | 'body' | 'notes', value: string) {
  update(config.value.slides.map((s, i) => (i === selected.value ? { ...s, [field]: value } : s)));
}
function remove() {
  if (config.value.slides.length <= 1) return;
  const slides = config.value.slides.filter((_, i) => i !== selected.value);
  selected.value = Math.min(selected.value, slides.length - 1);
  update(slides);
}
function present() {
  window.open(`${location.href}#presentation`, '_blank', 'noopener');
}
function print() {
  window.print();
}

/* ---------- 图片：粘贴 / 拖入 / 选图 → 上传（带进度）→ 放当前页 ---------- */
const uploading = ref(false);
const uploadPercent = ref(0);
const uploadError = ref('');
const imageInput = ref<HTMLInputElement | null>(null);

const currentImages = computed(() => config.value.slides[selected.value]?.images ?? []);

/** 从剪贴板/拖拽数据里挑出图片文件（截图、复制的图都是 file 类型） */
function imagesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  const items = data.items;
  if (items) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length && data.files) {
    for (let i = 0; i < data.files.length; i += 1) {
      const file = data.files[i];
      if (file.type.startsWith('image/')) files.push(file);
    }
  }
  return files;
}

/** 上传期间用户可以切页，图片要落到发起上传时的那一页 */
async function uploadImages(files: File[]) {
  if (!files.length) return;
  const target = selected.value;
  uploadError.value = '';
  uploadPercent.value = 0;
  uploading.value = true;
  try {
    for (const file of files) {
      uploadPercent.value = 0;
      try {
        const result = await api.uploadImage(file, (percent) => {
          uploadPercent.value = percent;
        });
        uploadPercent.value = 100;
        appendImage(target, result.url);
      } catch (e) {
        uploadError.value = e instanceof Error ? e.message : '图片上传失败';
      }
    }
  } finally {
    uploading.value = false;
  }
}

function appendImage(index: number, url: string) {
  update(
    config.value.slides.map((slide, i) =>
      i === index ? { ...slide, images: [...(slide.images ?? []), url] } : slide,
    ),
  );
}

function removeImage(index: number) {
  update(
    config.value.slides.map((slide, i) =>
      i === selected.value ? { ...slide, images: (slide.images ?? []).filter((_, k) => k !== index) } : slide,
    ),
  );
}

function onPaste(event: ClipboardEvent) {
  const files = imagesFrom(event.clipboardData);
  if (!files.length) return;
  event.preventDefault();
  void uploadImages(files);
}

function onDrop(event: DragEvent) {
  const files = imagesFrom(event.dataTransfer);
  if (!files.length) return;
  event.preventDefault();
  void uploadImages(files);
}

function pickImages() {
  imageInput.value?.click();
}

function onImagesPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []).filter((file) => file.type.startsWith('image/'));
  input.value = '';
  void uploadImages(files);
}
</script>

<template>
  <div class="slides-editor">
    <aside>
      <button v-for="(slide, i) in config.slides" :key="slide.id" :class="{ active: i === selected }" @click="selected = i">
        {{ i + 1 }}. {{ slide.title || '未命名' }}
      </button>
      <button @click="add">＋ 新页面</button>
    </aside>
    <main @dragover.prevent @drop.prevent="onDrop">
      <header>
        <strong>演示文稿</strong>
        <button @click="pickImages">{{ uploading ? '上传中…' : '＋ 图片' }}</button>
        <button @click="present">演示</button>
        <button @click="print">导出 PDF</button>
        <button @click="remove">删除页面</button>
      </header>
      <p
        v-if="uploading"
        class="slides-editor__uploading"
        role="progressbar"
        aria-live="polite"
        :aria-valuenow="uploadPercent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <span class="slides-editor__upload-bar"><i :style="{ width: uploadPercent + '%' }" /></span>
        <span class="slides-editor__upload-pct">图片上传中 {{ uploadPercent }}%</span>
      </p>
      <p v-if="uploadError" class="slides-editor__error" role="alert">{{ uploadError }}</p>
      <input ref="imageInput" type="file" accept="image/*" multiple class="slides-editor__file" @change="onImagesPicked" />
      <section v-if="config.slides[selected]" class="slide-form" @paste="onPaste">
        <input
          :value="config.slides[selected].title"
          placeholder="页面标题"
          @input="patch('title', ($event.target as HTMLInputElement).value)"
        />
        <textarea
          :value="config.slides[selected].body"
          placeholder="内容块，每行一个要点（也可以直接粘贴图片）"
          @input="patch('body', ($event.target as HTMLTextAreaElement).value)"
        />
        <div v-if="currentImages.length" class="slide-form__images">
          <figure v-for="(url, i) in currentImages" :key="`${url}-${i}`">
            <img :src="url" alt="页面图片" />
            <button type="button" title="移除这张图" @click="removeImage(i)">×</button>
          </figure>
        </div>
        <textarea
          :value="config.slides[selected].notes"
          placeholder="演讲备注（仅演讲者可见）"
          @input="patch('notes', ($event.target as HTMLTextAreaElement).value)"
        />
      </section>
    </main>
  </div>
</template>

<style scoped>
.slides-editor { display: flex; height: 100%; background: #f5f7fb; }
.slides-editor aside { width: 180px; flex: 0 0 180px; padding: .75rem; border-right: 1px solid var(--iwiki-border); overflow: auto; }
.slides-editor aside button { display: block; width: 100%; padding: .6rem; border: 0; border-radius: 5px; background: transparent; text-align: left; }
.slides-editor aside button.active, .slides-editor aside button:hover { background: var(--iwiki-primary-soft); color: var(--iwiki-primary); }
.slides-editor main { flex: 1; min-width: 0; padding: 1rem; overflow: auto; }
.slides-editor header { display: flex; gap: .5rem; align-items: center; margin-bottom: 1rem; }
.slides-editor header strong { margin-right: auto; }
.slides-editor header button { padding: .45rem .7rem; border: 1px solid var(--iwiki-border); border-radius: 5px; background: var(--iwiki-card); cursor: pointer; }
.slides-editor header button:hover { border-color: var(--iwiki-primary); color: var(--iwiki-primary); }
.slides-editor__uploading { display: flex; align-items: center; gap: .5rem; max-width: 960px; margin: 0 auto .75rem; padding: .3rem .65rem; font-size: .75rem; color: #475569; background: #fff; border: 1px solid var(--iwiki-border); border-radius: 6px; }
.slides-editor__upload-bar { flex: 1; height: .3rem; max-width: 12rem; border-radius: 999px; background: #e2e8f0; overflow: hidden; }
.slides-editor__upload-bar i { display: block; height: 100%; border-radius: 999px; background: #3b82f6; transition: width .15s ease; }
.slides-editor__upload-pct { min-width: 6.4rem; font-variant-numeric: tabular-nums; }
.slides-editor__error { max-width: 960px; margin: 0 auto .75rem; padding: .35rem .65rem; font-size: .78rem; color: #b91c1c; background: #fef2f2; border: 1px solid #fee2e2; border-radius: 6px; }
.slides-editor__file { display: none; }
.slide-form { width: 100%; max-width: 960px; aspect-ratio: 16/9; box-sizing: border-box; margin: auto; display: flex; flex-direction: column; padding: clamp(1rem, 5vw, 3.5rem); background: #fff; box-shadow: 0 8px 30px #0f172a1a; }
.slide-form input, .slide-form textarea { display: block; width: 100%; box-sizing: border-box; margin-bottom: 1rem; padding: .75rem; border: 1px solid var(--iwiki-border); border-radius: 5px; font: inherit; }
.slide-form input { font-size: 1.7rem; font-weight: 700; }
.slide-form textarea { flex: 1; min-height: 0; resize: none; }
.slide-form textarea:last-child { flex: 0 0 22%; min-height: 4rem; }
.slide-form__images { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: 1rem; }
.slide-form__images figure { position: relative; margin: 0; height: clamp(4rem, 22%, 8rem); }
.slide-form__images img { height: 100%; width: auto; border-radius: 4px; border: 1px solid var(--iwiki-border); }
.slide-form__images button { position: absolute; top: 2px; right: 2px; width: 1.15rem; height: 1.15rem; padding: 0; border: 0; border-radius: 50%; background: rgb(15 23 42 / 68%); color: #fff; font-size: .78rem; line-height: 1; cursor: pointer; }
.slide-form__images button:hover { background: #b91c1c; }
@media print {
  .slides-editor aside, .slides-editor header button, .slides-editor header strong, .slides-editor__uploading, .slides-editor__error { display: none; }
  .slides-editor main { padding: 0; }
  .slide-form { box-shadow: none; page-break-after: always; }
  .slide-form__images button { display: none; }
}
</style>
