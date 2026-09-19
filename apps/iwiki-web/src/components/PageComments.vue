<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '@/services/api';
import type { PageAnnotation, PageComment } from '@/types/comment';
import CommentItem from '@/components/CommentItem.vue';
import MentionTextarea from '@/components/MentionTextarea.vue';
import { useWikiStore } from '@/stores/wiki';
import CommentLimitDialog from '@/components/CommentLimitDialog.vue';
import type { PageCommentLimits } from '@/types/comment';

const props = defineProps<{ pageId: string; publisherId?: string }>();
const wiki = useWikiStore();
const route = useRoute();
const emit = defineEmits<{
  /** 把整份批注回传父组件，避免文档页重复请求一次 */
  'annotations-loaded': [PageAnnotation[]];
}>();

const comments = ref<PageComment[]>([]);
const annotations = ref<PageAnnotation[]>([]);
/** 共享空数组：避免每次渲染都新建 [] 触发子组件批注层的深度 watch 重绘 */
const EMPTY_ANNOTATIONS: PageAnnotation[] = [];
const EMPTY_REPLIES: PageComment[] = [];
const loading = ref(false);
const error = ref<string | null>(null);
const draft = ref('');
const submitting = ref(false);
const preview = ref(false);
const truncatedComments = ref(false);
const truncatedAnnotations = ref(false);
const limits = ref<PageCommentLimits>({ maxComments: 500, maxAnnotations: 1000 });
const usage = ref({ comments: 0, annotations: 0 });
const annotationsError = ref<string | null>(null);
const limitOpen = ref(false);

const canManageLimits = computed(() => {
  const publisher = props.publisherId ?? '';
  return wiki.isPlatformAdmin || (!!publisher && publisher === wiki.currentUser.id);
});

/** 按评论分组批注：一次计算，避免模板里按条过滤（评论多时是 O(n²)） */
const annotationsByComment = computed(() => {
  const map = new Map<string, PageAnnotation[]>();
  for (const item of annotations.value) {
    if (!item.commentId) continue;
    const list = map.get(item.commentId) ?? [];
    list.push(item);
    map.set(item.commentId, list);
  }
  return map;
});

/** 楼中楼：顶层评论 + 各自回复（最多两级） */
const topLevelComments = computed(() => comments.value.filter((item) => !item.parentId));
const repliesByParent = computed(() => {
  const map = new Map<string, PageComment[]>();
  for (const item of comments.value) {
    if (!item.parentId) continue;
    const list = map.get(item.parentId) ?? [];
    list.push(item);
    map.set(item.parentId, list);
  }
  return map;
});

async function load() {
  loading.value = true;
  error.value = null;
  try {
    const data = await api.getPageComments(props.pageId);
    comments.value = data.comments;
    annotations.value = data.annotations;
    truncatedComments.value = data.truncated?.comments ?? false;
    truncatedAnnotations.value = data.truncated?.annotations ?? false;
    if (data.limits) limits.value = data.limits;
    if (data.usage) usage.value = data.usage;
    emit('annotations-loaded', data.annotations);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '加载评论失败';
  } finally {
    loading.value = false;
  }
  await focusCommentFromRoute();
}

/**
 * 邮件里的评论链接形如 `?comment=cmt-xxx`（回复则指向该回复自己的 id）。
 * 评论渲染完成后再滚动并短暂高亮，没匹配到就静默放弃。
 */
async function focusCommentFromRoute() {
  const id = String(route.query.comment ?? '').trim();
  if (!id) return;
  await nextTick();
  const el = document.getElementById(`comment-${id}`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('comment-item--highlight');
  window.setTimeout(() => el.classList.remove('comment-item--highlight'), 2600);
}

async function submitComment() {
  const content = draft.value.trim();
  if (!content) return;
  submitting.value = true;
  try {
    const { comment } = await api.createPageComment(props.pageId, content);
    comments.value = [...comments.value, comment];
    draft.value = '';
    preview.value = false;
  } catch (e) {
    window.alert(e instanceof Error ? e.message : '发表评论失败');
  } finally {
    submitting.value = false;
  }
}

/** 批注变化只需刷新批注，不必重拉整串评论 */
async function reloadAnnotations() {
  try {
    const data = await api.getPageAnnotations(props.pageId);
    annotations.value = data.annotations;
    truncatedAnnotations.value = data.truncated ?? false;
    annotationsError.value = null;
    emit('annotations-loaded', data.annotations);
  } catch (e) {
    // 批注是附加能力：失败保留旧数据，但给出轻提示，避免用户以为「批注没生效」
    annotationsError.value = e instanceof Error ? e.message : '批注刷新失败，请稍后重试';
  }
}

function onLimitsSaved(next: PageCommentLimits) {
  limits.value = next;
  void load();
}

/** 回复成功：把新回复挂到列表里（避免整表重拉） */
function onReplyCreated(reply: PageComment) {
  comments.value = [...comments.value, reply];
}

function onCommentUpdated(updated: PageComment) {
  comments.value = comments.value.map((item) => (item.id === updated.id ? updated : item));
}

function onCommentDeleted(commentId: string) {
  comments.value = comments.value.filter(
    (item) => item.id !== commentId && item.parentId !== commentId
  );
  annotations.value = annotations.value.filter((item) => item.commentId !== commentId);
}

const count = computed(() => comments.value.length);
const topLevelCount = computed(() => topLevelComments.value.length);

watch(() => props.pageId, load, { immediate: true });
watch(
  () => route.query.comment,
  () => void focusCommentFromRoute()
);

defineExpose({ reload: load });
</script>

<template>
  <section class="page-comments">
    <header class="page-comments__head">
      <h2 class="page-comments__title">评论</h2>
      <span class="page-comments__count">
        {{ topLevelCount }} 条<template v-if="count > topLevelCount"> · 含 {{ count - topLevelCount }} 条回复</template>
      </span>
      <button
        v-if="canManageLimits"
        type="button"
        class="page-comments__limit-btn"
        title="调整本页评论与批注上限"
        @click="limitOpen = true"
      >
        评论上限
      </button>
    </header>
    <p class="page-comments__hint">
      评论与批注均支持 Markdown。发布者的批注（含正文高亮）对所有读者可见，你自己的批注仅自己可见。
      在评论或回复里输入 <code>@</code> 可选择要提及的成员，对方会收到一封邮件，邮件中可直接定位到这条评论。
    </p>
    <p v-if="truncatedComments" class="page-comments__hint page-comments__hint--warn">
      评论较多，仅显示最早的前 {{ limits.maxComments }} 条（共 {{ usage.comments }} 条）。
    </p>
    <p v-if="truncatedAnnotations" class="page-comments__hint page-comments__hint--warn">
      批注较多，仅显示前 {{ limits.maxAnnotations }} 条批注，部分高亮可能未渲染。
    </p>
    <p v-if="annotationsError" class="page-comments__hint page-comments__hint--warn">
      {{ annotationsError }}
    </p>

    <div class="page-comments__composer iwiki-surface">
      <MentionTextarea
        v-model="draft"
        :rows="4"
        placeholder="写下你的评论，支持 Markdown（**粗体**、`代码`、- 列表 等）；输入 @ 提及成员"
      />
      <div v-if="preview && draft.trim()" class="page-comments__preview">
        <SlMarkdownView :content="draft" />
      </div>
      <div class="page-comments__composer-actions">
        <button
          type="button"
          class="page-comments__preview-toggle"
          :disabled="!draft.trim()"
          @click="preview = !preview"
        >
          {{ preview ? '关闭预览' : '预览 Markdown' }}
        </button>
        <SlButton size="sm" :disabled="!draft.trim() || submitting" @click="submitComment">
          {{ submitting ? '发表中…' : '发表评论' }}
        </SlButton>
      </div>
    </div>

    <p v-if="loading" class="page-comments__hint">加载评论中…</p>
    <p v-else-if="error" class="page-comments__error">{{ error }}</p>
    <p v-else-if="!topLevelComments.length" class="page-comments__hint">还没有评论，来说两句吧。</p>

    <div v-else class="page-comments__list">
      <CommentItem
        v-for="comment in topLevelComments"
        :key="comment.id"
        :comment="comment"
        :page-id="pageId"
        :viewer-id="wiki.currentUser.id"
        :annotations="annotationsByComment.get(comment.id) ?? EMPTY_ANNOTATIONS"
        :replies="repliesByParent.get(comment.id) ?? EMPTY_REPLIES"
        :annotations-by-comment="annotationsByComment"
        :can-moderate="wiki.isPlatformAdmin"
        @comment-updated="onCommentUpdated"
        @comment-deleted="onCommentDeleted"
        @reply-created="onReplyCreated"
        @annotations-changed="reloadAnnotations"
      />
    </div>

    <CommentLimitDialog
      v-model="limitOpen"
      :page-id="pageId"
      :limits="limits"
      :usage="usage"
      @saved="onLimitsSaved"
    />
  </section>
</template>

<style scoped>
.page-comments {
  margin-top: 2rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--iwiki-border-subtle);
}
.page-comments__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.page-comments__title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 650;
  color: var(--iwiki-fg);
}
.page-comments__count { font-size: 0.75rem; color: var(--iwiki-muted-fg); }
.page-comments__limit-btn {
  margin-left: auto;
  padding: 0.15rem 0.55rem;
  border: 1px solid var(--iwiki-border-subtle);
  border-radius: 999px;
  background: transparent;
  color: var(--iwiki-muted-fg);
  font: inherit;
  font-size: 0.72rem;
  cursor: pointer;
}
.page-comments__limit-btn:hover {
  border-color: var(--iwiki-primary-border);
  color: var(--iwiki-primary);
}
.page-comments__hint--warn { color: var(--iwiki-warning, #b45309); }
.page-comments__hint {
  margin: 0.4rem 0 0.75rem;
  font-size: 0.75rem;
  color: var(--iwiki-muted-fg);
  line-height: 1.5;
}
.page-comments__error { color: var(--iwiki-danger, #b91c1c); font-size: 0.8rem; }
.page-comments__composer {
  padding: 0.75rem;
  border: 1px solid var(--iwiki-border-subtle);
}
.page-comments__preview {
  margin-top: 0.6rem;
  padding: 0.6rem 0.75rem;
  border: 1px dashed var(--iwiki-border-subtle);
  border-radius: 6px;
  font-size: 0.85rem;
}
.page-comments__composer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.6rem;
}
.page-comments__preview-toggle {
  border: 0;
  background: transparent;
  color: var(--iwiki-muted-fg);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.page-comments__preview-toggle:disabled { opacity: 0.5; cursor: not-allowed; }
.page-comments__list {
  display: grid;
  gap: 0.75rem;
}
</style>
