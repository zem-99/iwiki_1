/** 码点偏移 → (line, col) 换算与命中行 snippet 提取。

 * 坐标约定：偏移按**原文**的码点计数——AC 命中的偏移与之同坐标系（AC 内部做
 * 「码点数不变」的大小写折叠，见 ac-automaton.foldCase），所以 snippet 能原样
 * 保留原文大小写；line/col 为 1-based。码点与 UTF-16 双偏移表并行维护，emoji 不劈开。 */

/** 行索引：一次构建反复查询（构建 O(n)，定位 O(log 行数)） */
export type LineIndex = {
  text: string; // 原文（snippet 从这里切片，故保留原始大小写）
  lineStartsCp: number[]; // 每行首字符的码点偏移
  lineStartsU16: number[]; // 每行首字符的 UTF-16 偏移（与上行平行）
  charCount: number; // 全文码点总数
};

/** 一次遍历并行建码点/UTF-16 两套行偏移表（低位代理不增加码点计数） */
export function buildLineIndex(text: string): LineIndex {
  const lineStartsCp = [0];
  const lineStartsU16 = [0];
  let cp = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff) continue; // 代理对后半，不计码点
    if (code === 0x0a) {
      lineStartsCp.push(cp + 1);
      lineStartsU16.push(i + 1);
    }
    cp++;
  }

  return { text, lineStartsCp, lineStartsU16, charCount: cp };
}

/** 码点偏移 → {line, col}（1-based）；越界夹紧到文本末尾 */
export function locateLineCol(idx: LineIndex, offset: number): { line: number; col: number } {
  const off = Math.max(0, Math.min(offset, idx.charCount));
  const lo = lineIndexOfOffset(idx, off);
  return { line: lo + 1, col: off - idx.lineStartsCp[lo] + 1 };
}

/** 取命中所在行片段：以首个命中为中心，两侧各留 radius 字符，截断侧补省略号；不跨行 */
export function extractSnippet(idx: LineIndex, hits: { start: number; end: number }[], radius = 80): string {
  if (hits.length === 0) return '';
  const li = lineIndexOfOffset(idx, Math.max(0, Math.min(hits[0].start, idx.charCount)));

  // 行区间不含行尾换行符
  const isLast = li + 1 >= idx.lineStartsCp.length;
  const lsCp = idx.lineStartsCp[li];
  const leCp = isLast ? idx.charCount : idx.lineStartsCp[li + 1] - 1;
  const lsU16 = idx.lineStartsU16[li];
  const leU16 = isLast ? idx.text.length : idx.lineStartsU16[li + 1] - 1;

  const fromCp = Math.max(lsCp, hits[0].start - radius);
  const toCp = Math.min(leCp, hits[0].end + radius);

  // 行文本有限，按码点窗口收集字符（UTF-16 → 码点对齐）
  const lineText = idx.text.slice(lsU16, leU16);
  let body = '';
  let cp = 0;
  for (const ch of lineText) {
    if (cp >= toCp - lsCp) break;
    if (cp >= fromCp - lsCp) body += ch;
    cp++;
  }

  return (fromCp > lsCp ? '…' : '') + body + (toCp < leCp ? '…' : '');
}

/** 码点偏移 → 0-based 行号（二分行偏移表） */
function lineIndexOfOffset(idx: LineIndex, offset: number): number {
  const starts = idx.lineStartsCp;
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
