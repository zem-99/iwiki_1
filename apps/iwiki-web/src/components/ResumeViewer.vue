<script setup lang="ts">
/** 简历阅读端：一张 A4 纸，版式与导出的 PDF 完全一致 */
import { computed } from 'vue';
import { parseResumeConfig, type ResumeContactKind } from '@/types/resume';
import '@/styles/resume-sheet.css';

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
const contacts = computed(() => resume.value.contacts.filter((contact) => contact.text.trim()));
</script>

<template>
  <article class="resume-sheet">
    <header class="resume-sheet__head" :class="{ 'resume-sheet__head--photo': resume.profile.photoUrl }">
      <img v-if="resume.profile.photoUrl" class="resume-sheet__photo" :src="resume.profile.photoUrl" alt="照片" />
      <h1 class="resume-sheet__name">{{ resume.profile.name || '未命名简历' }}</h1>
      <p v-if="contacts.length" class="resume-sheet__contacts">
        <template v-for="(contact, index) in contacts" :key="contact.id">
          <span v-if="index" class="resume-sheet__dot" aria-hidden="true">·</span>
          <a
            v-if="contact.href"
            class="resume-sheet__contact"
            :href="contact.href"
            target="_blank"
            rel="noopener noreferrer"
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path v-for="(d, i) in CONTACT_ICON[contact.kind]" :key="i" :d="d" />
            </svg>
            {{ contact.text }}
          </a>
          <span v-else class="resume-sheet__contact">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path v-for="(d, i) in CONTACT_ICON[contact.kind]" :key="i" :d="d" />
            </svg>
            {{ contact.text }}
          </span>
        </template>
      </p>
    </header>

    <div class="resume-sheet__body">
      <section v-for="section in resume.sections" :key="section.id" class="resume-sheet__section">
        <h2 class="resume-sheet__section-title">{{ section.title || '未命名分区' }}</h2>

        <template v-for="entry in section.items" :key="entry.id">
          <!-- resume_item：机构/学位 与 专业/时间 两列 -->
          <div v-if="entry.type === 'item'" class="resume-sheet__entry">
            <p class="resume-sheet__line">
              <strong>{{ entry.title }}</strong>
              <span v-if="entry.subtitle" class="resume-sheet__right">{{ entry.subtitle }}</span>
            </p>
            <p v-if="entry.detail || entry.period" class="resume-sheet__line resume-sheet__line--sub">
              <span>{{ entry.detail }}</span>
              <span v-if="entry.period" class="resume-sheet__right">{{ entry.period }}</span>
            </p>
            <p v-if="entry.text" class="resume-sheet__text">{{ entry.text }}</p>
          </div>

          <!-- resume_desc：标签加粗 + 内容 -->
          <p v-else-if="entry.type === 'desc'" class="resume-sheet__bullet">
            <strong>{{ entry.title }}</strong><template v-if="entry.title && entry.text">：</template>{{ entry.text }}
          </p>

          <!-- 自由条目 -->
          <p v-else class="resume-sheet__bullet">{{ entry.text }}</p>
        </template>
      </section>
    </div>
  </article>
</template>
