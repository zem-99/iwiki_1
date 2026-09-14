/** AC 自动机单元测试。运行：npm run test -w iwiki-api */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AhoCorasick } from './ac-automaton.js';

test('单模式命中并返回位置', () => {
  const ac = AhoCorasick.build(['hello']);
  const hits = ac.search('say hello world');
  assert.deepEqual(hits[0], { keyword: 'hello', start: 4, end: 9 }); // [4,9) 左闭右开
});

test('单模式多次出现：每个出现位置都报告', () => {
  const ac = AhoCorasick.build(['ab']);
  assert.deepEqual(
    ac.search('abab').map((h) => h.start),
    [0, 2]
  );
});

test('未命中返回空数组', () => {
  assert.deepEqual(AhoCorasick.build(['xyz']).search('hello world'), []);
});

test('模式长于文本：不命中、不崩溃', () => {
  assert.deepEqual(AhoCorasick.build(['a-very-long-pattern']).search('hi'), []);
});

test('经典教科书用例：he/she/his/hers 扫描 "ushers"（重叠 + fail 链输出）', () => {
  // he 与 she 结尾位置相同，he 只能靠 fail 链输出发现
  const ac = AhoCorasick.build(['he', 'she', 'his', 'hers']);
  const keys = ac
    .search('ushers')
    .map((h) => `${h.keyword}@${h.start}-${h.end}`)
    .sort();
  assert.deepEqual(keys, ['he@2-4', 'hers@2-6', 'she@1-4']);
});

test('大小写折叠：模式与文本大小写不一致也能命中', () => {
  const hits = AhoCorasick.build(['Node']).search('nodejs NODE JS');
  assert.deepEqual(
    hits.map((h) => h.keyword),
    ['node', 'node']
  );
});

test('中文多模式一次扫描：每个词的每个出现位置都报告', () => {
  const ac = AhoCorasick.build(['网关', '数据库', '索引']);
  const text = '网关连接数据库，数据库索引失效则网关重试';
  const hits = ac.search(text);
  assert.equal(hits.filter((h) => h.keyword === '网关').length, 2);
  assert.equal(hits.filter((h) => h.keyword === '数据库').length, 2);
  assert.equal(hits.filter((h) => h.keyword === '索引').length, 1);
  const gw = hits.find((h) => h.keyword === '网关')!;
  assert.equal([...text].slice(gw.start, gw.end).join(''), '网关'); // 码点 slice 还原
});

test('命中区间永不劈开代理对（emoji 场景）', () => {
  // 😀 占 1 码点 / 2 UTF-16 单元，按码点计数才能切在字符边界
  const ac = AhoCorasick.build(['知']);
  const text = '😀😀知道吗😀😀😀知';
  for (const h of ac.search(text)) {
    assert.equal([...text].slice(h.start, h.end).join(''), '知');
  }
});

test('空模式与重复模式：忽略 / 去重', () => {
  assert.deepEqual(AhoCorasick.build(['', 'a', 'a', 'A']).patterns, ['a']);
});

test('全模式互不重叠时输出按 start 升序', () => {
  const hits = AhoCorasick.build(['alpha', 'beta']).search('beta alpha beta');
  assert.deepEqual(
    hits.map((h) => `${h.keyword}:${h.start}`),
    ['beta:0', 'alpha:5', 'beta:11']
  );
});

test('折叠后码点数不变：命中偏移可直接索引原文（U+0130 场景）', () => {
  // 'İ'(U+0130) 的 toLowerCase() 是 "i"+组合点（1 码点变 2 码点），
  // 若不做「长度不变」的折叠，它后面所有命中的偏移都会整体错位
  const text = 'İİ Gateway 网关';
  const hits = AhoCorasick.build(['gateway']).search(text);
  assert.equal(hits.length, 1);
  const h = hits[0]!;
  assert.equal([...text].slice(h.start, h.end).join(''), 'Gateway'); // 偏移落在原文上且大小写原样
  assert.equal(
    AhoCorasick.build(['网关']).search(text)[0]!.start,
    11 // 网的实际码点下标（原始 13 码点坐标）
  );
});

test('命中偏移可直接索引原文：emoji + 大小写混排', () => {
  const text = '😀 API 网关 😀 Nginx';
  const ac = AhoCorasick.build(['api', 'nginx', '网关']);
  for (const h of ac.search(text)) {
    const slice = [...text].slice(h.start, h.end).join('');
    assert.equal(slice.toLowerCase(), h.keyword);
  }
});
