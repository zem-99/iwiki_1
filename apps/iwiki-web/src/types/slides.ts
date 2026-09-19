export type Slide = { id: string; title: string; body: string; notes: string };
export type SlidesConfig = { version: 1; slides: Slide[] };
export const emptySlides = (): SlidesConfig => ({ version: 1, slides: [{ id: `slide-${Date.now()}`, title: '标题', body: '在这里输入内容', notes: '' }] });
