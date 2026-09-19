<script setup lang="ts">
import { computed } from 'vue';
import { parseResumeConfig, type ResumeContactKind } from '@/types/resume';

const props = defineProps<{ config?: Record<string, unknown> }>();
const resume = computed(() => parseResumeConfig(props.config));

/** 联系方式图标：与模板里的 icon 字段对应，用同一套线性图标 */
const CONTACT_ICON: Record<ResumeContactKind, string[]> = {
  home: ['M3 10.5 12 3l9 7.5', 'M5.5 9.5V20h13V9.5'],
  email: ['M3 6h18v12H3z', 'm3 7 9 6 9-6'],
  phone: ['M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7 2 2 0 0 1 6.5 3.5z'],
  github: ['M9 19c-4 1.3-4-2.2-5.5-2.7M15 21v-3.5c0-1 .1-1.4-.5-2 2.3-.3 4.5-1.2 4.5-5A4 4 0 0 0 17.9 7a3.7 3.7 0 0 0-.1-2.8s-1.1-.3-3.5 1.3a9.4 9.4 0 0 0-5 0C6.9 3.9 5.8 4.2 5.8 4.2A3.7 3.7 0 0 0 5.7 7 4 4 0 0 0 4.5 10c0 3.8 2.2 4.7 4.5 5-.6.6-.6 1.2-.5 2V21'],
  link: ['M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1', 'M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1'],
};
</script>

<template>
  <article class="resume" :class="`resume--${resume.template}`">
    <!-- 抬头：姓名居中 -->
    <header class="resume__head">
      <img
        v-if="resume.profile.photoUrl"
        class="resume__photo"
        :src="resume.profile.photoUrl"
        alt="照片"
      />
      <h1>{{ resume.profile.name || '未命名简历' }}</h1>
      <p v-if="resume.contacts.length" class="resume__contacts">
        <template v-for="(contact, index) in resume.contacts" :key="contact.id">
          <span v-if="index" class="resume__dot" aria-hidden="true">·</span>
          <a v-if="contact.href" class="resume__contact" :href="contact.href" target="_blank" rel="noopener noreferrer">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path v-for="(d, i) in CONTACT_ICON[contact.kind]" :key="i" :d="d" />
            </svg>
            {{ contact.text }}
          </a>
          <span v-else class="resume__contact">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path v-for="(d, i) in CONTACT_ICON[contact.kind]" :key="i" :d="d" />
            </svg>
            {{ contact.text }}
          </span>
        </template>
      </p>
    </header>

    <section v-for="section in resume.sections" :key="section.id" class="resume__section">
      <h2>{{ section.title }}</h2>

      <template v-for="entry in section.items" :key="entry.id">
        <!-- resume_item：机构/学位 与 专业/时间 两列 -->
        <div v-if="entry.type === 'item'" class="resume__entry">
          <p class="resume__entry-line">
            <strong>{{ entry.title }}</strong>
            <span v-if="entry.subtitle" class="resume__right">{{ entry.subtitle }}</span>
          </p>
          <p v-if="entry.detail || entry.period" class="resume__entry-line resume__entry-line--sub">
            <span>{{ entry.detail }}</span>
            <span v-if="entry.period" class="resume__right">{{ entry.period }}</span>
          </p>
          <p v-if="entry.text" class="resume__entry-text">{{ entry.text }}</p>
        </div>

        <!-- resume_desc：标签加粗 + 内容，条目式 -->
        <p v-else-if="entry.type === 'desc'" class="resume__bullet">
          <strong>{{ entry.title }}</strong><template v-if="entry.title && entry.text">：</template>{{ entry.text }}
        </p>

        <!-- 自由条目 -->
        <p v-else class="resume__bullet">{{ entry.text }}</p>
      </template>
    </section>
  </article>
</template>

<style scoped>
/* 版式对齐 Auto_Typst_Resume_Template：居中抬头、分区标题下横线、条目两列 */
.resume {
  box-sizing: border-box;
  width: min(100%, 794px);
  min-height: 1123px;
  margin: auto;
  padding: 3rem 3.25rem;
  background: #fff;
  color: #111827;
  font-family: "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", serif;
  font-size: 0.82rem;
  line-height: 1.5;
  box-shadow: 0 12px 35px rgb(15 23 42 / 10%);
}
.resume--double .resume__section { column-count: 2; column-gap: 2.2rem; }
.resume--double .resume__head { column-span: all; }

.resume__head { position: relative; text-align: center; margin-bottom: 1.4rem; }
.resume__photo {
  position: absolute; right: 0; top: 0;
  width: 4.6rem; height: 6rem; object-fit: cover;
  border-radius: 2px;
}
.resume__head h1 { margin: 0 0 .45rem; font-size: 2rem; font-weight: 700; letter-spacing: .01em; }
.resume__contacts { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: .3rem .45rem; margin: 0; font-size: .8rem; }
.resume__contact { display: inline-flex; align-items: center; gap: .25rem; color: inherit; text-decoration: none; }
.resume__contact:hover { color: var(--iwiki-primary); }
.resume__dot { color: #9ca3af; }

.resume__section { margin-top: 1.05rem; break-inside: avoid; }
.resume__section h2 {
  margin: 0 0 .45rem;
  padding-bottom: .18rem;
  border-bottom: 1px solid #111827;
  font-size: 1rem;
  font-weight: 700;
}
.resume__entry { margin: 0 0 .5rem; }
.resume__entry-line { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; margin: 0; }
.resume__entry-line strong { font-weight: 700; }
.resume__entry-line--sub { color: #374151; }
.resume__right { flex: 0 0 auto; text-align: right; white-space: nowrap; }
.resume__entry-text { margin: .15rem 0 0; color: #374151; }

.resume__bullet { position: relative; margin: 0 0 .18rem; padding-left: .9rem; }
.resume__bullet strong { font-weight: 700; }
.resume__bullet::before { content: "·"; position: absolute; left: .25rem; }

.resume--academic { font-family: Georgia, "Noto Serif CJK SC", serif; }
.resume--academic .resume__section h2 { font-variant: small-caps; letter-spacing: .04em; }

@media (max-width: 700px) {
  .resume { padding: 1.5rem; min-height: auto; font-size: .78rem; }
  .resume--double .resume__section { column-count: 1; }
}
@media print {
  .resume { box-shadow: none; margin: 0; padding: 1.4cm 1.6cm; min-height: 0; }
  .resume__section { break-inside: avoid; }
}
</style>
