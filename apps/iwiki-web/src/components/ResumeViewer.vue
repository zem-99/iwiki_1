<script setup lang="ts">
import { computed } from 'vue';
import { parseResumeConfig } from '@/types/resume';
const props = defineProps<{ config?: Record<string, unknown> }>();
const resume = computed(() => parseResumeConfig(props.config));
const sections = computed(() =>
  [
    { title: '教育经历', entries: resume.value.education },
    { title: '工作 / 实习经历', entries: resume.value.experience },
    { title: '项目经历', entries: resume.value.projects },
  ].filter((group) => group.entries.length)
);
</script>
<template>
  <article class="resume-viewer" :class="`resume-viewer--${resume.template}`">
    <header class="resume-viewer__head">
      <h1>{{ resume.profile.name || '未命名简历' }}</h1>
      <p>{{ [resume.profile.email, resume.profile.phone, resume.profile.location, resume.profile.website].filter(Boolean).join(' · ') }}</p>
      <p v-if="resume.profile.summary" class="resume-viewer__summary">{{ resume.profile.summary }}</p>
    </header>
    <section v-for="group in sections" :key="group.title" class="resume-viewer__section">
      <h2>{{ group.title }}</h2><article v-for="(entry, index) in group.entries" :key="index" class="resume-viewer__entry"><div><strong>{{ entry.title }}</strong><span v-if="entry.subtitle"> · {{ entry.subtitle }}</span></div><time v-if="entry.period">{{ entry.period }}</time><p v-if="entry.description">{{ entry.description }}</p><ul v-if="entry.bullets?.length"><li v-for="bullet in entry.bullets" :key="bullet">{{ bullet }}</li></ul></article>
    </section>
    <section v-if="resume.skills.length" class="resume-viewer__section"><h2>技能</h2><p v-for="skill in resume.skills" :key="skill.name"><strong>{{ skill.name }}</strong>：{{ skill.items?.join('、') }}</p></section>
  </article>
</template>
<style scoped>
.resume-viewer{box-sizing:border-box;width:min(100%,794px);min-height:1123px;margin:auto;padding:3.2rem 3.5rem;background:#fff;color:#172033;font-family:"Noto Serif CJK SC", "Source Han Serif SC", serif;box-shadow:0 12px 35px #0f172a18}.resume-viewer--double{columns:2;column-gap:2rem}.resume-viewer--double .resume-viewer__head,.resume-viewer--double .resume-viewer__section:first-of-type{column-span:all}.resume-viewer--academic{font-family:Georgia,"Noto Serif CJK SC",serif}.resume-viewer__head{text-align:center;border-bottom:2px solid #172033;padding-bottom:1rem}.resume-viewer__head h1{margin:0 0 .4rem;font-size:2rem}.resume-viewer__head p{margin:.25rem 0;font-size:.82rem}.resume-viewer__summary{line-height:1.6}.resume-viewer__section{margin-top:1.2rem}.resume-viewer__section h2{margin:0 0 .55rem;padding-bottom:.25rem;border-bottom:1px solid #94a3b8;font-size:1rem;text-transform:uppercase}.resume-viewer__entry{position:relative;margin:.65rem 0;break-inside:avoid;font-size:.84rem;line-height:1.55}.resume-viewer__entry time{float:right;color:#526071}.resume-viewer__entry p{margin:.2rem 0}.resume-viewer__entry ul{margin:.2rem 0;padding-left:1.2rem}@media(max-width:650px){.resume-viewer{padding:1.4rem;min-height:auto}.resume-viewer--double{columns:1}}@media print{.resume-viewer{box-shadow:none;margin:0}.resume-viewer--double{columns:2}}
</style>
