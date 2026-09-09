/** AC 自动机多模式匹配：一次扫描文本返回所有模式的所有出现位置，O(n + m + z) */

/** 一次命中：keyword=模式；start/end=文本中的码点区间 [start, end)（相对小写化后的文本） */
export type AcHit = {
  keyword: string;
  start: number;
  end: number;
};

export class AhoCorasick {
  private next: Map<string, number>[] = [new Map()]; // goto 转移表：next[节点][字符] = 目标节点
  private fail: number[] = [0]; // 失败指针：已匹配串的最长识别后缀所在节点（fail[0]=根）
  private out: string[][] = [[]]; // 输出表：以该节点结尾的模式（构建期已合并 fail 链输出）
  private patternSet = new Set<string>();
  private patternLen = new Map<string, number>(); // 模式码点长度预计算，命中热路径免重复展开

  private constructor() {}

  /** 构建自动机：模式插入 Trie，BFS 建 fail 指针并合并输出；空串忽略、去重、大小写折叠 */
  static build(patterns: string[]): AhoCorasick {
    const ac = new AhoCorasick();

    // 阶段一：插入 Trie（for...of 按码点迭代，中文/emoji 均为单字符）
    for (const raw of patterns) {
      const p = raw.toLowerCase();
      if (!p || ac.patternSet.has(p)) continue;
      ac.patternSet.add(p);
      ac.patternLen.set(p, [...p].length);

      let node = 0;
      for (const ch of p) {
        let child = ac.next[node].get(ch);
        if (child === undefined) {
          child = ac.next.length;
          ac.next.push(new Map());
          ac.fail.push(0);
          ac.out.push([]);
          ac.next[node].set(ch, child);
        }
        node = child;
      }
      ac.out[node].push(p);
    }

    // 阶段二：BFS 逐层求 fail(v)：从 fail(u) 沿 fail 链找第一个含字符 ch 出边的祖先
    const queue: number[] = [];
    for (const child of ac.next[0].values()) {
      ac.fail[child] = 0;
      queue.push(child);
    }
    while (queue.length > 0) {
      const u = queue.shift()!;
      for (const [ch, v] of ac.next[u]) {
        queue.push(v);
        let f = ac.fail[u];
        while (f !== 0 && !ac.next[f].has(ch)) {
          f = ac.fail[f];
        }
        const cand = ac.next[f].get(ch) ?? 0;
        ac.fail[v] = cand === v ? 0 : cand;
        const fo = ac.out[ac.fail[v]];
        if (fo.length > 0) ac.out[v].push(...fo);
      }
    }

    return ac;
  }

  /** 扫描文本返回全部命中（start 升序）；大小写不敏感，位置按码点计数 */
  search(text: string): AcHit[] {
    const hits: AcHit[] = [];
    if (this.patternSet.size === 0 || text.length === 0) return hits;

    const chars = [...text.toLowerCase()];
    let node = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      // 失配沿 fail 链回退，均摊 O(1)
      while (node !== 0 && !this.next[node].has(ch)) {
        node = this.fail[node];
      }
      node = this.next[node].get(ch) ?? 0;

      const end = i + 1;
      for (const kw of this.out[node]) {
        hits.push({ keyword: kw, start: end - this.patternLen.get(kw)!, end });
      }
    }
    return hits;
  }

  /** 已登记的全部模式（去重、小写、插入序） */
  get patterns(): string[] {
    return [...this.patternSet];
  }
}
