export type Slide = {
  id: string;
  title: string;
  /** 内容要点，每行一个 */
  body: string;
  notes: string;
  /** 页面上的图片（粘贴/拖入/选图后上传得到的 URL），按数组顺序横排 */
  images?: string[];
};
export type SlidesConfig = { version: 1; slides: Slide[] };
export const emptySlides = (): SlidesConfig => ({
  version: 1,
  slides: [{ id: `slide-${Date.now()}`, title: '标题', body: '在这里输入内容', notes: '', images: [] }],
});

/** 读取任意来源的 slides 配置：缺字段补默认值，旧数据（没有 images）也能直接用 */
export function parseSlides(raw: Record<string, unknown> | undefined): Slide[] {
  const list = Array.isArray(raw?.slides) ? (raw!.slides as Record<string, unknown>[]) : [];
  return list.map((slide, index) => ({
    id: String(slide.id ?? `slide-${index + 1}`),
    title: String(slide.title ?? ''),
    body: String(slide.body ?? ''),
    notes: String(slide.notes ?? ''),
    images: Array.isArray(slide.images) ? (slide.images as unknown[]).map(String).filter(Boolean) : [],
  }));
}
