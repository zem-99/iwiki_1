import type { PageType } from '@/stores/wiki';

export const PAGE_TYPE_OPTIONS: {
  type: PageType;
  label: string;
  description: string;
  icon: string;
}[] = [
  { type: 'doc', label: '富文档', description: '所见即所得，适合规范、方案和长文', icon: '▤' },
  { type: 'md', label: 'Markdown', description: '源码与预览并排，适合技术文档', icon: '#_' },
  { type: 'diagram', label: '流程图', description: 'Mermaid 实时预览，支持 PNG/SVG 导出', icon: '◇' },
  { type: 'table', label: '表格', description: '多工作表、单元格编辑、整行排序与粘贴', icon: '▦' },
  { type: 'slides', label: 'PPT', description: '分页演示稿与演讲备注', icon: '▣' },
  { type: 'canvas', label: '图文画布', description: '自由布局与视觉化内容', icon: '✦' },
  { type: 'resume', label: '简历', description: '结构化履历，支持 A4 导出', icon: '▥' },
];
