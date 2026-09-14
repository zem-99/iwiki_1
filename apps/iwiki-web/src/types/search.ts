/**
 * 搜索结果类型 —— 与后端 apps/iwiki-api/src/services/search/search-index.ts
 * 的 SearchHit / SearchMatch 保持字段一致（手工同步，两侧注释互指）。
 */

/** 一条命中：后端 AC 扫描定位后换算成的 1-based 行列 + 片段 */
export type SearchMatch = {
  /** 命中的关键词（已小写化） */
  keyword: string;
  /** 1-based 行号 */
  line: number;
  /** 1-based 列号（按码点计数，emoji 不劈开） */
  col: number;
  /** 命中所在行的上下文片段（超长带省略号） */
  snippet: string;
};

/** 一篇文档的搜索结果 */
export type SearchHit = {
  pageId: string;
  /** 所属空间 id（前端跳转用） */
  spaceId: string;
  title: string;
  /** 相关性得分（标题全等 > 标题含词 > 正文命中） */
  score: number;
  /** 正文命中总次数（0 = 仅标题命中，或空关键词的浏览列表） */
  matchCount: number;
  /** 展示样本（每页最多 5 条，多关键词轮转配额） */
  matches: SearchMatch[];
  /** 更新时间（结果行展示 / 空关键词浏览排序） */
  updatedAt: string;
};
