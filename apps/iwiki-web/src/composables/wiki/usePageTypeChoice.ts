import { ref } from 'vue';
import type { PageType, CollabMode } from '@/stores/wiki';

export type PageCreateChoice = { type: PageType; collabMode: CollabMode };

const visible = ref(false);
const personal = ref(false);
const position = ref({ top: 80, left: 100 });
let resolver: ((choice: PageCreateChoice | null) => void) | null = null;

/**
 * 记录最近一次指针按下的位置作为菜单锚点。
 * 不用 document.activeElement：`.click()` 触发的调用不会移动焦点，
 * 菜单会跑到屏幕角落；按点击位置弹出才是用户预期的行为。
 */
let lastPointer = { x: 0, y: 0 };
let tracking = false;
function trackPointer() {
  if (tracking || typeof window === 'undefined') return;
  tracking = true;
  window.addEventListener(
    'pointerdown',
    (event) => {
      lastPointer = { x: event.clientX, y: event.clientY };
    },
    true
  );
}

const MENU_WIDTH = 214;
const MENU_HEIGHT = 300;

export function usePageTypeChoice() {
  function choose(isPersonal: boolean): Promise<PageCreateChoice | null> {
    resolver?.(null);
    personal.value = isPersonal;
    trackPointer();

    const anchor = document.activeElement instanceof HTMLElement
      ? document.activeElement.getBoundingClientRect()
      : null;
    // 优先贴着触发按钮下方；没有可用的焦点元素时用最近一次点击位置
    const anchorRect = anchor && anchor.width > 0 ? anchor : null;
    const baseLeft = anchorRect ? anchorRect.left : lastPointer.x;
    const baseTop = anchorRect ? anchorRect.bottom + 4 : lastPointer.y + 4;

    position.value = {
      top: Math.min(Math.max(8, baseTop), Math.max(8, window.innerHeight - MENU_HEIGHT)),
      left: Math.min(Math.max(8, baseLeft), Math.max(8, window.innerWidth - MENU_WIDTH - 8)),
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
