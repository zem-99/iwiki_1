/**
 * 富文本编辑器（contenteditable）光标映射工具。
 *
 * 背景：协同 awareness 中的远端光标是「Markdown 文本偏移量」，而富文本编辑器的
 * DOM 是 markdown 渲染后的 HTML —— 语法标记（`**`、`#`、`|`、代码围栏等）在 DOM
 * 中并不占字符，因此两个空间的偏移不能直接互换。
 *
 * 做法：把 DOM 的「可见文本」与「Markdown 文本」做对齐，得到双向映射：
 *   - markdown 偏移 → 可见文本下标 → DOM (textNode, offset)
 *   - DOM (node, offset) → 可见文本下标 → markdown 偏移
 *
 * 对齐使用带预读窗口的贪心匹配：markdown 里多出来的语法字符会被跳过，直到下一个
 * 两侧一致的位置重新对齐。对代码块 / 表格 / 链接等语法差异有较好的鲁棒性。
 */

export interface DomTextMap {
  /** 渲染后的可见文本（`<br>` 记作 '\n'，`<img>` 用 alt 文本占位） */
  text: string;
  /** 每个可见字符所在的文本节点；br / img 为 null */
  nodes: (Text | null)[];
  /** 每个可见字符在所在文本节点内的偏移 */
  offsets: number[];
  /** br / img 等占位元素，用于把光标贴到元素位置 */
  markers: (Node | null)[];
}

export interface MdDomAlignment {
  /** markdown 下标 → 可见文本下标；-1 表示无对应（语法字符） */
  mdToDom: Int32Array;
  /** 可见文本下标 → markdown 下标；-1 表示无对应 */
  domToMd: Int32Array;
}

/** 重同步预读窗口：超过该跨度就当作替换处理，避免长 URL 之类把对齐拖坏 */
const RESYNC_WINDOW = 200;

const SKIP_TAGS = new Set(['script', 'style']);

/** 采集 contenteditable 根节点下的可见文本及其 DOM 来源（document order） */
export function collectDomText(root: HTMLElement): DomTextMap {
  const chars: string[] = [];
  const nodes: (Text | null)[] = [];
  const offsets: number[] = [];
  const markers: (Node | null)[] = [];

  const pushChar = (ch: string, node: Text | null, off: number, marker: Node | null) => {
    chars.push(ch);
    nodes.push(node);
    offsets.push(off);
    markers.push(marker);
  };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL, {
    acceptNode(node: Node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        // 行号 / 语言标签 / 工具栏等非正文内容不参与映射
        if (el.getAttribute('contenteditable') === 'false') return NodeFilter.FILTER_REJECT;
        if (el.getAttribute('aria-hidden') === 'true') return NodeFilter.FILTER_REJECT;
        const tag = el.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) return NodeFilter.FILTER_REJECT;
        if (tag === 'br' || tag === 'img') return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_SKIP;
    },
  });

  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const data = (textNode.data || '').replace(/\u00a0/g, ' ');
      for (let i = 0; i < data.length; i += 1) pushChar(data[i], textNode, i, null);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === 'br') {
        pushChar('\n', null, 0, el);
      } else if (tag === 'img') {
        const alt = el.getAttribute('alt') || '';
        for (let i = 0; i < alt.length; i += 1) pushChar(alt[i], null, i, el);
      }
    }
    node = walker.nextNode();
  }

  return { text: chars.join(''), nodes, offsets, markers };
}

/** markdown 文本 ↔ 可见文本 的贪心对齐 */
export function alignMarkdownToDom(md: string, domText: string): MdDomAlignment {
  const mdLen = md.length;
  const domLen = domText.length;
  const mdToDom = new Int32Array(mdLen).fill(-1);
  const domToMd = new Int32Array(domLen).fill(-1);

  let i = 0;
  let j = 0;
  while (i < mdLen && j < domLen) {
    if (md.charCodeAt(i) === domText.charCodeAt(j)) {
      mdToDom[i] = j;
      domToMd[j] = i;
      i += 1;
      j += 1;
      continue;
    }

    // 失配：在窗口内寻找「跳过最少字符」的重同步点
    let skipMd = -1;
    const mdEnd = Math.min(mdLen, i + RESYNC_WINDOW);
    for (let k = i + 1; k < mdEnd; k += 1) {
      if (md.charCodeAt(k) === domText.charCodeAt(j)) {
        skipMd = k;
        break;
      }
    }
    let skipDom = -1;
    const domEnd = Math.min(domLen, j + RESYNC_WINDOW);
    for (let k = j + 1; k < domEnd; k += 1) {
      if (domText.charCodeAt(k) === md.charCodeAt(i)) {
        skipDom = k;
        break;
      }
    }

    if (skipMd < 0 && skipDom < 0) {
      // 无重同步点：按替换处理，两侧同时前进
      i += 1;
      j += 1;
    } else if (skipDom < 0 || (skipMd >= 0 && skipMd - i <= skipDom - j)) {
      i = skipMd;
    } else {
      j = skipDom;
    }
  }

  return { mdToDom, domToMd };
}

/** markdown 偏移 → 可见文本下标（就近吸附） */
export function mdOffsetToDomIndex(mdToDom: Int32Array, offset: number): number {
  const len = mdToDom.length;
  if (len === 0) return -1;
  const o = Math.max(0, Math.min(offset, len));
  if (o < len && mdToDom[o] >= 0) return mdToDom[o];
  // 光标越过末尾：贴到最后一个可见字符之后
  if (o >= len) {
    for (let k = len - 1; k >= 0; k -= 1) if (mdToDom[k] >= 0) return mdToDom[k] + 1;
    return -1;
  }
  // 落在语法字符上：优先吸附到后一个可见字符（进入下一个字），否则前一个之后
  for (let k = o + 1; k < len; k += 1) if (mdToDom[k] >= 0) return mdToDom[k];
  for (let k = o - 1; k >= 0; k -= 1) if (mdToDom[k] >= 0) return mdToDom[k] + 1;
  return -1;
}

/** 可见文本下标 → markdown 偏移（就近吸附） */
export function domIndexToMdOffset(domToMd: Int32Array, index: number): number {
  const len = domToMd.length;
  if (len === 0) return -1;
  const o = Math.max(0, Math.min(index, len));
  if (o < len && domToMd[o] >= 0) return domToMd[o];
  if (o >= len) {
    for (let k = len - 1; k >= 0; k -= 1) if (domToMd[k] >= 0) return domToMd[k] + 1;
    return -1;
  }
  for (let k = o - 1; k >= 0; k -= 1) if (domToMd[k] >= 0) return domToMd[k] + 1;
  for (let k = o + 1; k < len; k += 1) if (domToMd[k] >= 0) return domToMd[k];
  return -1;
}
