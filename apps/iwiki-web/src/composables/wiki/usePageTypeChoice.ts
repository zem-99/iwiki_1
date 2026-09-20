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
  /**
   * 打开类型选择菜单。
   * anchor 由调用方显式传入（例如侧栏的 + 按钮、右键时的那一行）；
   * 没有则退回当前焦点元素，再退回最近一次按下指针的位置。
   * 不能只看 document.activeElement：右键菜单里的项点完就被销毁了，
   * 拿它的位置会把菜单锚到一个已经不存在的地方。
   */
  function choose(isPersonal: boolean, anchor?: HTMLElement | null): Promise<PageCreateChoice | null> {
    resolver?.(null);
    personal.value = isPersonal;
    trackPointer();

    const explicit = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.isConnected
      ? document.activeElement.getBoundingClientRect()
      : null;
    const anchorRect = explicit && explicit.width > 0 ? explicit : focused && focused.width > 0 ? focused : null;
    const baseLeft = anchorRect ? anchorRect.left : lastPointer.x;
    const baseTop = anchorRect ? anchorRect.bottom + 6 : lastPointer.y + 4;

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
