export interface PageEditorProfile {
  id: string;
  name: string;
}

/**
 * 姓名清洗：OAuth 同步历史上可能落库 "NULL"/"null"/纯空白等脏值，
 * 直接渲染会出现「名字是 NULL」或「编辑人：空」的观感问题。
 */
export function normalizePersonName(raw: string | null | undefined, fallback = '未知用户'): string {
  const text = (raw ?? '').trim();
  if (!text) return fallback;
  if (/^(null|undefined|nil|none|-|--)$/i.test(text)) return fallback;
  return text;
}

/** 文档阅读页编辑人摘要文案 */
export function formatPageEditorsSummary(
  editors: PageEditorProfile[],
  totalMemberCount?: number
): { label: string; expandable: boolean } {
  const named = editors
    .map((e) => ({ id: e.id, name: normalizePersonName(e.name) }))
    .filter((e) => Boolean(e.id) || Boolean(e.name));

  if (!named.length) {
    return { label: '未知', expandable: false };
  }

  if (totalMemberCount && totalMemberCount > 1 && named.length >= totalMemberCount) {
    return { label: '全体成员', expandable: true };
  }

  if (named.length >= 6) {
    return { label: '全体成员', expandable: true };
  }

  if (named.length <= 2) {
    return {
      label: named.map((e) => e.name).join('、'),
      expandable: named.length > 1,
    };
  }

  return {
    label: `${named.slice(0, 2).map((e) => e.name).join('、')}…`,
    expandable: true,
  };
}
