import { ref } from 'vue';
import type { PageType, CollabMode } from '@/stores/wiki';

export type PageCreateChoice = { type: PageType; collabMode: CollabMode };
const visible = ref(false);
const personal = ref(false);
const position = ref({ top: 80, left: 100 });
let resolver: ((choice: PageCreateChoice | null) => void) | null = null;

export function usePageTypeChoice() {
  function choose(isPersonal: boolean): Promise<PageCreateChoice | null> {
    resolver?.(null);
    personal.value = isPersonal;
    const anchor = document.activeElement instanceof HTMLElement ? document.activeElement.getBoundingClientRect() : null;
    position.value = {
      top: Math.min(Math.max(8, anchor?.bottom ?? 80), window.innerHeight - 340),
      left: Math.max(8, Math.min(anchor?.left ?? 100, window.innerWidth - 460)),
    };
    visible.value = true;
    return new Promise((resolve) => { resolver = resolve; });
  }
  function finish(choice: PageCreateChoice | null) {
    visible.value = false;
    const resolve = resolver;
    resolver = null;
    resolve?.(choice);
  }
  return { visible, personal, position, choose, finish };
}
