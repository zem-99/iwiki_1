/** markdown 关键词高亮插件：把 inline 内 text token 中的命中词切成
 * [text, html_inline(<mark>), text, html_inline(</mark>)] 序列。

 * 只处理纯 text token，链接/加粗/代码 span 等语法结构天然不受影响；
 * mark 标签为固定字面量，关键词文本经 markdown-it 统一转义，无 XSS 面。
 * 高亮词经 md.render(src, env) 的 env.slHighlightTerms 传入——md 实例是
 * 模块级单例，env 每次调用独立，避免共享状态。代码围栏内不高亮（v1 豁免）。 */

const MARK_OPEN = '<mark class="sl-md-hl">';
const MARK_CLOSE = '</mark>';

/** 按 terms 切段：每轮取最早出现的关键词；返回 null 表示无命中 */
function splitByTerms(text: string, terms: string[]): { text: string; hit: boolean }[] | null {
  if (!text || terms.length === 0) return null;

  const out: { text: string; hit: boolean }[] = [];
  let rest = text;
  while (rest.length > 0) {
    const restLower = rest.toLowerCase();
    let bestIdx = -1;
    let bestLen = 0;
    for (const term of terms) {
      if (!term) continue;
      const i = restLower.indexOf(term.toLowerCase());
      if (i !== -1 && (bestIdx === -1 || i < bestIdx)) {
        bestIdx = i;
        bestLen = term.length;
      }
    }
    if (bestIdx === -1) {
      out.push({ text: rest, hit: false });
      break;
    }
    if (bestIdx > 0) out.push({ text: rest.slice(0, bestIdx), hit: false });
    out.push({ text: rest.slice(bestIdx, bestIdx + bestLen), hit: true });
    rest = rest.slice(bestIdx + bestLen);
  }
  return out.length > 0 ? out : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CoreState = any;

/** 注册插件（createMd 时调用一次）；是否生效由每次 render 的 env 决定 */
export function applyHighlightPlugin(md: {
  core: { ruler: { push: (name: string, fn: (state: CoreState) => void) => void } };
}): void {
  md.core.ruler.push('sl_highlight', (state: CoreState) => {
    const terms: string[] | undefined = state.env?.slHighlightTerms;
    if (!terms || terms.length === 0) return;

    for (const token of state.tokens) {
      if (token.type !== 'inline' || !token.children) continue;
      const children = token.children;
      // 倒序遍历：替换不干扰未处理下标
      for (let j = children.length - 1; j >= 0; j--) {
        const child = children[j];
        if (child.type !== 'text' || !child.content) continue;

        const segs = splitByTerms(child.content, terms);
        if (!segs || segs.every((s) => !s.hit)) continue;

        const replacement: unknown[] = [];
        for (const seg of segs) {
          if (seg.hit) {
            const open = new state.Token('html_inline', '', 0);
            open.content = MARK_OPEN;
            const textTok = new state.Token('text', '', 0);
            textTok.content = seg.text;
            const close = new state.Token('html_inline', '', 0);
            close.content = MARK_CLOSE;
            replacement.push(open, textTok, close);
          } else {
            const textTok = new state.Token('text', '', 0);
            textTok.content = seg.text;
            replacement.push(textTok);
          }
        }
        children.splice(j, 1, ...replacement);
      }
    }
  });
}
